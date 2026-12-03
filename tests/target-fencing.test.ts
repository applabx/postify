import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `fence-${Date.now()}-${Math.random()}@test.invalid` } })
  const acc = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `x-${user.id}`,
      name: 'x', accessToken: encryptSecret('ok'),
    },
  })
  const post = await prisma.post.create({
    data: {
      userId: user.id, text: 'fence', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
      targets: { create: [{ socialAccountId: acc.id }] },
    },
  })
  const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
  return { prisma, user, acc, post, target }
}

test('P0-2: only one worker can claim a target, and only it may finalize', { skip }, async () => {
  const { claimTarget, finalizeTarget, startTargetDispatch } = await import('../lib/target-fencing')
  const { prisma, user, acc, target } = await fixture()
  try {
    const first = await claimTarget(target.id)
    assert.ok(first, 'first claim succeeds')
    const second = await claimTarget(target.id)
    assert.equal(second, null, 'a concurrent worker cannot claim a claimed target')

    assert.equal(await startTargetDispatch(target.id, first!, acc), true)
    assert.equal(await finalizeTarget(target.id, 'not-my-attempt', { status: 'SUCCESS', externalPostId: 'x' }), false)
    assert.equal(await finalizeTarget(target.id, first!, { status: 'SUCCESS', externalPostId: 'tweet-9' }), true)
    assert.equal(await finalizeTarget(target.id, first!, { status: 'FAILED', errorMessage: 'late' }), false, 'a stale attempt cannot overwrite a finalized row')

    const row = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(row.status, 'SUCCESS')
    assert.equal(row.externalPostId, 'tweet-9')
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: recovery preserves the original fence and accepts late positive evidence', { skip }, async () => {
  const { claimTarget, finalizeTarget, recoverInterruptedPost, startTargetDispatch } = await import('../lib/target-fencing')
  const { prisma, user, acc, post, target } = await fixture()
  try {
    const attempt = await claimTarget(target.id)
    assert.ok(attempt)
    assert.equal(await startTargetDispatch(target.id, attempt, acc), true)
    const cutoff = new Date(Date.now() + 1000)
    assert.equal(await recoverInterruptedPost(post.id, cutoff), true)

    const row = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(row.status, 'FAILED')
    assert.ok(row.attemptStartedAt)
    assert.equal(row.dispatchAttemptId, attempt)
    assert.equal(await claimTarget(target.id), null)
    assert.equal(await finalizeTarget(target.id, 'stale-attempt', { status: 'SUCCESS', externalPostId: 'incorrect' }), false)
    assert.equal(await finalizeTarget(target.id, attempt, { status: 'SUCCESS', externalPostId: 'confirmed' }), true)
    assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status, 'PUBLISHED')
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: recovery may reclaim preflight work, and rejects the old attempt before dispatch', { skip }, async () => {
  const { claimTarget, recoverInterruptedPost, startTargetDispatch } = await import('../lib/target-fencing')
  const { prisma, user, acc, post, target } = await fixture()
  try {
    const old = await claimTarget(target.id)
    assert.ok(old)
    assert.equal(await recoverInterruptedPost(post.id, new Date(Date.now() + 1000)), true)
    const current = await claimTarget(target.id)
    assert.ok(current)
    assert.notEqual(current, old)
    assert.equal(await startTargetDispatch(target.id, old, acc), false)
    assert.equal(await startTargetDispatch(target.id, current, acc), true)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: one concurrent retry admission can reopen targets for the same post version', { skip }, async () => {
  const { claimTarget, finalizeTarget } = await import('../lib/target-fencing')
  const { reopenFailedTargets } = await import('../lib/publish-retry')
  const { prisma, user, post, target } = await fixture()
  try {
    const initial = await claimTarget(target.id)
    assert.ok(initial)
    await finalizeTarget(target.id, initial, { status: 'FAILED', errorMessage: 'validation rejected' })
    const rejected = await prisma.post.findUniqueOrThrow({ where: { id: post.id } })
    const results = await Promise.all(Array.from({ length: 5 }, () =>
      reopenFailedTargets(post.id, user.id, rejected.updatedAt),
    ))
    assert.equal(results.filter((result) => result.state === 'reopened').length, 1)
    assert.equal(results.filter((result) => result.state === 'stale').length, 4)
    assert.equal((await reopenFailedTargets(post.id, 'foreign-owner', rejected.updatedAt)).state, 'missing')

    const retry = await claimTarget(target.id)
    assert.ok(retry)
    await finalizeTarget(target.id, retry, { status: 'FAILED', errorMessage: 'another rejection' })
    assert.equal((await reopenFailedTargets(post.id, user.id, rejected.updatedAt)).state, 'stale')
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: database failure after provider acceptance keeps the dispatch non-replayable', { skip }, async (t) => {
  const { publishPost } = await import('../lib/publisher')
  const { http } = await import('../lib/oauth/http')
  const { isTargetUncertain } = await import('../lib/publishing-outcome')
  const { recoverInterruptedPost } = await import('../lib/target-fencing')
  const { prisma, user, post, target } = await fixture()
  const originalAdapter = http.defaults.adapter
  const mockTransaction = t.mock.method(prisma, '$transaction', async () => {
    throw new Error('injected finalization write failure')
  })
  let requests = 0
  http.defaults.adapter = async (config) => {
    requests++
    return { status: 201, statusText: 'Created', data: { data: { id: 'accepted-1' } }, headers: {}, config }
  }

  try {
    await assert.rejects(() => publishPost(post.id), /injected finalization write failure/)
    mockTransaction.mock.restore()
    assert.equal(requests, 1)
    const inFlight = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(inFlight.status, 'PUBLISHING')
    assert.ok(inFlight.attemptStartedAt)
    await publishPost(post.id)
    await recoverInterruptedPost(post.id, new Date(Date.now() + 1000))
    const after = await publishPost(post.id)
    assert.equal(requests, 1)
    assert.equal(after.status, 'FAILED')
    assert.equal(isTargetUncertain(await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })), true)
  } finally {
    mockTransaction.mock.restore()
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: concurrent finalization keeps aggregate status consistent with persisted destinations', { skip }, async () => {
  const { claimTarget, finalizeTarget, startTargetDispatch } = await import('../lib/target-fencing')
  const { prisma, user, acc, post, target } = await fixture()
  try {
    const secondAccount = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL',
        externalId: `second-${user.id}`, name: 'second', accessToken: acc.accessToken,
      },
    })
    const secondTarget = await prisma.postTarget.create({ data: { postId: post.id, socialAccountId: secondAccount.id } })
    const first = await claimTarget(target.id)
    const second = await claimTarget(secondTarget.id)
    assert.ok(first)
    assert.ok(second)
    assert.equal(await startTargetDispatch(target.id, first, acc), true)
    assert.equal(await startTargetDispatch(secondTarget.id, second, secondAccount), true)

    assert.deepEqual(await Promise.all([
      finalizeTarget(target.id, first, { status: 'FAILED', uncertain: true, errorMessage: 'no response' }),
      finalizeTarget(secondTarget.id, second, { status: 'SUCCESS', externalPostId: 'published-2' }),
    ]), [true, true])
    const partial = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, include: { targets: true } })
    assert.equal(partial.status, 'PARTIAL')
    assert.deepEqual(partial.targets.map((row) => row.status).sort(), ['FAILED', 'SUCCESS'])

    assert.equal(await finalizeTarget(target.id, first, { status: 'SUCCESS', externalPostId: 'published-1' }), true)
    const complete = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, include: { targets: true } })
    assert.equal(complete.status, 'PUBLISHED')
    assert.equal(complete.targets.every((row) => row.status === 'SUCCESS'), true)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
