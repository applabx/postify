import { test, after } from 'node:test'
import assert from 'node:assert/strict'

// Publish state machine with mocked platform APIs (no network, no real posts).
// Uses TEST_DATABASE_URL when set (isolated test DB), else DATABASE_URL (CI).
const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = "false" // explicit: dotenv must not re-enable dry-run
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('publishPost: success, failure, partial status, and no republish on re-run', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: string[] = []
  const originalAdapter = http.defaults.adapter
  // Mock X/Twitter API: token "ok" succeeds, token "fail" gets HTTP 403.
  http.defaults.adapter = (async (config: any) => {
    const auth = String(config.headers?.Authorization ?? config.headers?.get?.('Authorization') ?? '')
    calls.push(`${config.method} ${config.url} ${auth}`)
    if (auth.endsWith(' ok')) {
      return { data: { data: { id: 'tweet-123' } }, status: 201, statusText: 'Created', headers: {}, config }
    }
    const err: any = new Error('Request failed with status code 403')
    err.response = { status: 403, data: { detail: 'Forbidden' }, headers: {}, config }
    err.isAxiosError = true
    throw err
  }) as any

  const email = `mock-publish-${Date.now()}@test.invalid`
  const user = await prisma.user.create({ data: { email } })
  try {
    const mk = (externalId: string, token: string) =>
      prisma.socialAccount.create({
        data: {
          userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId,
          name: externalId, accessToken: encryptSecret(token),
        },
      })
    const okAcc = await mk('x-ok', 'ok')
    const failAcc = await mk('x-fail', 'fail')
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'mocked publish test', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: okAcc.id }, { socialAccountId: failAcc.id }] },
      },
    })

    const result = await publishPost(post.id)
    assert.equal(result.successCount, 1)
    assert.equal(result.failCount, 1)

    const targets = await prisma.postTarget.findMany({ where: { postId: post.id } })
    const ok = targets.find((t) => t.socialAccountId === okAcc.id)!
    const failed = targets.find((t) => t.socialAccountId === failAcc.id)!
    assert.equal(ok.status, 'SUCCESS')
    assert.equal(ok.externalPostId, 'tweet-123')
    assert.equal(failed.status, 'FAILED')
    assert.match(failed.errorMessage ?? '', /403/)
    assert.equal((await prisma.post.findUnique({ where: { id: post.id } }))!.status, 'PARTIAL')
    assert.equal(calls.length, 2)

    // Re-running (e.g. a duplicated or retried job) must not call the platform again.
    await publishPost(post.id)
    assert.equal(calls.length, 2, 'finalized targets must never be republished')
  } finally {
    http.defaults.adapter = originalAdapter
    // PostTarget->SocialAccount is RESTRICT, so remove posts (cascading targets) first.
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
