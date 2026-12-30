import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-queue-test-key'
const redisUrl = process.env.REDIS_URL
const skip = !dbUrl || !redisUrl ? 'no DATABASE_URL/TEST_DATABASE_URL or REDIS_URL' : false

test('analytics queue is separate from publishing and processes blocked syncs without network calls', { skip, timeout: 30_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createAnalyticsQueue, registerAnalyticsProcessor, ANALYTICS_SYNC_JOB } = await import('../lib/analytics/queue')
  const { createPublishQueue } = await import('../lib/scheduler')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const user = await prisma.user.create({
    data: { email: `analytics-queue-${suffix}@test.invalid`, name: 'Queue Owner', emailVerified: new Date() },
  })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id,
      platform: 'FACEBOOK',
      accountType: 'PAGE',
      externalId: `fb-${suffix}`,
      name: 'Paused Facebook Page',
      accessToken: 'test-token',
      scopes: ['pages_read_engagement', 'read_insights'],
      isActive: true,
    },
  })
  const analyticsQueue = createAnalyticsQueue(`postify:analytics-test:${suffix}`)
  const publishQueue = createPublishQueue(`postify:publish-test:${suffix}`)
  try {
    assert.notEqual(analyticsQueue.name, publishQueue.name)
    registerAnalyticsProcessor(analyticsQueue)
    const completed = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('analytics job timeout')), 15_000)
      analyticsQueue.on('completed', (job, result) => {
        if (job.name !== ANALYTICS_SYNC_JOB) return
        clearTimeout(timer)
        resolve(result)
      })
    })
    const job = await analyticsQueue.add(ANALYTICS_SYNC_JOB, {
      accountId: account.id,
      mode: 'INCREMENTAL',
      force: true,
    }, { attempts: 1, removeOnComplete: true, removeOnFail: true })
    const result = await completed as { status: string; code?: string } | undefined
    assert.equal(result?.status, 'skipped')
    assert.equal(result?.code, 'facebook_integration_paused')
    const run = await prisma.analyticsSyncRun.findFirst({ where: { socialAccountId: account.id } })
    assert.equal(run?.status, 'SKIPPED')
    assert.equal(run?.errorCode, 'facebook_integration_paused')
    assert.ok(job.id)
  } finally {
    await analyticsQueue.obliterate({ force: true }).catch(() => {})
    await analyticsQueue.close().catch(() => {})
    await publishQueue.close().catch(() => {})
    await prisma.socialAccount.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } })
  }
})

test('intelligence refresh schedule stays on the analytics queue and respects the disable flag', { skip, timeout: 20_000 }, async () => {
  const {
    createAnalyticsQueue,
    registerIntelligenceSchedule,
    ANALYTICS_INTELLIGENCE_REFRESH_JOB,
  } = await import('../lib/analytics/queue')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const queue = createAnalyticsQueue(`postify:analytics-intel-schedule-${suffix}`)
  const oldEnabled = process.env.ANALYTICS_INTELLIGENCE_ENABLED
  const oldCron = process.env.ANALYTICS_INTELLIGENCE_CRON
  try {
    process.env.ANALYTICS_INTELLIGENCE_ENABLED = 'false'
    await registerIntelligenceSchedule(queue)
    let repeatables = await queue.getRepeatableJobs()
    assert.equal(repeatables.some(job => job.name === ANALYTICS_INTELLIGENCE_REFRESH_JOB), false)

    process.env.ANALYTICS_INTELLIGENCE_ENABLED = 'true'
    process.env.ANALYTICS_INTELLIGENCE_CRON = '15 5 * * *'
    await registerIntelligenceSchedule(queue)
    repeatables = await queue.getRepeatableJobs()
    const scheduled = repeatables.find(job => job.name === ANALYTICS_INTELLIGENCE_REFRESH_JOB)
    assert.ok(scheduled)
    assert.equal((scheduled as { cron?: string } | undefined)?.cron, '15 5 * * *')
  } finally {
    if (oldEnabled === undefined) delete process.env.ANALYTICS_INTELLIGENCE_ENABLED
    else process.env.ANALYTICS_INTELLIGENCE_ENABLED = oldEnabled
    if (oldCron === undefined) delete process.env.ANALYTICS_INTELLIGENCE_CRON
    else process.env.ANALYTICS_INTELLIGENCE_CRON = oldCron
    await queue.obliterate({ force: true }).catch(() => {})
    await queue.close().catch(() => {})
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
