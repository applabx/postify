import { prisma } from './prisma'
import { schedulePost } from './scheduler'

/**
 * Idempotent recovery for SCHEDULED posts whose Bull job is missing.
 *
 * The database row is authoritative; recovery re-enqueues with the CURRENT
 * scheduleRevision, so concurrent passes and restarts can only create jobs for
 * the same revision and the atomic dispatch gate still permits one claim.
 * Bounded to 200 due/upcoming posts per pass.
 */
export async function recoverMissingScheduledJobs(limit = 200): Promise<{ checked: number; enqueued: number }> {
  const horizon = new Date(Date.now() + 7 * 24 * 3600 * 1000)
  const candidates = await prisma.post.findMany({
    where: { status: 'SCHEDULED', scheduledAt: { lte: horizon } },
    select: {
      id: true,
      userId: true,
      scheduleRevision: true,
      scheduledAt: true,
      scheduledJob: { select: { bullJobId: true } },
    },
    orderBy: { scheduledAt: 'asc' },
    take: limit,
  })

  let enqueued = 0
  for (const post of candidates) {
    if (!post.scheduledAt) continue
    if (post.scheduledJob?.bullJobId) continue // a job row exists; the gate decides
    const bullJobId = await schedulePost(post.id, post.scheduledAt, post.scheduleRevision)
    await prisma.scheduledJob.upsert({
      where: { postId: post.id },
      update: { runAt: post.scheduledAt, bullJobId },
      create: { postId: post.id, userId: post.userId, runAt: post.scheduledAt, bullJobId },
    })
    enqueued++
  }

  await prisma.scheduledJob.deleteMany({ where: { post: { status: { not: 'SCHEDULED' } } } })
  return { checked: candidates.length, enqueued }
}
