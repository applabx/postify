import { test, after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
if (process.env.CI === 'true') process.env.REDIS_URL ||= 'redis://127.0.0.1:6379'
const skip = !dbUrl || !process.env.REDIS_URL ? 'no local PostgreSQL or Redis test URL' : false
const recoveryTime = new Date('2020-01-01T00:00:00Z')

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})

async function fixture(t: TestContext) {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const scheduler = await import('../lib/scheduler')
  const { recoverMissingScheduledJobs } = await import('../lib/schedule-recovery')

  // Queue keys are isolated from the web server and other test processes.
  const queueName = `postify:scheduling-test:${randomUUID()}`
  const queues = [scheduler.createPublishQueue(queueName)]
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@schedule.test.invalid` } })
  let resolveProviderStarted!: () => void
  const providerStarted = new Promise<void>((resolve) => { resolveProviderStarted = resolve })
  let finishProvider: Promise<void> | undefined
  const providerCalls: number[] = []
  const adapter = http.defaults.adapter
  http.defaults.adapter = async (config) => {
    assert.equal(config.url, 'https://api.twitter.com/2/tweets')
    providerCalls.push(Date.now())
    resolveProviderStarted()
    await finishProvider
    return { data: { data: { id: 'mock-tweet' } }, status: 201, statusText: 'Created', headers: {}, config }
  }

  t.after(async () => {
    http.defaults.adapter = adapter
    const queue = queues.at(-1)!
    await queue.pause(true)
    await queue.obliterate({ force: true })
    await queue.close()
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } })
  })

  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: randomUUID(),
      name: 'Test destination', accessToken: encryptSecret('test-token'),
    },
  })
  async function createPost(scheduledAt: Date, scheduleRevision = 0) {
    return prisma.post.create({
      data: {
        userId: user.id, text: 'schedule test', mediaUrls: [], mediaTypes: [], status: 'SCHEDULED',
        scheduledAt, scheduleRevision, targets: { create: [{ socialAccountId: account.id }] },
      },
    }).then((post) => ({ ...post, scheduledAt }))
  }

  return {
    ...scheduler,
    createPost,
    finishProviderAfter(promise: Promise<void>) { finishProvider = promise },
    async restart() {
      await queues.at(-1)!.close()
      const queue = scheduler.createPublishQueue(queueName)
      queues.push(queue)
      return queue
    },
    prisma, providerCalls, providerStarted, queue: queues[0],
    recover: () => recoverMissingScheduledJobs(1, queues.at(-1)!, recoveryTime),
  }
}

test('P0-3: recovery scans past healthy schedules and repairs missing Redis jobs within the horizon', { skip, timeout: 30_000 }, async (t) => {
  const f = await fixture(t)
  const healthy = await f.createPost(new Date('2019-12-29T00:00:00Z'))
  const missing = await f.createPost(new Date('2019-12-30T00:00:00Z'), 3)
  const outsideHorizon = await f.createPost(new Date('2020-01-09T00:00:00Z'))
  await f.queueScheduledPost(healthy, f.queue)
  const missingJobId = await f.queueScheduledPost(missing, f.queue)
  await (await f.queue.getJob(missingJobId!))!.remove()
  // Recovery scans the shared database: tolerate posts owned by concurrent
  // test files while still requiring this file's missing job to be repaired.
  assert.ok((await f.recover()).enqueued >= 1)
  assert.ok(await f.queue.getJob(missingJobId!))
  assert.equal(await f.prisma.scheduledJob.findUnique({ where: { postId: outsideHorizon.id } }), null)
  // A second pass must not duplicate this post's job (the missing job is live).
  const secondJob = await f.queue.getJob(missingJobId!)
  await f.recover()
  assert.equal(await f.queue.getJob(missingJobId!).then(job => job?.id), secondJob?.id)
  assert.equal(f.providerCalls.length, 0)
})

test('P0-3: recovery handles Redis failure, a database failure after enqueue, and concurrent reconcilers', { skip, timeout: 15_000 }, async (t) => {
  const f = await fixture(t)
  const post = await f.createPost(new Date('2019-12-31T00:00:00Z'), 2)
  const canonicalId = `post:${post.id}:2`
  const addMock = t.mock.method(f.queue, 'add', async () => { throw new Error('test Redis outage') })
  await assert.rejects(f.queueScheduledPost(post, f.queue), /test Redis outage/)
  addMock.mock.restore()
  assert.equal(await f.prisma.scheduledJob.findUnique({ where: { postId: post.id } }), null)

  const dbMock = t.mock.method(f.prisma, '$transaction', async () => { throw new Error('test PostgreSQL outage') })
  await assert.rejects(f.queueScheduledPost(post, f.queue), /test PostgreSQL outage/)
  dbMock.mock.restore()
  assert.ok(await f.queue.getJob(canonicalId), 'Redis enqueue occurred before the database error')
  assert.equal(await f.prisma.scheduledJob.findUnique({ where: { postId: post.id } }), null)

  await Promise.all([f.recover(), f.recover()])
  assert.equal((await f.prisma.scheduledJob.findUniqueOrThrow({ where: { postId: post.id } })).bullJobId, canonicalId)
  const waiting = (await f.queue.getWaiting()).map((job) => job.id)
  assert.ok(waiting.includes(canonicalId))
  assert.equal(waiting.filter((id) => String(id).includes(post.id)).length, 1, 'exactly one job for this post')
  assert.equal(f.providerCalls.length, 0)
})

test('P0-3: an early job defers without calling the provider, then publishes once when due', { skip, timeout: 15_000 }, async (t) => {
  const f = await fixture(t)
  const post = await f.createPost(new Date(Date.now() + 2_500), 2)
  const jobId = await f.queueScheduledPost(post, f.queue)
  const job = await f.queue.getJob(jobId!)
  assert.ok(job)
  const failed = once(f.queue, 'failed')
  void f.queue.process((queued) => f.dispatchScheduledJob(f.queue, queued))
  await job.promote()
  const [, error] = await failed
  assert.match(error.message, /before its due time/)
  assert.equal(f.providerCalls.length, 0)
  await job.finished()
  assert.equal(f.providerCalls.length, 1)
  assert.ok(f.providerCalls[0] >= post.scheduledAt.getTime())
})

test('P0-3: restart handles legacy jobs, an obsolete job, and duplicate jobs without replay', { skip, timeout: 15_000 }, async (t) => {
  const f = await fixture(t)
  const due = new Date(Date.now() - 1_000)
  const legacy = await f.createPost(due)
  const obsolete = await f.createPost(due, 1)
  const resumed = await f.createPost(due, 4)
  // Interrupt after claiming the parent. There has been no provider dispatch.
  const { claimDueScheduledPost } = await import('../lib/schedule-fence')
  assert.equal(await claimDueScheduledPost(resumed.id, 4), true)

  const legacyId = `post:${legacy.id}`
  const oldId = `post:${obsolete.id}`
  const duplicateId = `post:${legacy.id}:0`
  const resumedId = `post:${resumed.id}:4`
  await f.queue.add({ postId: legacy.id }, { jobId: legacyId, delay: 50 })
  await f.queue.add({ postId: obsolete.id }, { jobId: oldId, delay: 50 })
  await f.queue.add({ postId: legacy.id, revision: 0 }, { jobId: duplicateId, delay: 50 })
  await f.queue.add({ postId: resumed.id, revision: 4 }, { jobId: resumedId, delay: 50 })

  const restarted = await f.restart()
  void restarted.process(4, (job) => f.dispatchScheduledJob(restarted, job))
  const jobs = await Promise.all([legacyId, oldId, duplicateId, resumedId].map((id) => restarted.getJob(id)))
  await Promise.all(jobs.map((job) => job!.finished()))
  assert.equal(f.providerCalls.length, 2)
  const result = await f.prisma.post.findMany({ where: { id: { in: [legacy.id, obsolete.id, resumed.id] } } })
  const results = new Map(result.map((post) => [post.id, post.status]))
  assert.equal(results.get(legacy.id), 'PUBLISHED')
  assert.equal(results.get(obsolete.id), 'SCHEDULED')
  assert.equal(results.get(resumed.id), 'PUBLISHED')
})

test('P0-3: cancellation loses to an in-flight provider request', { skip, timeout: 15_000 }, async (t) => {
  const f = await fixture(t)
  const { updatePostBeforeDispatch } = await import('../lib/schedule-fence')
  const post = await f.createPost(new Date(Date.now() - 1_000), 1)
  const jobId = await f.queueScheduledPost(post, f.queue)
  let release!: () => void
  f.finishProviderAfter(new Promise<void>((resolve) => { release = resolve }))
  void f.queue.process((job) => f.dispatchScheduledJob(f.queue, job))
  try {
    await f.providerStarted
    const cancelled = await updatePostBeforeDispatch(f.prisma, post, { status: 'CANCELLED' })
    assert.equal(cancelled, false)
  } finally {
    release()
  }
  await (await f.queue.getJob(jobId!))!.finished()
  assert.equal(f.providerCalls.length, 1)
  assert.equal((await f.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status, 'PUBLISHED')
})
