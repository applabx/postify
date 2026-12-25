import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { publishPost } from '@/lib/publisher'
import { z } from 'zod'
import { rateLimitAsync, rateLimitKey, RATE_LIMITS } from '@/lib/rate-limit'
import { getManagedImageSize, validateManagedMedia } from '@/lib/managed-media'
import { formatValidationError } from '@/lib/validation-error'
import { safeError } from '@/lib/safe-error'
import { detectMediaType, effectiveDestinationText } from '@/lib/platforms'
import { validateServerDestinationContent } from '@/lib/platform-validation'
import { ArticleMapSchema } from '@/lib/article-schema'
import { normalizeArticle, type ArticleFields } from '@/lib/wordpress-article'
import { YouTubeMapSchema } from '@/lib/youtube-schema'
import { normalizeYouTubeMeta, type YouTubeMeta } from '@/lib/youtube-meta'
import { InstagramMapSchema } from '@/lib/instagram-schema'
import { FacebookMapSchema } from '@/lib/facebook-schema'
import { TikTokMapSchema, type TikTokSettingsStored } from '@/lib/tiktok-schema'
import { LinkedInMapSchema } from '@/lib/linkedin-schema'
import { ThreadsMapSchema, type ThreadsSettingsInput } from '@/lib/threads-schema'
import { BlueskyMapSchema, type BlueskySettingsInput } from '@/lib/bluesky-schema'
import { loadBrandPortfolio, resolveBrandAccountScope, validatePostBrandScope } from '@/lib/brand-portfolio'

const POST_STATUSES = ['DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIAL', 'FAILED', 'CANCELLED'] as const

const CreatePostSchema = z.object({
  text: z.string().max(63206),
  mediaUrls: z.array(z.string().url()).max(10).default([]),
  targetAccountIds: z.array(z.string().min(1).max(128)).max(50),
  scheduledAt: z.string().datetime().optional(), // ISO string if scheduling
  // Per-destination overrides: accountId -> text
  overrides: z.record(z.string(), z.string().max(63206)).optional(),
  // WordPress article fields per destination account.
  articles: ArticleMapSchema,
  // YouTube video metadata per destination channel.
  youtube: YouTubeMapSchema,
  // Instagram Reels settings per destination account.
  instagram: InstagramMapSchema,
  // Facebook publication format per Page destination.
  facebook: FacebookMapSchema,
  // TikTok Content Posting settings per destination account.
  tiktok: TikTokMapSchema,
  // LinkedIn native video metadata per destination account.
  linkedin: LinkedInMapSchema,
  // Threads publication settings per destination account.
  threads: ThreadsMapSchema,
  // Bluesky native-video metadata per destination account.
  bluesky: BlueskyMapSchema,
  // Drafts are stored but never published or scheduled.
  isDraft: z.boolean().optional(),
  // Durable owner-scoped idempotency key: repeated submits of the same click
  // resolve to the same post instead of creating duplicates.
  submissionKey: z.string().trim().min(8).max(128).optional(),
  // Explicitly selected brand workspace. Required for any brand-mapped destination.
  brand: z.string().trim().min(1).max(64).optional(),
})

