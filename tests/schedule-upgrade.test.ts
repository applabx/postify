import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, copyFileSync, cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (process.env.CI === 'true') process.env.REDIS_URL ||= 'redis://127.0.0.1:6379'
const skip = !dbUrl || !process.env.REDIS_URL ? 'no local PostgreSQL or Redis test URL' : false
const revisionMigration = '20261203220000_post_schedule_revision'

test('P0-3: an existing schedule and its delayed Bull job survive the revision migration', { skip, timeout: 90_000 }, async (t) => {
  const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])
  assert.ok(localHosts.has(new URL(dbUrl!).hostname), 'upgrade test database must be on loopback')
  assert.ok(localHosts.has(new URL(process.env.REDIS_URL!).hostname), 'upgrade test Redis must be on loopback')
  const schema = `schedule_upgrade_${randomUUID().replaceAll('-', '')}`
  const testUrl = new URL(dbUrl!)
  testUrl.searchParams.set('schema', schema)
  process.env.DATABASE_URL = testUrl.toString()
  process.env.PUBLISH_DRY_RUN = 'false'
  process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
  const { prisma } = await import('../lib/prisma')
  const { createPublishQueue, registerPublishProcessor } = await import('../lib/scheduler')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const adapter = http.defaults.adapter

  const queueName = `postify:scheduling-test:${schema}`
  let queue = createPublishQueue(queueName)
  const temp = mkdtempSync(join(tmpdir(), 'postify-upgrade-'))
  t.after(async () => {
    http.defaults.adapter = adapter
    try {
      await queue.pause(true)
      await queue.obliterate({ force: true })
      await queue.close()
    } finally {
      try {
        // Generated from a fixed prefix and hexadecimal UUID, with no external input.
        await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
        await prisma.$disconnect()
      } finally {
        rmSync(temp, { recursive: true, force: true })
      }
    }
  })

  const schemaFile = join(temp, 'schema.prisma')
  copyFileSync('prisma/schema.prisma', schemaFile)
  const migrationsDir = join(temp, 'migrations')
  mkdirSync(migrationsDir)
  copyFileSync('prisma/migrations/migration_lock.toml', join(migrationsDir, 'migration_lock.toml'))
  const migrations = readdirSync('prisma/migrations', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  const copyMigrations = (names: string[]) => names.forEach((name) =>
    cpSync(join('prisma/migrations', name), join(migrationsDir, name), { recursive: true }))
  const deploy = () => execFileSync(
    process.execPath,
    [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaFile],
    { env: process.env, timeout: 20_000 },
  ).toString()

  copyMigrations(migrations.filter((name) => name < revisionMigration))
  assert.match(deploy(), /All migrations have been successfully applied/)
  const scheduledAt = new Date(Date.now() - 3_600_000)
  const encrypted = encryptSecret('upgrade-test-token')
  await prisma.$executeRaw`INSERT INTO "User" (id, email, "updatedAt") VALUES ('u', 'upgrade@test.invalid', now())`
  await prisma.$executeRaw`
    INSERT INTO "SocialAccount" (id, "userId", platform, "accountType", "externalId", name, "accessToken", "updatedAt")
    VALUES ('a', 'u', 'TWITTER', 'PERSONAL', 'mock', 'Test destination', ${encrypted}, now())
  `
  await prisma.$executeRaw`
    INSERT INTO "Post" (id, "userId", text, status, "scheduledAt", "updatedAt")
    VALUES ('p', 'u', 'existing scheduled post', 'SCHEDULED', ${scheduledAt.toISOString()}::timestamp, now())
  `
  await prisma.$executeRaw`
    INSERT INTO "PostTarget" (id, "postId", "socialAccountId") VALUES ('t', 'p', 'a')
  `
  await prisma.$executeRaw`
    INSERT INTO "ScheduledJob" (id, "postId", "userId", "bullJobId", "runAt")
    VALUES ('s', 'p', 'u', 'post:p', ${scheduledAt.toISOString()}::timestamp)
  `
  const old = await queue.add({ postId: 'p' }, { jobId: 'post:p', delay: 600_000 })
  assert.equal(await old.getState(), 'delayed')
  await queue.close()
  queue = createPublishQueue(queueName)

  copyMigrations(migrations.filter((name) => name >= revisionMigration))
  const upgrade = deploy()
  assert.match(upgrade, /20261203220000_post_schedule_revision/)
  assert.match(upgrade, /20261204000000_post_status_cancelled/)
  const post = await prisma.post.findUniqueOrThrow({ where: { id: 'p' }, include: { scheduledJob: true } })
  assert.equal(post.status, 'SCHEDULED')
  assert.equal(post.scheduleRevision, 0)
  assert.deepEqual(post.scheduledAt, scheduledAt)
  assert.equal(post.scheduledJob?.bullJobId, 'post:p')

  let providerCalls = 0
  http.defaults.adapter = async (config) => {
    assert.equal(config.url, 'https://api.twitter.com/2/tweets')
    providerCalls++
    return { data: { data: { id: 'upgrade-test-publication' } }, status: 201, statusText: 'Created', headers: {}, config }
  }
  const migratedJob = await queue.getJob('post:p')
  assert.ok(migratedJob)
  assert.equal(await migratedJob.getState(), 'delayed')
  const recoveryCompleted = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Bull schedule recovery did not complete')), 10_000)
    queue.on('completed', job => {
      if (job.name !== 'schedule-recovery') return
      clearTimeout(timeout)
      resolve()
    })
  })
  registerPublishProcessor(queue)
  await migratedJob.promote()
  await migratedJob.finished()
  await recoveryCompleted
  const recovery = JSON.parse((await queue.client.get(queue.toKey('schedule-recovery:last'))) ?? '{}')
  assert.ok(Number.isFinite(Date.parse(recovery.completedAt)))
  assert.equal(providerCalls, 1)
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: 'p' } })).status, 'PUBLISHED')
})
