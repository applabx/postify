import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

test('P0: concurrent identical submissions create exactly one post', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { createPostIdempotent } = await import('../lib/post-idempotency')

  const user = await prisma.user.create({ data: { email: `idem-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-idem',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const key = `key-${Date.now()}`
    const mk = () => createPostIdempotent({
      userId: user.id, submissionKey: key, text: 'idem', mediaUrls: [], mediaTypes: [],
      status: 'PUBLISHING', scheduledAt: null, targets: [{ socialAccountId: acc.id }],
    })

    const results = await Promise.all(Array.from({ length: 8 }, mk))
    const ids = new Set(results.map((r) => r.post.id))
    assert.equal(ids.size, 1, 'all concurrent submits must resolve to one post')
    assert.equal(results.filter((r) => r.created).length, 1, 'exactly one creation wins')
    assert.equal(await prisma.post.count({ where: { userId: user.id } }), 1)

    // An intentional new submission with a new key is allowed.
    const second = await createPostIdempotent({
      userId: user.id, submissionKey: `${key}-b`, text: 'second', mediaUrls: [], mediaTypes: [],
      status: 'PUBLISHING', scheduledAt: null, targets: [{ socialAccountId: acc.id }],
    })
    assert.equal(second.created, true)
    assert.equal(await prisma.post.count({ where: { userId: user.id } }), 2)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0: submissions without a key are unaffected (legacy clients)', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { createPostIdempotent } = await import('../lib/post-idempotency')

  const user = await prisma.user.create({ data: { email: `idem-nokey-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-nokey',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const args = {
      userId: user.id, submissionKey: null, text: 'a', mediaUrls: [], mediaTypes: [],
      status: 'PUBLISHING' as const, scheduledAt: null, targets: [{ socialAccountId: acc.id }],
    }
    await createPostIdempotent(args)
    await createPostIdempotent(args)
    assert.equal(await prisma.post.count({ where: { userId: user.id } }), 2)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-2: same key with different payload is rejected as a conflict', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { createPostIdempotent, SubmissionConflictError } = await import('../lib/post-idempotency')

  const user = await prisma.user.create({ data: { email: `conflict-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-conf',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const key = `conflict-${Date.now()}`
    const mk = (text: string) => createPostIdempotent({
      userId: user.id, submissionKey: key, text, mediaUrls: [], mediaTypes: [],
      status: 'PUBLISHING', scheduledAt: null, targets: [{ socialAccountId: acc.id }],
    })
    await mk('first content')
    await assert.rejects(() => mk('different content'), (e: Error) => e instanceof SubmissionConflictError)
    // identical payload still resolves to the original submission
    const replay = await mk('first content')
    assert.equal(replay.created, false)
    assert.equal(await prisma.post.count({ where: { userId: user.id } }), 1)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
