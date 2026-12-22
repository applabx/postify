import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { z } from 'zod'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { isOpenClawManagedSubmission } from '@/lib/openclaw-managed'
import { reopenFailedTargets } from '@/lib/publish-retry'
import { publishPost } from '@/lib/publisher'

const RetrySchema = z.object({ expectedUpdatedAt: z.string().datetime() })

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = RetrySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) {
    return NextResponse.json({ error: 'Refresh the post before retrying.' }, { status: 400 })
  }

  const { id } = await params
  const owned = await prisma.post.findFirst({
    where: { id, userId: session.user.id },
    select: { submissionKey: true },
  })
  if (!owned) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (isOpenClawManagedSubmission(owned.submissionKey)) {
    return NextResponse.json(
      { error: 'This publication is managed by OpenClaw. Approve or reconcile it through OpenClaw; Postify will not re-dispatch it.' },
      { status: 409 },
    )
  }
  const reopened = await reopenFailedTargets(id, session.user.id, new Date(body.data.expectedUpdatedAt))
  if (reopened.state === 'missing') return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (reopened.state === 'stale') {
    return NextResponse.json({ error: 'This post has changed. Refresh its results before retrying.' }, { status: 409 })
  }
  if (reopened.state === 'blocked') {
    const error = reopened.uncertain > 0
      ? 'Verify uncertain destinations on their platforms before retrying.'
      : reopened.inactive > 0
        ? 'Reconnect the affected accounts before retrying.'
        : 'No failed targets to retry.'
    return NextResponse.json({ error, uncertain: reopened.uncertain, inactive: reopened.inactive }, { status: 409 })
  }

  const result = await publishPost(id)
  return NextResponse.json({
    retried: reopened.count,
    skippedInactive: reopened.inactive,
    skippedUncertain: reopened.uncertain,
    ...result,
  })
}
