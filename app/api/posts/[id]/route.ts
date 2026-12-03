import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { updatePostBeforeDispatch } from '@/lib/schedule-fence'
import { safeError } from '@/lib/safe-error'
import { z } from 'zod'
import { effectiveDestinationText, validateDestinationContent } from '@/lib/platforms'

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
    where: { id, userId: session.user.id },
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
    where: { id, userId: session.user.id },
    include: { scheduledJob: true },
  })

  if (!post) {
    return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  }

  if (post.status === 'DRAFT') {
    const deleted = await prisma.post.deleteMany({
      where: { id, userId: session.user.id, status: 'DRAFT', updatedAt: post.updatedAt },
    })
    if (!deleted.count) return NextResponse.json({ error: 'The draft changed. Reload before deleting.' }, { status: 409 })
    return NextResponse.json({ deleted: true, status: 'draft-removed' })
  }

  if (post.status !== 'SCHEDULED') {
    return NextResponse.json({ error: 'Only drafts and scheduled posts can be removed' }, { status: 409 })
  }

  const cancelled = await prisma.$transaction(async (tx) => {
    const changed = await updatePostBeforeDispatch(tx, post, {
      status: 'CANCELLED',
      scheduleRevision: { increment: 1 },
    })
    if (changed) await tx.scheduledJob.deleteMany({ where: { postId: id } })
    return changed
  })
  if (!cancelled) {
    return NextResponse.json(
      { error: 'The schedule changed or publication already started. Cancellation did not prevent publication.' },
      { status: 409 },
    )
  }

  if (post.scheduledJob?.bullJobId) {
    const { cancelScheduledPost } = await import('@/lib/scheduler')
    await cancelScheduledPost(post.scheduledJob.bullJobId).catch((err) => {
      console.warn('Could not remove obsolete Bull job:', safeError(err))
    })
  }
  return NextResponse.json({ success: true, status: 'CANCELLED' })
}

const EditPostSchema = z.object({
  text: z.string().max(63206).optional(),
  overrides: z.record(z.string(), z.string().max(63206)).optional(),
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  expectedUpdatedAt: z.string().datetime().optional(),
})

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

  const parsed = EditPostSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid post edit' }, { status: 400 })
  const body = parsed.data

  const post = await prisma.post.findFirst({
    where: { id, userId: session.user.id },
    include: {
      targets: { include: { socialAccount: { select: { platform: true, accountType: true, isActive: true, userId: true } } } },
      scheduledJob: true,
    },
  })
  if (!post) return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  if (post.status !== 'DRAFT' && post.status !== 'SCHEDULED') {
    return NextResponse.json({ error: 'Only drafts and scheduled posts can be edited' }, { status: 409 })
  }

  if ((post.status === 'SCHEDULED' || body.scheduledAt != null) && !body.expectedUpdatedAt) {
    return NextResponse.json({ error: 'The current post version is required to edit its schedule.' }, { status: 400 })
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

  if (scheduledAt) {
    if (post.targets.length === 0) {
      return NextResponse.json({ error: 'Select at least one destination before scheduling' }, { status: 400 })
    }
    for (const target of post.targets) {
      const account = target.socialAccount
      if (!account.isActive || account.userId !== session.user.id) {
        return NextResponse.json({ error: 'Reconnect or remove the unavailable destination' }, { status: 400 })
      }
      const override = body.overrides?.[target.socialAccountId] ?? target.content
      const error = validateDestinationContent({
        platform: account.platform,
        accountType: account.accountType,
        text: effectiveDestinationText(text ?? post.text, override),
        mediaUrls: post.mediaUrls,
        mediaTypes: post.mediaTypes,
      })
      if (error) return NextResponse.json({ error, accountId: target.socialAccountId }, { status: 400 })
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await updatePostBeforeDispatch(tx, post, {
      ...(text !== undefined && { text }),
      scheduledAt,
      status: scheduledAt ? 'SCHEDULED' : 'DRAFT',
      ...((scheduledAt || post.status === 'SCHEDULED') && { scheduleRevision: { increment: 1 } }),
    })
    if (!changed) return null

    if (body.overrides) {
      for (const target of post.targets) {
        const override = body.overrides[target.socialAccountId]
        if (override === undefined) continue
        await tx.postTarget.update({
          where: { id: target.id },
          data: { content: override.trim() ? override : null },
        })
      }
    }

    await tx.scheduledJob.deleteMany({ where: { postId: id } })
    return tx.post.findUniqueOrThrow({ where: { id } })
  })

  if (!updated) {
    return NextResponse.json({ error: 'The post changed or publication already started. Reload before editing.', conflict: true }, { status: 409 })
  }

  if (updated.scheduledAt || post.scheduledJob?.bullJobId) {
    const { cancelScheduledPost, queueScheduledPost } = await import('@/lib/scheduler')
    if (updated.scheduledAt) {
      await queueScheduledPost({ ...updated, scheduledAt: updated.scheduledAt }).catch((err) => {
        console.warn('Scheduled post saved. Queue recovery will retry the enqueue:', safeError(err))
      })
    }
    if (post.scheduledJob?.bullJobId) {
      await cancelScheduledPost(post.scheduledJob.bullJobId).catch((err) => {
        console.warn('Could not remove obsolete Bull job:', safeError(err))
      })
    }
  }

  return NextResponse.json({ post: updated, status: updated.status })
}
