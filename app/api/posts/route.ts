import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { publishPost } from '@/lib/publisher'
import { z } from 'zod'
import { rateLimitAsync, rateLimitKey, RATE_LIMITS } from '@/lib/rate-limit'
import { validateMediaUrls, validateMediaUrlsDns, isTrustedManagedMedia } from '@/lib/media-url'
import { formatValidationError } from '@/lib/validation-error'

const POST_STATUSES = ['DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIAL', 'FAILED'] as const

const CreatePostSchema = z.object({
  text: z.string().min(1).max(63206),
  mediaUrls: z.array(z.string().url()).max(10).default([]),
  targetAccountIds: z.array(z.string()).min(1),
  scheduledAt: z.string().datetime().optional(), // ISO string if scheduling
  // Per-destination overrides: accountId -> text
  overrides: z.record(z.string(), z.string().max(63206)).optional(),
  // Drafts are stored but never published or scheduled.
  isDraft: z.boolean().optional(),
  // Durable owner-scoped idempotency key: repeated submits of the same click
  // resolve to the same post instead of creating duplicates.
  submissionKey: z.string().min(8).max(128).optional(),
})

const ListPostsQuery = z.object({
  status: z.enum(POST_STATUSES).optional(),
  // Calendar range: ISO instants. Selected posts overlap [from, to] by
  // scheduledAt (or publishedAt once they are live).
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  platform: z.string().max(32).optional(),
  accountId: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  page: z.coerce.number().int().min(1).default(1),
})

function detectMediaType(url: string): 'image' | 'video' {
  const ext = url.split('.').pop()?.toLowerCase() || ''
  return /^(mp4|mov|avi|webm|mkv|quicktime)$/.test(ext) ? 'video' : 'image'
}

