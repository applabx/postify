import { prisma } from './prisma'
import { classifyRetryable } from './publishing-outcome'
import { lockPost, nextPostVersion } from './target-fencing'

export async function reopenFailedTargets(postId: string, userId: string, expectedUpdatedAt: Date) {
  return prisma.$transaction(async (tx) => {
    const post = await lockPost(tx, postId, userId)
    if (!post) return { state: 'missing' } as const
    if ((post.status !== 'FAILED' && post.status !== 'PARTIAL') ||
      post.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      return { state: 'stale' } as const
    }

    const targets = await tx.postTarget.findMany({
      where: { postId, status: 'FAILED' },
      include: { socialAccount: { select: { isActive: true, userId: true, updatedAt: true } } },
    })
    const { retryable, uncertain, inactive } = classifyRetryable(
      targets.map((target) => target.socialAccount.userId === userId ? target : {
        ...target, socialAccount: { isActive: false },
      }),
      post.updatedAt,
    )

    const reopened = await tx.postTarget.updateMany({
      where: {
        id: { in: retryable },
        status: 'FAILED',
        attemptStartedAt: null,
        dispatchAttemptId: { not: null },
        externalPostId: null,
        socialAccount: { userId, isActive: true },
      },
      data: { status: 'PENDING', errorMessage: null, publishedAt: null },
    })
    if (reopened.count === 0) {
      return { state: 'blocked', uncertain: uncertain.length, inactive: inactive.length } as const
    }

    await tx.post.update({
      where: { id: postId },
      data: { status: 'PUBLISHING', updatedAt: nextPostVersion(post.updatedAt) },
    })
    return { state: 'reopened', count: reopened.count, uncertain: uncertain.length, inactive: inactive.length } as const
  })
}
