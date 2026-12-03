import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { publishPost } from '@/lib/publisher'
import { classifyRetryable } from '@/lib/publishing-outcome'

/**
 * POST /api/posts/[id]/retry — retry the failed targets of a post.
 *
 * Safety rules (enforced server-side, not just in the UI):
 *  - uncertain outcomes are NEVER retried: the provider may already have the
 *    post, so a retry could double-publish; the caller must reconcile manually.
 *  - targets on disconnected accounts are skipped with a reconnect hint.
 *  - a post currently publishing cannot be retried (409).
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { id } = await params

  const post = await prisma.post.findFirst({
    where: { id, userId: session.user.id },
    include: { targets: { include: { socialAccount: { select: { isActive: true } } } } },
  })
  if (!post) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (post.status === 'PUBLISHING') {
    return NextResponse.json({ error: 'This post is currently publishing' }, { status: 409 })
  }

  const { retryable, uncertain, inactive } = classifyRetryable(post.targets)
  if (uncertain.length > 0) {
    return NextResponse.json(
      {
        error: 'Some destinations have an uncertain outcome. Verify them on the platform before retrying.',
        uncertain: uncertain.length,
      },
      { status: 409 }
    )
  }
  if (retryable.length === 0) {
    return NextResponse.json(
      {
        error:
          inactive.length > 0
            ? 'Reconnect the affected accounts before retrying.'
            : 'No failed targets to retry',
        inactive: inactive.length,
      },
      { status: 409 }
    )
  }

  // Atomic conditional retry: only targets still FAILED can be reopened, so a
  // concurrent publish/retry that already claimed or finalized them is never
  // overwritten and successes are never re-published.
  const reopened = await prisma.postTarget.updateMany({
    where: { id: { in: retryable }, status: 'FAILED' },
    data: { status: 'PENDING', errorMessage: null, publishedAt: null },
  })
  if (reopened.count === 0) {
    return NextResponse.json({ error: 'Those destinations are no longer retryable', retried: 0 }, { status: 409 })
  }
  await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })

  const result = await publishPost(post.id)
  return NextResponse.json({
    retried: reopened.count,
    skippedInactive: inactive.length,
    ...result,
  })
}
