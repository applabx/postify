import type Bull from 'bull'
import { prisma } from './prisma'
import { getPublishQueue, hasLiveScheduledJob, queueScheduledPost } from './scheduler'
import { safeError } from './safe-error'

const RECOVERY_HORIZON_MS = 7 * 24 * 60 * 60 * 1000

export async function recoverMissingScheduledJobs(
  pageSize = 50,
  queue: Bull.Queue = getPublishQueue(),
  now = new Date(),
): Promise<{ checked: number; enqueued: number }> {
  const horizon = new Date(now.getTime() + RECOVERY_HORIZON_MS)
  let after: { id: string; scheduledAt: Date } | undefined
  let checked = 0
  let enqueued = 0

  // Advance past healthy rows and errors so either cannot starve later posts.
  for (;;) {
    const candidates = await prisma.post.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledAt: { lte: horizon },
        ...(after && { OR: [
          { scheduledAt: { gt: after.scheduledAt } },
          { scheduledAt: after.scheduledAt, id: { gt: after.id } },
        ] }),
      },
      select: {
        id: true,
        userId: true,
        scheduleRevision: true,
        scheduledAt: true,
        scheduledJob: { select: { bullJobId: true, runAt: true } },
      },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      take: pageSize,
    })
    if (!candidates.length) break

    for (const candidate of candidates) {
      if (!candidate.scheduledAt) continue
      const post = { ...candidate, scheduledAt: candidate.scheduledAt }
      after = post
      checked++
      try {
        if (await hasLiveScheduledJob(post, queue)) continue
        if (await queueScheduledPost(post, queue)) enqueued++
      } catch (err) {
        console.error(`[Scheduler] Could not recover schedule ${post.id}:`, safeError(err))
      }
    }
    if (candidates.length < pageSize) break
  }
  return { checked, enqueued }
}
