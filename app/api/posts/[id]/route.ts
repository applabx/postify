import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// GET /api/posts/[id]
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params

  const post = await prisma.post.findFirst({
    where: { id, userId: (session.user as any).id },
    include: {
      targets: {
        include: {
          socialAccount: {
            select: { id: true, platform: true, name: true, handle: true, avatarUrl: true },
          },
        },
      },
      scheduledJob: true,
    },
  })

  if (!post) {
    return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  }

  return NextResponse.json({ post })
}

// DELETE /api/posts/[id] — cancel a scheduled post
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params

  const post = await prisma.post.findFirst({
    where: { id, userId: (session.user as any).id },
    include: { scheduledJob: true },
  })

  if (!post) {
    return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  }

  // Drafts are deleted outright (ownership already enforced above); scheduled
  // posts are cancelled. Published/publishing posts are never deleted here.
  if (post.status === 'DRAFT') {
    await prisma.post.delete({ where: { id: post.id } })
    return NextResponse.json({ deleted: true, status: 'draft-removed' })
  }

  if (post.status !== 'SCHEDULED') {
    return NextResponse.json({ error: 'Only drafts and scheduled posts can be removed' }, { status: 400 })
  }

  // Atomic cancel: bump the revision and only transition a still-SCHEDULED post.
  const cancelled = await prisma.post.updateMany({
    where: { id: post.id, status: 'SCHEDULED' },
    data: {
      status: 'FAILED',
      scheduleRevision: { increment: 1 },
    },
  })
  if (cancelled.count === 0) {
    return NextResponse.json(
      { error: 'This post is already publishing or no longer scheduled — cancellation did not prevent publication.' },
      { status: 409 }
    )
  }

  // Remove from BullMQ queue
  if (post.scheduledJob?.bullJobId) {
    try {
      const { cancelScheduledPost } = await import('@/lib/scheduler')
      await cancelScheduledPost(post.scheduledJob.bullJobId)
    } catch (err) {
      console.warn('Could not remove BullMQ job:', err)
    }
  }

  // Delete post + cascade deletes targets and scheduledJob
  await prisma.post.delete({ where: { id } })

  return NextResponse.json({ success: true })
}

// PATCH /api/posts/[id] — edit a draft or reschedule a scheduled post.
// Cancelled/published posts are immutable here; publishing is never triggered
// by an edit, so an edit can never double-publish.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { id } = await params

  const body = await req.json().catch(() => null) as
    | { text?: string; overrides?: Record<string, string>; scheduledAt?: string | null; expectedUpdatedAt?: string }
    | null
  if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })

  const post = await prisma.post.findFirst({
    where: { id, userId: session.user.id },
    include: { targets: true, scheduledJob: true },
  })
  if (!post) return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  if (post.status !== 'DRAFT' && post.status !== 'SCHEDULED') {
    return NextResponse.json({ error: 'Only drafts and scheduled posts can be edited' }, { status: 409 })
  }

  // Optimistic concurrency: a stale editor must not overwrite newer content.
  if (body.expectedUpdatedAt && body.expectedUpdatedAt !== post.updatedAt.toISOString()) {
    return NextResponse.json(
      { error: 'This draft changed in another tab or session. Reload before saving.', conflict: true },
      { status: 409 }
    )
  }

  const text = body.text?.trim()
  if (text !== undefined && (text.length === 0 || text.length > 63206)) {
    return NextResponse.json({ error: 'Text must be between 1 and 63206 characters' }, { status: 400 })
  }

  let scheduledAt: Date | null = post.scheduledAt
  if (body.scheduledAt !== undefined) {
    if (body.scheduledAt === null) {
      scheduledAt = null
    } else {
      const when = new Date(body.scheduledAt)
      if (Number.isNaN(when.getTime())) {
        return NextResponse.json({ error: 'Invalid scheduled time' }, { status: 400 })
      }
      if (when.getTime() <= Date.now()) {
        return NextResponse.json({ error: 'Scheduled time must be in the future' }, { status: 400 })
      }
      scheduledAt = when
    }
  }

  const updated = await prisma.post.update({
    where: { id: post.id },
    data: {
      ...(text !== undefined && { text }),
      scheduledAt,
      status: scheduledAt ? 'SCHEDULED' : 'DRAFT',
      // Bump the revision so any job already queued for the old time is obsolete.
      ...(scheduledAt && post.status === 'SCHEDULED' && { scheduleRevision: { increment: 1 } }),
    },
  })

  if (body.overrides) {
    for (const target of post.targets) {
      const override = body.overrides[target.socialAccountId]
      if (override === undefined) continue
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { content: override.trim() ? override : null },
      })
    }
  }

  // Rescheduling must never leave the old job alive.
  if (post.scheduledJob) {
    const { cancelScheduledPost, schedulePost } = await import('@/lib/scheduler')
    if (post.scheduledJob.bullJobId) {
      await cancelScheduledPost(post.scheduledJob.bullJobId).catch(() => {})
    }
    if (scheduledAt) {
      const fresh = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { scheduleRevision: true } })
      const bullJobId = await schedulePost(post.id, scheduledAt, fresh.scheduleRevision)
      await prisma.scheduledJob.update({ where: { postId: post.id }, data: { bullJobId, runAt: scheduledAt } })
    } else {
      await prisma.scheduledJob.delete({ where: { postId: post.id } })
    }
  } else if (scheduledAt) {
    const { schedulePost } = await import('@/lib/scheduler')
    const fresh = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { scheduleRevision: true } })
    const bullJobId = await schedulePost(post.id, scheduledAt, fresh.scheduleRevision)
    await prisma.scheduledJob.create({
      data: { postId: post.id, userId: session.user.id, bullJobId, runAt: scheduledAt },
    })
  }

  return NextResponse.json({ post: updated, status: updated.status })
}
