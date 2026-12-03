import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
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
  return { prisma, user, post, target }
}

test('P0-2: only one worker can claim a target, and only it may finalize', { skip }, async () => {
  const { claimTarget, finalizeTarget } = await import('../lib/target-fencing')
  const { prisma, user, target } = await fixture()
  try {
    const first = await claimTarget(target.id)
    assert.ok(first, 'first claim succeeds')
    const second = await claimTarget(target.id)
    assert.equal(second, null, 'a concurrent worker cannot claim a claimed target')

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

test('P0-2: an interrupted attempt is released as uncertain, never silently retried', { skip }, async () => {
  const { claimTarget, abandonStaleAttempts } = await import('../lib/target-fencing')
  const { prisma, user, target } = await fixture()
  try {
    assert.ok(await claimTarget(target.id))
    const released = await abandonStaleAttempts(new Date(Date.now() + 1000))
    assert.equal(released, 1)
    const row = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(row.status, 'FAILED')
    assert.ok(String(row.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal(row.dispatchAttemptId, null)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
