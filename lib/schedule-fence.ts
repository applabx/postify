import { prisma } from './prisma'

/**
 * The single atomic gate between a queued job and a provider call.
 *
 * A job may only dispatch when the post is still SCHEDULED, still at the
 * revision embedded in the job identity, and actually due. Cancellation,
 * rescheduling, early execution and duplicate jobs all fail this update and
 * therefore never reach a provider.
 */
export async function claimDueScheduledPost(
  postId: string,
  revision: number,
  now: Date = new Date()
): Promise<boolean> {
  const claimed = await prisma.post.updateMany({
    where: {
      id: postId,
      status: 'SCHEDULED',
      scheduleRevision: revision,
      scheduledAt: { lte: now },
    },
    data: { status: 'PUBLISHING' },
  })
  return claimed.count === 1
}
