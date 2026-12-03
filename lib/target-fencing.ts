import { randomUUID } from 'crypto'
import { prisma } from './prisma'

/**
 * Durable dispatch fencing for PostTarget rows.
 *
 * A worker records an attempt id before calling a provider, and may only
 * finalize the row while it still owns that id. An interrupted worker, a lost
 * response or a failed finalization therefore cannot let another worker
 * overwrite the outcome — and the target is never silently retried.
 */
export async function claimTarget(targetId: string): Promise<string | null> {
  const attemptId = randomUUID()
  const claimed = await prisma.postTarget.updateMany({
    where: { id: targetId, status: 'PENDING' },
    data: { status: 'PUBLISHING', dispatchAttemptId: attemptId, attemptStartedAt: new Date() },
  })
  return claimed.count === 1 ? attemptId : null
}

export async function finalizeTarget(
  targetId: string,
  attemptId: string,
  outcome: { status: 'SUCCESS' | 'FAILED'; externalPostId?: string; errorMessage?: string }
): Promise<boolean> {
  const updated = await prisma.postTarget.updateMany({
    where: { id: targetId, dispatchAttemptId: attemptId, status: 'PUBLISHING' },
    data: {
      status: outcome.status,
      externalPostId: outcome.externalPostId ?? null,
      errorMessage: outcome.errorMessage ?? null,
      publishedAt: outcome.status === 'SUCCESS' ? new Date() : null,
    },
  })
  return updated.count === 1
}

/** Release the fence of an attempt whose process died before finalizing. */
export async function abandonStaleAttempts(olderThan: Date): Promise<number> {
  const released = await prisma.postTarget.updateMany({
    where: { status: 'PUBLISHING', attemptStartedAt: { lt: olderThan } },
    data: {
      status: 'FAILED',
      errorMessage: '[UNCERTAIN] Publish interrupted — verify on the platform before retrying',
      dispatchAttemptId: null,
    },
  })
  return released.count
}
