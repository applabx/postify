import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

async function postWith(opts: { status: 'SCHEDULED' | 'CANCELLED'; scheduledAt: Date; revision?: number }) {
  const { prisma } = await import('../lib/prisma')
  const user = await prisma.user.create({ data: { email: `fence-${Date.now()}-${Math.random()}@test.invalid` } })
  const post = await prisma.post.create({
    data: {
      userId: user.id, text: 'fence', mediaUrls: [], mediaTypes: [],
      status: opts.status as never, scheduledAt: opts.scheduledAt, scheduleRevision: opts.revision ?? 3,
    },
  })
  return { prisma, user, post }
}

test('P0-3: only the current revision of a due, SCHEDULED post may dispatch', { skip }, async () => {
  const { claimDueScheduledPost } = await import('../lib/schedule-fence')
  const { prisma, user, post } = await postWith({ status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1000), revision: 3 })
  try {
    assert.equal(await claimDueScheduledPost(post.id, 2), false, 'obsolete revision rejected')
    assert.equal(await claimDueScheduledPost(post.id, 3, new Date(Date.now() - 60_000)), false, 'not due yet rejected')
    assert.equal(await claimDueScheduledPost(post.id, 3), true, 'current revision + due claims')
    assert.equal(await claimDueScheduledPost(post.id, 3), false, 'duplicate job cannot claim twice')
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0-3: CANCELLED posts never dispatch', { skip }, async () => {
  const { claimDueScheduledPost } = await import('../lib/schedule-fence')
  const { prisma, user, post } = await postWith({ status: 'CANCELLED', scheduledAt: new Date(Date.now() - 1000), revision: 4 })
  try {
    assert.equal(await claimDueScheduledPost(post.id, 4), false)
    const row = await prisma.post.findUniqueOrThrow({ where: { id: post.id } })
    assert.equal(row.status, 'CANCELLED')
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
