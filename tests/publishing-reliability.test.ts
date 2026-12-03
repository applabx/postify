import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
  const { closeSharedRedis } = await import('../lib/redis')
  await closeSharedRedis().catch(() => {})
})

test('durable attempt state and legacy markers both block unsafe retries', async () => {
  const { markUncertain, isUncertain, uncertainDisplayMessage, isTargetUncertain } =
    await import('../lib/publishing-outcome')

  const message = markUncertain('LinkedIn publish outcome unknown')
  assert.equal(isUncertain(message), true)
  assert.equal(uncertainDisplayMessage(message), 'LinkedIn publish outcome unknown')
  assert.equal(isTargetUncertain({ status: 'FAILED', errorMessage: message }), true)
  assert.equal(isTargetUncertain({ status: 'FAILED', errorMessage: 'legacy plain error' }), true)
  assert.equal(isTargetUncertain({ status: 'FAILED', dispatchAttemptId: 'attempt', attemptStartedAt: new Date() }), true)
  assert.equal(isTargetUncertain({ status: 'FAILED', dispatchAttemptId: 'attempt', attemptStartedAt: null }), false)
  assert.equal(isTargetUncertain({ status: 'SUCCESS' }), false)
})

test('retry classification excludes uncertain and disconnected accounts', async () => {
  const { classifyRetryable } = await import('../lib/publishing-outcome')
  const result = classifyRetryable([
    { id: 'a', status: 'FAILED', dispatchAttemptId: 'rejected', errorMessage: 'HTTP 403', socialAccount: { isActive: true } },
    { id: 'b', status: 'FAILED', dispatchAttemptId: 'dispatched', attemptStartedAt: new Date(), socialAccount: { isActive: true } },
    { id: 'c', status: 'FAILED', dispatchAttemptId: 'preflight', errorMessage: 'token expired', socialAccount: { isActive: false } },
    { id: 'd', status: 'SUCCESS' },
    { id: 'e', status: 'PENDING' },
    { id: 'f', status: 'FAILED', errorMessage: 'legacy timeout' },
  ])
  assert.deepEqual(result.retryable, ['a'])
  assert.deepEqual(result.uncertain, ['b', 'f'])
  assert.deepEqual(result.inactive, ['c'])
})

test('ambiguous provider failures are stored as UNCERTAIN, not as retryable failures', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const original = http.defaults.adapter
  http.defaults.adapter = (async () => {
    const err = new Error('timeout of 30000ms exceeded') as Error & { code?: string }
    err.code = 'ECONNABORTED'
    throw err
  }) as any

  const user = await prisma.user.create({ data: { email: `uncertain-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'member-unc',
        name: 'unc', accessToken: encryptSecret('t'),
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'uncertain', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    await publishPost(post.id)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'FAILED')
    assert.ok(t?.attemptStartedAt, 'dispatch timestamp durably records uncertainty')
    assert.ok(String(t.errorMessage).startsWith('[UNCERTAIN]'), String(t.errorMessage))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('token refresh lock allows one holder at a time', async () => {
  const { acquireRefreshLock } = await import('../lib/token-refresh')

  const first = await acquireRefreshLock()
  assert.ok(first, 'first acquisition succeeds')
  const second = await acquireRefreshLock()
  assert.equal(second, null, 'second acquisition is refused while held')
  await first!()
  const third = await acquireRefreshLock()
  assert.ok(third, 'lock is reusable after release')
  await third!()
})

test('invalid refresh grants deactivate the account for reconnection', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { refreshExpiringTokens } = await import('../lib/token-refresh')

  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    const err = new Error('Request failed with status code 400') as Error & {
      response?: unknown
      isAxiosError?: boolean
    }
    err.response = { status: 400, data: { error: 'invalid_grant' }, headers: {}, config }
    err.isAxiosError = true
    throw err
  }) as any

  const user = await prisma.user.create({ data: { email: `reauth-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-reauth',
        name: 'x', accessToken: encryptSecret('at'), refreshToken: encryptSecret('rt'),
        tokenExpiry: new Date(Date.now() + 60_000),
      },
    })
    await refreshExpiringTokens()
    const after = await prisma.socialAccount.findUnique({ where: { id: acc.id } })
    assert.equal(after?.isActive, false, 'account is deactivated and flagged for reconnection')
  } finally {
    http.defaults.adapter = original
    await prisma.socialAccount.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-3: a duplicate job cannot reopen a completed post', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('no provider call expected') }) as any

  const user = await prisma.user.create({ data: { email: `dupjob-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-dup',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'done', mediaUrls: [], mediaTypes: [], status: 'PUBLISHED',
        publishedAt: new Date(),
        targets: { create: [{ socialAccountId: acc.id, status: 'SUCCESS', externalPostId: 'tweet-1' }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(calls, 0, 'a completed post must never be republished by a duplicate job')
    assert.equal(r.successCount, 1)
    const after = await prisma.post.findUnique({ where: { id: post.id } })
    assert.equal(after?.status, 'PUBLISHED', 'status must not return to PUBLISHING')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
