import { prisma } from './prisma'
import { schedulePost } from './scheduler'

/**
 * Idempotent recovery for scheduled posts whose Bull job is missing.
 *
 * The database row (SCHEDULED + scheduleRevision) is authoritative; recovery
 * re-enqueues with the current revision, so a duplicate pass or a concurrent
 * recovery worker can only create jobs for the same revision and the atomic
 * dispatch gate still allows exactly one claim. Bounded to 200 due/upcoming
 * posts per pass.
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
    if (post.scheduledJob?.bullJobId) continue // job exists; the gate decides
    await schedulePost(post.id, post.scheduledAt, post.scheduleRevision)
    await prisma.scheduledJob.upsert({
      where: { postId: post.id },
      update: { runAt: post.scheduledAt },
      create: { postId: post.id, userId: post.userId, runAt: post.scheduledAt },
    })
    enqueued++
  }

  // Bookkeeping for posts that are no longer scheduled.
  await prisma.scheduledJob.deleteMany({ where: { post: { status: { not: 'SCHEDULED' } } } })

  return { checked: candidates.length, enqueued }
}
