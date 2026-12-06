import { randomUUID } from 'crypto'
import type { PostStatus, Prisma } from '@prisma/client'
import { markUncertain } from './publishing-outcome'
import { prisma } from './prisma'

const PREFLIGHT_PREFIX = 'preflight:'

type PostLock = { status: PostStatus; updatedAt: Date; publishedAt: Date | null }

export async function lockPost(tx: Prisma.TransactionClient, postId: string, userId?: string): Promise<PostLock | undefined> {
  const [post] = await tx.$queryRaw<PostLock[]>`
    SELECT "status", "updatedAt", "publishedAt" FROM "Post"
    WHERE "id" = ${postId} AND (${userId ?? null}::text IS NULL OR "userId" = ${userId ?? null}) FOR UPDATE
  `
  return post
}

export async function updateLockedPostOutcome(
  tx: Prisma.TransactionClient,
  postId: string,
  post: PostLock,
): Promise<void> {
  if (post.status !== 'PUBLISHING' && post.status !== 'FAILED' && post.status !== 'PARTIAL') return

  const grouped = await tx.postTarget.groupBy({
    by: ['status'],
    where: { postId },
    _count: { _all: true },
  })
  const counts = Object.fromEntries(grouped.map((group) => [group.status, group._count._all]))
  if ((counts.PENDING ?? 0) > 0 || (counts.PUBLISHING ?? 0) > 0) return

  const status = !counts.SUCCESS ? 'FAILED'
    : counts.FAILED || counts.SKIPPED ? 'PARTIAL' : 'PUBLISHED'
  if (post.status !== status) {
    await tx.post.update({
      where: { id: postId },
      data: { status, publishedAt: post.publishedAt ?? new Date(), updatedAt: nextPostVersion(post.updatedAt) },
    })
  }
}

export function nextPostVersion(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1))
}

export async function refreshPostOutcome(postId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const post = await lockPost(tx, postId)
    if (post) await updateLockedPostOutcome(tx, postId, post)
  })
}

/** Claims preflight work before the separate, durable dispatch transition. */
export async function claimTarget(targetId: string, scheduleRevision?: number): Promise<string | null> {
  const attemptId = randomUUID()
  const claimed = await prisma.postTarget.updateMany({
    where: {
      id: targetId,
      status: 'PENDING',
      post: {
        status: 'PUBLISHING',
        OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }],
        ...(scheduleRevision !== undefined && { scheduleRevision, scheduledAt: { not: null } }),
      },
    },
    data: { status: 'PUBLISHING', dispatchAttemptId: PREFLIGHT_PREFIX + attemptId, attemptStartedAt: new Date() },
  })
  return claimed.count === 1 ? attemptId : null
}

/** Checks the grant and records that publication might have left Postify. */
export async function startTargetDispatch(
  targetId: string,
  attemptId: string,
  account: { userId: string; accessToken: string; pageToken?: string | null },
  scheduleRevision?: number,
): Promise<boolean> {
  const started = await prisma.postTarget.updateMany({
    where: {
      id: targetId,
      status: 'PUBLISHING',
      dispatchAttemptId: PREFLIGHT_PREFIX + attemptId,
      post: {
        userId: account.userId,
        status: 'PUBLISHING',
        OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }],
        ...(scheduleRevision !== undefined && { scheduleRevision, scheduledAt: { not: null } }),
      },
      socialAccount: {
        userId: account.userId,
        isActive: true,
        accessToken: account.accessToken,
        pageToken: account.pageToken ?? null,
      },
    },
    data: { dispatchAttemptId: attemptId, attemptStartedAt: new Date() },
  })
  return started.count === 1
}

type TargetOutcome =
  | { status: 'SUCCESS'; externalPostId: string; externalUrl?: string; externalStatus?: string }
  | { status: 'FAILED'; errorMessage: string; uncertain?: boolean }

export async function finalizeTarget(
  targetId: string,
  attemptId: string,
  outcome: TargetOutcome,
): Promise<boolean> {
  if (outcome.status === 'SUCCESS' && !outcome.externalPostId.trim()) {
    throw new Error('A successful target requires an external publication identifier')
  }

  return prisma.$transaction(async (tx) => {
    const target = await tx.postTarget.findUnique({ where: { id: targetId }, select: { postId: true } })
    if (!target) return false
    const post = await lockPost(tx, target.postId)
    if (!post) return false
    const updated = await tx.postTarget.updateMany({
      where: {
        id: targetId,
        OR: [
          { status: 'PUBLISHING', dispatchAttemptId: attemptId },
          // A definitive preflight failure never entered the delivery phase.
          ...(outcome.status === 'FAILED'
            ? [{ status: 'PUBLISHING' as const, dispatchAttemptId: PREFLIGHT_PREFIX + attemptId }]
            : []),
          // A late confirmation from the original dispatch may resolve uncertainty.
          ...(outcome.status === 'SUCCESS'
            ? [{ status: 'FAILED' as const, dispatchAttemptId: attemptId, attemptStartedAt: { not: null } }]
            : []),
        ],
      },
      data: outcome.status === 'SUCCESS' ? {
        status: 'SUCCESS',
        externalPostId: outcome.externalPostId,
        externalUrl: outcome.externalUrl ?? null,
        externalStatus: outcome.externalStatus ?? null,
        errorMessage: null,
        publishedAt: new Date(),
      } : {
        status: 'FAILED',
        externalPostId: null,
        errorMessage: outcome.errorMessage,
        publishedAt: null,
        dispatchAttemptId: attemptId,
        ...(!outcome.uncertain && { attemptStartedAt: null }),
      },
    })
    if (updated.count !== 1) return false
    await updateLockedPostOutcome(tx, target.postId, post)
    return true
  })
}

/** Resolve one interrupted post without overwriting a concurrent dispatcher. */
export async function recoverInterruptedPost(postId: string, olderThan: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const post = await lockPost(tx, postId)
    if (!post || post.status !== 'PUBLISHING' || post.updatedAt >= olderThan) return false

    await tx.postTarget.updateMany({
      where: {
        postId,
        status: 'PUBLISHING',
        dispatchAttemptId: { startsWith: PREFLIGHT_PREFIX },
        attemptStartedAt: { lt: olderThan },
      },
      data: { status: 'PENDING', dispatchAttemptId: null, attemptStartedAt: null, errorMessage: null },
    })

    await tx.postTarget.updateMany({
      where: {
        postId,
        status: 'PUBLISHING',
        OR: [
          { attemptStartedAt: { lt: olderThan }, NOT: { dispatchAttemptId: { startsWith: PREFLIGHT_PREFIX } } },
          { dispatchAttemptId: null },
        ],
      },
      data: {
        status: 'FAILED',
        errorMessage: markUncertain('Publication may have reached the provider. Verify it on the platform.'),
      },
    })

    await updateLockedPostOutcome(tx, postId, post)
    return true
  })
}
