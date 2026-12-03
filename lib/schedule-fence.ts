import type { Post, Prisma } from '@prisma/client'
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

// Editing and cancellation must lose to a worker that has claimed this snapshot,
// as well as to a different edit made after the caller read it.
export async function updatePostBeforeDispatch(
  tx: Prisma.TransactionClient,
  snapshot: Pick<Post, 'id' | 'userId' | 'status' | 'scheduleRevision' | 'updatedAt'>,
  data: Prisma.PostUpdateManyMutationInput,
): Promise<boolean> {
  const { id, userId, status, scheduleRevision, updatedAt } = snapshot
  const updated = await tx.post.updateMany({ where: { id, userId, status, scheduleRevision, updatedAt }, data })
  return updated.count === 1
}
