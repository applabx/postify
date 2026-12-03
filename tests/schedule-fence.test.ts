import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

async function postWith(opts: { status: 'SCHEDULED' | 'CANCELLED'; scheduledAt: Date; revision?: number }) {
  const { prisma } = await import('../lib/prisma')
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@fence.test.invalid` } })
  const post = await prisma.post.create({
    data: {
      userId: user.id, text: 'fence', mediaUrls: [], mediaTypes: [],
      status: opts.status, scheduledAt: opts.scheduledAt, scheduleRevision: opts.revision ?? 3,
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

test('P0-3: cancellation and rescheduling race the worker claim atomically', { skip }, async () => {
  const { claimDueScheduledPost, updatePostBeforeDispatch } = await import('../lib/schedule-fence')
  for (const change of ['CANCELLED', 'SCHEDULED'] as const) {
    const { prisma, user, post } = await postWith({
      status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1_000), revision: 3,
    })
    try {
      const updatedTime = new Date(Date.now() + 60_000)
      const [claimed, changed] = await Promise.all([
        claimDueScheduledPost(post.id, post.scheduleRevision),
        updatePostBeforeDispatch(prisma, post, {
          status: change,
          scheduledAt: change === 'SCHEDULED' ? updatedTime : post.scheduledAt,
          scheduleRevision: { increment: 1 },
        }),
      ])
      assert.equal(Number(claimed) + Number(changed), 1)
      const row = await prisma.post.findUniqueOrThrow({ where: { id: post.id } })
      if (claimed) {
        assert.equal(row.status, 'PUBLISHING')
        assert.equal(row.scheduleRevision, 3)
      } else {
        assert.equal(row.status, change)
        assert.equal(row.scheduleRevision, 4)
      }
      assert.equal(await claimDueScheduledPost(post.id, 3), false, 'old job cannot claim after either outcome')
    } finally {
      await prisma.post.deleteMany({ where: { userId: user.id } })
      await prisma.user.delete({ where: { id: user.id } })
    }
  }
})

test('P0-3: two reschedules racing from the same snapshot persist one time and revision', { skip }, async () => {
  const { updatePostBeforeDispatch } = await import('../lib/schedule-fence')
  const { prisma, user, post } = await postWith({
    status: 'SCHEDULED', scheduledAt: new Date(Date.now() + 30_000), revision: 2,
  })
  try {
    const times = [new Date(Date.now() + 60_000), new Date(Date.now() + 90_000)]
    const changes = await Promise.all(times.map((scheduledAt) => updatePostBeforeDispatch(prisma, post, {
      scheduledAt,
      scheduleRevision: { increment: 1 },
    })))
    assert.equal(changes.filter(Boolean).length, 1)
    const row = await prisma.post.findUniqueOrThrow({ where: { id: post.id } })
    assert.deepEqual(row.scheduledAt, times[changes.indexOf(true)])
    assert.equal(row.scheduleRevision, 3)
  } finally {
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } })
  }
})