const ListPostsQuery = z.object({
  status: z.enum(POST_STATUSES).optional(),
  // Calendar range: ISO instants. Selected posts overlap [from, to] by
  // scheduledAt (or publishedAt once they are live).
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  platform: z.string().max(32).optional(),
  accountId: z.string().max(64).optional(),
  brand: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  page: z.coerce.number().int().min(1).default(1),
})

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

  const { text, mediaUrls, targetAccountIds, scheduledAt, overrides, articles, youtube, instagram, facebook, tiktok, linkedin, threads, bluesky, isDraft, submissionKey, brand: requestedBrand } = parsed.data

  if ((!isDraft && targetAccountIds.length === 0) || new Set(targetAccountIds).size !== targetAccountIds.length) {
    return NextResponse.json({ error: 'Select valid, distinct destinations.' }, { status: 400 })
  }
  if (isDraft && scheduledAt) return NextResponse.json({ error: 'A draft cannot be scheduled during creation.' }, { status: 400 })

  // WordPress articles are validated on their own fields, normalized for
  // storage and hashed into the submission so retries stay idempotent.
  const articleByAccount = new Map<string, ArticleFields>()
  for (const accountId of targetAccountIds) {
    const input = articles?.[accountId]
    if (!input) continue
    const normalized = normalizeArticle(input)
    if (!normalized.ok) {
      return NextResponse.json({ error: normalized.error, accountId }, { status: 400 })
    }
    articleByAccount.set(accountId, normalized.article)
  }

  const youtubeByAccount = new Map<string, YouTubeMeta>()
  for (const accountId of targetAccountIds) {
    const input = youtube?.[accountId]
    if (!input) continue
    const normalized = normalizeYouTubeMeta({ ...input, description: input.description ?? text })
    if (!normalized.ok) {
      return NextResponse.json({ error: normalized.error, accountId }, { status: 400 })
    }
    youtubeByAccount.set(accountId, normalized.meta)
  }

  const instagramByAccount = new Map<string, { shareToFeed?: boolean; coverUrl?: string }>()
  for (const accountId of targetAccountIds) {
    const input = instagram?.[accountId]
    if (!input) continue
    const coverUrl = String(input.coverUrl ?? '').trim()
    if (coverUrl) {
      const imageError = validateManagedMedia([coverUrl], ['image'], { ownerId: session.user.id })
      if (imageError) return NextResponse.json({ error: imageError, accountId }, { status: 400 })
    }
    instagramByAccount.set(accountId, {
      shareToFeed: input.shareToFeed !== false,
      coverUrl: coverUrl || undefined,
    })
  }

  const facebookByAccount = new Map<string, { format: 'video' | 'reel' }>()
  for (const accountId of targetAccountIds) {
    const input = facebook?.[accountId]
    if (!input) continue
    facebookByAccount.set(accountId, { format: input.format === 'reel' ? 'reel' : 'video' })
  }

  const tiktokByAccount = new Map<string, TikTokSettingsStored>()
  for (const accountId of targetAccountIds) {
    const input = tiktok?.[accountId]
    if (!input) continue
    tiktokByAccount.set(accountId, {
      delivery: input.delivery === 'direct' ? 'direct' : 'inbox',
      privacy: input.privacy,
      disableComment: input.disableComment,
      disableDuet: input.disableDuet,
      disableStitch: input.disableStitch,
      coverTimestampMs: input.coverTimestampMs,
      brandContent: input.brandContent,
      brandOrganic: input.brandOrganic,
      aigc: input.aigc,
      consent: input.consent,
      creatorMaxDurationSeconds: input.creatorMaxDurationSeconds,
    })
  }

  const linkedinByAccount = new Map<string, { videoTitle?: string }>()
  for (const accountId of targetAccountIds) {
    const input = linkedin?.[accountId]
    if (!input) continue
    const videoTitle = String(input.videoTitle ?? '').trim()
    if (videoTitle.length > 200) return NextResponse.json({ error: 'LinkedIn video titles are limited to 200 characters.', accountId }, { status: 400 })
    linkedinByAccount.set(accountId, { videoTitle: videoTitle || undefined })
  }

  const threadsByAccount = new Map<string, ThreadsSettingsInput>()
  for (const accountId of targetAccountIds) {
    const input = threads?.[accountId]
    if (!input) continue
    const topicTag = String(input.topicTag ?? '').trim()
    if (topicTag && (topicTag.length > 50 || /[.&]/.test(topicTag))) {
      return NextResponse.json({ error: 'Threads topic tags are 1–50 characters and cannot contain dots or ampersands.', accountId }, { status: 400 })
    }
    threadsByAccount.set(accountId, {
      replyControl: input.replyControl,
      topicTag: topicTag || undefined,
    })
  }

  const blueskyByAccount = new Map<string, BlueskySettingsInput>()
  for (const accountId of targetAccountIds) {
    const input = bluesky?.[accountId]
    if (!input) continue
    const videoAlt = String(input.videoAlt ?? '').trim()
    if (videoAlt.length > 2000) {
      return NextResponse.json({ error: 'Bluesky video alt text is limited to 2,000 characters.', accountId }, { status: 400 })
    }
    blueskyByAccount.set(accountId, {
      videoAlt: videoAlt || undefined,
      width: input.width,
      height: input.height,
    })
  }

  // Brand isolation: a brand-scoped publish must only target accounts resolved
  // to that exact brand. Brand-mapped accounts require an explicit brand;
  // All Brands cannot publish through the API. Runs before the idempotency
  // lookup so the submission hash includes the resolved brandKey.
  let brandScopeKey: string | null = null
  {
    const portfolio = await loadBrandPortfolio({ id: session.user.id, email: session.user.email })
    const scope = validatePostBrandScope({ portfolio, requestedBrand, targetAccountIds })
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error, code: scope.code, ...(scope.accountId && { accountId: scope.accountId }) }, { status: scope.status })
    }
    brandScopeKey = scope.brandKey
  }

  const submission = {
    userId: session.user.id,
    submissionKey,
    text,
    mediaUrls,
    mediaTypes: mediaUrls.map(detectMediaType),
    status: isDraft ? 'DRAFT' as const : scheduledAt ? 'SCHEDULED' as const : 'PUBLISHING' as const,
    scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
    brandKey: brandScopeKey,
    targets: targetAccountIds.map((accountId) => {
      const article = articleByAccount.get(accountId) ?? null
      const video = youtubeByAccount.get(accountId) ?? null
      return {
        socialAccountId: accountId,
        ...(article ? { article, content: article.content } : {
          content: overrides?.[accountId]?.trim() ? overrides[accountId] : null,
        }),
        ...(video ? { youtube: video } : {}),
        ...(instagramByAccount.has(accountId) ? { instagram: instagramByAccount.get(accountId) } : {}),
        ...(facebookByAccount.has(accountId) ? { facebook: facebookByAccount.get(accountId) } : {}),
        ...(tiktokByAccount.has(accountId) ? { tiktok: tiktokByAccount.get(accountId) } : {}),
        ...(linkedinByAccount.has(accountId) ? { linkedin: linkedinByAccount.get(accountId) } : {}),
        ...(threadsByAccount.has(accountId) ? { threads: threadsByAccount.get(accountId) } : {}),
        ...(blueskyByAccount.has(accountId) ? { bluesky: blueskyByAccount.get(accountId) } : {}),
      }
    }),
  }
  const { createPostIdempotent, findPostSubmission, SubmissionConflictError, SubmissionKeyRequiredError } =
    await import('@/lib/post-idempotency')
  const duplicate = (postId: string) => NextResponse.json({ postId, status: 'duplicate-ignored', duplicate: true })
  const conflict = () => NextResponse.json(
    { error: 'This submission key was already used with different content. Refresh and try again.' },
    { status: 409 },
  )

  try {
    const existing = await findPostSubmission(submission)
    if (existing) return duplicate(existing.id)
  } catch (error) {
    if (error instanceof SubmissionKeyRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof SubmissionConflictError) return conflict()
    throw error
  }

  const mediaTypes = mediaUrls.map(detectMediaType)
  const mediaError = validateManagedMedia(mediaUrls, mediaTypes, { ownerId: session.user.id })
  if (mediaError) return NextResponse.json({ error: mediaError }, { status: 400 })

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

  if (!isDraft) {
    for (const account of accounts) {
      const article = articleByAccount.get(account.id)
      const video = youtubeByAccount.get(account.id)
      const instagramSettings = instagramByAccount.get(account.id)
      const facebookSettings = facebookByAccount.get(account.id)
      const tiktokSettings = tiktokByAccount.get(account.id)
      const linkedinSettings = linkedinByAccount.get(account.id)
      const threadsSettings = threadsByAccount.get(account.id)
      const blueskySettings = blueskyByAccount.get(account.id)
      if (account.platform === 'YOUTUBE') {
        if (!video) return NextResponse.json({ error: 'Add a title and metadata for this YouTube channel.', accountId: account.id }, { status: 400 })
        if (video.thumbnailUrl) {
          const imageError = validateManagedMedia([video.thumbnailUrl], ['image'], { ownerId: session.user.id })
          if (imageError) return NextResponse.json({ error: imageError, accountId: account.id }, { status: 400 })
        }
      }
      if (account.platform === 'WORDPRESS') {
        if (!article) {
          return NextResponse.json({ error: 'Add an article title and content for this WordPress site.', accountId: account.id }, { status: 400 })
        }
        if (article.featuredImageUrl) {
          const imageError = validateManagedMedia([article.featuredImageUrl], ['image'], { ownerId: session.user.id })
          if (imageError) return NextResponse.json({ error: imageError, accountId: account.id }, { status: 400 })
        }
      }
      const error = validateServerDestinationContent({
        platform: account.platform,
        accountType: account.accountType,
        text: effectiveDestinationText(text, overrides?.[account.id]),
        mediaUrls,
        mediaTypes,
        mediaSizesBytes: mediaUrls.map(getManagedImageSize),
        ...(article && { article }),
        ...(video && { youtube: video }),
        ...(instagramSettings && { instagram: instagramSettings }),
        ...(facebookSettings && { facebook: facebookSettings }),
        ...(tiktokSettings && { tiktok: tiktokSettings }),
        ...(linkedinSettings && { linkedin: linkedinSettings }),
        ...(threadsSettings && { threads: threadsSettings }),
        ...(blueskySettings && { bluesky: blueskySettings }),
      })
      if (error) return NextResponse.json({ error, accountId: account.id }, { status: 400 })
    }
  }

  // Create the post + all target rows, idempotently per submission key.
  let createdResult
  try {
    createdResult = await createPostIdempotent(submission)
  } catch (error) {
    if (error instanceof SubmissionConflictError) return conflict()
    throw error
  }
  const { post, created } = createdResult
  if (!created) return duplicate(post.id)

  // ─── Draft ────────────────────────────────────────────────────────────────
  if (isDraft) {
    return NextResponse.json({ postId: post.id, status: 'draft', updatedAt: post.updatedAt })
  }

  // ─── Scheduled post ───────────────────────────────────────────────────────
  if (scheduledAt) {
    const { queueScheduledPost } = await import('@/lib/scheduler')
    const bullJobId = await queueScheduledPost({ ...post, scheduledAt: new Date(scheduledAt) }).catch((error) => {
      console.warn('Scheduled post saved. Queue recovery will retry the enqueue:', safeError(error))
      return null
    })
    return NextResponse.json({ postId: post.id, status: 'scheduled', bullJobId })
  }

  // ─── Immediate publish ────────────────────────────────────────────────────
  const result = await publishPost(post.id)

  return NextResponse.json({
    postId: post.id,
    status: result.status.toLowerCase(),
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
    brand: searchParams.get('brand') ?? undefined,
    limit: searchParams.get('limit') ?? undefined,
    page: searchParams.get('page') ?? undefined,
  })
  if (!query.success) {
    return NextResponse.json({ error: query.error.flatten() }, { status: 400 })
  }
  const { status, from, to, platform, accountId, brand: brandRef, limit, page } = query.data

  const windowFilter = from || to
    ? {
        OR: [
          { scheduledAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
          { publishedAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
        ],
      }
    : {}

  let brandScope: { brandKey: string; accountIds: string[] } | null = null
  if (brandRef) {
    const scope = await resolveBrandAccountScope({ id: session.user.id, email: session.user.email }, brandRef)
    if (!scope) return NextResponse.json({ error: 'Brand not found.' }, { status: 404 })
    brandScope = { brandKey: scope.brandKey, accountIds: scope.accountIds }
  }

  const targetFilter = platform || accountId
    ? {
        targets: {
          some: {
            ...(platform && { socialAccount: { platform: platform as never } }),
            ...(accountId && { socialAccountId: accountId }),
          },
        },
      }
    : null
  const brandFilter = brandScope
    ? {
        OR: [
          // Posts pinned to the brand workspace (keeps zero-destination drafts
          // brand-scoped and prevents reassignment from moving posts).
          { brandKey: brandScope.brandKey },
          // Legacy rows created before brand pinning fall back to target membership.
          { brandKey: null, targets: { some: { socialAccountId: { in: brandScope.accountIds } } } },
        ],
      }
    : null
  const andClauses = [
    ...(status ? [{ status }] : []),
    ...(Object.keys(windowFilter).length > 0 ? [windowFilter] : []),
    ...(targetFilter ? [targetFilter] : []),
    ...(brandFilter ? [brandFilter] : []),
  ]
  const where = (andClauses.length > 0
    ? { userId: session.user.id, AND: andClauses }
    : { userId: session.user.id }) as import('@prisma/client').Prisma.PostWhereInput

  const posts = await prisma.post.findMany({
    where,
    include: {
      targets: {
        include: {
          socialAccount: {
            select: { id: true, platform: true, name: true, handle: true, avatarUrl: true, isActive: true, updatedAt: true },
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