// ─── POST /api/posts ──────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Rate limit: 10 publishes per minute (Redis-backed, cluster-safe)
  const rl = await rateLimitAsync(rateLimitKey(session.user.id, 'publish'), RATE_LIMITS.publish)
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait before publishing again.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } }
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const parsed = CreatePostSchema.safeParse(body)
  if (!parsed.success) {
    const details = parsed.error.flatten()
    return NextResponse.json({ error: formatValidationError(details), details }, { status: 400 })
  }

  const { text, mediaUrls, targetAccountIds, scheduledAt, overrides, isDraft, submissionKey } = parsed.data

  // SSRF guard: media URLs are fetched server-side at publish time
  // (Bluesky), so only public HTTPS URLs may be accepted. Layer 1: syntax.
  const mediaErr = validateMediaUrls(mediaUrls)
  if (mediaErr) {
    return NextResponse.json({ error: `Invalid media URL: ${mediaErr[0]} (${mediaErr[1]})` }, { status: 400 })
  }
  // Launch policy: only media uploaded through Postify is accepted. Remote
  // ingestion stays disabled until connection-time pinning is implemented.
  const untrusted = mediaUrls.find((u) => !isTrustedManagedMedia(u))
  if (untrusted) {
    return NextResponse.json(
      {
        error:
          'Only media uploaded through Postify can be published. Re-upload the attachment (external media URLs are disabled for security).',
      },
      { status: 400 }
    )
  }

  // Layer 2: DNS resolution must not land on private/reserved ranges.
  if (mediaUrls.length > 0) {
    const mediaDnsErr = await validateMediaUrlsDns(mediaUrls)
    if (mediaDnsErr) {
      return NextResponse.json({ error: `Invalid media URL: ${mediaDnsErr[0]} (${mediaDnsErr[1]})` }, { status: 400 })
    }
  }

  // Validate schedule is in the future
  if (scheduledAt && new Date(scheduledAt) <= new Date()) {
    return NextResponse.json(
      { error: 'Schedule time must be in the future' },
      { status: 400 }
    )
  }

  // Verify all target accounts belong to this user
  const accounts = await prisma.socialAccount.findMany({
    where: {
      id: { in: targetAccountIds },
      userId: session.user.id,
      isActive: true,
    },
  })

  if (accounts.length !== targetAccountIds.length) {
    return NextResponse.json(
      { error: 'One or more accounts not found or not owned by you' },
      { status: 403 }
    )
  }

  // Create the post + all target rows, idempotently per submission key.
  const { createPostIdempotent, SubmissionConflictError } = await import('@/lib/post-idempotency')
  let createdResult
  try {
    createdResult = await createPostIdempotent({
    userId: session.user.id,
    submissionKey: submissionKey ?? null,
    text,
    mediaUrls,
    mediaTypes: mediaUrls.map(detectMediaType),
    status: isDraft ? 'DRAFT' : scheduledAt ? 'SCHEDULED' : 'PUBLISHING',
    scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
    targets: targetAccountIds.map((accountId) => ({
      socialAccountId: accountId,
      content: overrides?.[accountId]?.trim() ? overrides[accountId] : null,
    })),
    })
  } catch (err) {
    if (err instanceof SubmissionConflictError) {
      return NextResponse.json(
        { error: 'This submission key was already used with different content. Refresh and try again.' },
        { status: 409 }
      )
    }
    throw err
  }
  const { post, created } = createdResult

  if (!created) {
    // Duplicate submit (double click / retry) — return the original submission.
    return NextResponse.json({ postId: post.id, status: 'duplicate-ignored', duplicate: true })
  }

  // ─── Draft ────────────────────────────────────────────────────────────────
  if (isDraft) {
    return NextResponse.json({ postId: post.id, status: 'draft' })
  }

  // ─── Scheduled post ───────────────────────────────────────────────────────
  if (scheduledAt) {
    const { schedulePost } = await import('@/lib/scheduler')
    const current = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { scheduleRevision: true } })
    const bullJobId = await schedulePost(post.id, new Date(scheduledAt), current.scheduleRevision)
    await prisma.scheduledJob.create({
      data: {
        postId: post.id,
        userId: session.user.id,
        bullJobId,
        runAt: new Date(scheduledAt),
      },
    })
    return NextResponse.json({ postId: post.id, status: 'scheduled', bullJobId })
  }

  // ─── Immediate publish ────────────────────────────────────────────────────
  const result = await publishPost(post.id)

  return NextResponse.json({
    postId: post.id,
    status: result.failCount === 0 ? 'published' : result.successCount === 0 ? 'failed' : 'partial',
    successCount: result.successCount,
    failCount: result.failCount,
    totalTargets: result.totalTargets,
  })
}

// ─── GET /api/posts ───────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(req.url)
  const query = ListPostsQuery.safeParse({
    status: searchParams.get('status') ?? undefined,
    from: searchParams.get('from') ?? undefined,
    to: searchParams.get('to') ?? undefined,
    platform: searchParams.get('platform') ?? undefined,
    accountId: searchParams.get('accountId') ?? undefined,
    limit: searchParams.get('limit') ?? undefined,
    page: searchParams.get('page') ?? undefined,
  })
  if (!query.success) {
    return NextResponse.json({ error: query.error.flatten() }, { status: 400 })
  }
  const { status, from, to, platform, accountId, limit, page } = query.data

  const windowFilter = from || to
    ? {
        OR: [
          { scheduledAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
          { publishedAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
        ],
      }
    : {}

  const targetFilter = platform || accountId
    ? {
        targets: {
          some: {
            ...(platform && { socialAccount: { platform: platform as never } }),
            ...(accountId && { socialAccountId: accountId }),
          },
        },
      }
    : {}

  const where = {
    userId: session.user.id,
    ...(status && { status }),
    ...windowFilter,
    ...targetFilter,
  }

  const posts = await prisma.post.findMany({
    where,
    include: {
      targets: {
        include: {
          socialAccount: {
            select: { id: true, platform: true, name: true, avatarUrl: true },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: (page - 1) * limit,
  })

  const total = await prisma.post.count({ where })

  return NextResponse.json({ posts, total, page, pageSize: limit })
}
