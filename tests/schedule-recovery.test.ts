import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

test('P0-3: recovery re-enqueues an overdue scheduled post exactly once', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { recoverMissingScheduledJobs } = await import('../lib/schedule-recovery')

  const user = await prisma.user.create({ data: { email: `recover-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `x-rec-${user.id}`,
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'overdue', mediaUrls: [], mediaTypes: [], status: 'SCHEDULED',
        scheduledAt: new Date(Date.now() - 5 * 60_000),
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })

    const first = await recoverMissingScheduledJobs()
    assert.ok(first.enqueued >= 1, 'overdue post is re-enqueued')
    const job = await prisma.scheduledJob.findUnique({ where: { postId: post.id } })
    assert.ok(job?.bullJobId, 'a job row is recorded')

    const second = await recoverMissingScheduledJobs()
    assert.equal(second.enqueued, 0, 'a second pass is idempotent (job row already exists)')
    assert.equal(await prisma.scheduledJob.count({ where: { postId: post.id } }), 1)
  } finally {
    await prisma.scheduledJob.deleteMany({ where: { post: { userId: user.id } } })
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
