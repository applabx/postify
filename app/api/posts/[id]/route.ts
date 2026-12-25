import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { updatePostBeforeDispatch } from '@/lib/schedule-fence'
import { safeError } from '@/lib/safe-error'
import { getManagedImageSize, validateManagedMedia } from '@/lib/managed-media'
import { ArticleMapSchema } from '@/lib/article-schema'
import { articleStorageColumns, normalizeArticle, type ArticleFields } from '@/lib/wordpress-article'
import { YouTubeMapSchema } from '@/lib/youtube-schema'
import { normalizeYouTubeMeta, type YouTubeMeta } from '@/lib/youtube-meta'
import { InstagramMapSchema } from '@/lib/instagram-schema'
import { FacebookMapSchema } from '@/lib/facebook-schema'
import { TikTokMapSchema, type TikTokSettingsStored } from '@/lib/tiktok-schema'
import { LinkedInMapSchema } from '@/lib/linkedin-schema'
import { ThreadsMapSchema, type ThreadsSettingsInput } from '@/lib/threads-schema'
import { BlueskyMapSchema, type BlueskySettingsInput } from '@/lib/bluesky-schema'
import { z } from 'zod'
import { detectMediaType, effectiveDestinationText } from '@/lib/platforms'
import { validateServerDestinationContent } from '@/lib/platform-validation'
import { loadBrandPortfolio, resolveBrandAccountScope, validatePostBrandScope } from '@/lib/brand-portfolio'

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
  const requestedBrand = req.nextUrl.searchParams.get('brand')
  if (requestedBrand) {
    const scope = await resolveBrandAccountScope({ id: session.user.id, email: session.user.email }, requestedBrand)
    const allowed = new Set(scope?.accountIds ?? [])
    const inScope = post.brandKey
      ? scope?.brandKey === post.brandKey
      : post.targets.some(target => allowed.has(target.socialAccount.id))
    if (!inScope) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 })
    }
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
    include: { scheduledJob: true, targets: { select: { socialAccountId: true } } },
  })

  if (!post) {
    return NextResponse.json({ error: 'Post not found' }, { status: 404 })
  }

  const requestedBrand = req.nextUrl.searchParams.get('brand')
  if (requestedBrand) {
    const scope = await resolveBrandAccountScope({ id: session.user.id, email: session.user.email }, requestedBrand)
    const allowed = new Set(scope?.accountIds ?? [])
    const inScope = post.brandKey
      ? scope?.brandKey === post.brandKey
      : post.targets.some(target => allowed.has(target.socialAccountId))
    if (!inScope) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 })
    }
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
  mediaUrls: z.array(z.string().url()).max(10).optional(),
  targetAccountIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  overrides: z.record(z.string(), z.string().max(63206)).optional(),
  articles: ArticleMapSchema,
  youtube: YouTubeMapSchema,
  instagram: InstagramMapSchema,
  facebook: FacebookMapSchema,
  tiktok: TikTokMapSchema,
  linkedin: LinkedInMapSchema,
  threads: ThreadsMapSchema,
  bluesky: BlueskyMapSchema,
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  expectedUpdatedAt: z.string().datetime().optional(),
  brand: z.string().trim().min(1).max(64).optional(),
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

  const mediaUrls = body.mediaUrls ?? post.mediaUrls
  const mediaTypes = body.mediaUrls ? mediaUrls.map(detectMediaType) : post.mediaTypes
  if (body.mediaUrls || scheduledAt) {
    const mediaError = validateManagedMedia(mediaUrls, mediaTypes, { ownerId: session.user.id })
    if (mediaError) return NextResponse.json({ error: mediaError }, { status: 400 })
  }

  const originalTargets = new Map(post.targets.map(target => [target.socialAccountId, target]))
  const targetIds = body.targetAccountIds ?? Array.from(originalTargets.keys())
  const targetIdSet = new Set(targetIds)
  if (targetIdSet.size !== targetIds.length) {
    return NextResponse.json({ error: 'Select distinct destinations.' }, { status: 400 })
  }

  // Brand isolation on edits: existing targets and replacement targets must
  // stay within one brand; a post can never move brands silently.
  let editBrandKey: string | null = post.brandKey ?? null
  {
    const portfolio = await loadBrandPortfolio({ id: session.user.id, email: session.user.email })
    const scope = validatePostBrandScope({
      portfolio,
      requestedBrand: body.brand,
      targetAccountIds: targetIds,
      existingTargetAccountIds: Array.from(originalTargets.keys()),
      existingBrandKey: post.brandKey ?? null,
    })
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error, code: scope.code, ...(scope.accountId && { accountId: scope.accountId }) }, { status: scope.status })
    }
    editBrandKey = scope.brandKey
  }

  // Normalize WordPress article payloads for the destinations being edited.
  const articleByAccount = new Map<string, ArticleFields>()
  for (const [accountId, input] of Object.entries(body.articles ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const normalized = normalizeArticle(input)
    if (!normalized.ok) return NextResponse.json({ error: normalized.error, accountId }, { status: 400 })
    articleByAccount.set(accountId, normalized.article)
  }
  const instagramByAccount = new Map<string, { shareToFeed?: boolean; coverUrl?: string }>()
  for (const [accountId, input] of Object.entries(body.instagram ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const coverUrl = String(input.coverUrl ?? '').trim()
    if (coverUrl) {
      const imageError = validateManagedMedia([coverUrl], ['image'], { ownerId: session.user.id })
      if (imageError) return NextResponse.json({ error: imageError, accountId }, { status: 400 })
    }
    instagramByAccount.set(accountId, { shareToFeed: input.shareToFeed !== false, coverUrl: coverUrl || undefined })
  }
  const facebookByAccount = new Map<string, { format: 'video' | 'reel' }>()
  for (const [accountId, input] of Object.entries(body.facebook ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    facebookByAccount.set(accountId, { format: input.format === 'reel' ? 'reel' : 'video' })
  }
  const tiktokByAccount = new Map<string, TikTokSettingsStored>()
  for (const [accountId, input] of Object.entries(body.tiktok ?? {})) {
    if (!targetIdSet.has(accountId)) continue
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
  for (const [accountId, input] of Object.entries(body.linkedin ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const videoTitle = String(input.videoTitle ?? '').trim()
    if (videoTitle.length > 200) return NextResponse.json({ error: 'LinkedIn video titles are limited to 200 characters.', accountId }, { status: 400 })
    linkedinByAccount.set(accountId, { videoTitle: videoTitle || undefined })
  }
  const threadsByAccount = new Map<string, ThreadsSettingsInput>()
  for (const [accountId, input] of Object.entries(body.threads ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const topicTag = String(input.topicTag ?? '').trim()
    if (topicTag && (topicTag.length > 50 || /[.&]/.test(topicTag))) {
      return NextResponse.json({ error: 'Threads topic tags are 1–50 characters and cannot contain dots or ampersands.', accountId }, { status: 400 })
    }
    threadsByAccount.set(accountId, { replyControl: input.replyControl, topicTag: topicTag || undefined })
  }
  const blueskyByAccount = new Map<string, BlueskySettingsInput>()
  for (const [accountId, input] of Object.entries(body.bluesky ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const videoAlt = String(input.videoAlt ?? '').trim()
    if (videoAlt.length > 2000) {
      return NextResponse.json({ error: 'Bluesky video alt text is limited to 2,000 characters.', accountId }, { status: 400 })
    }
    blueskyByAccount.set(accountId, { videoAlt: videoAlt || undefined, width: input.width, height: input.height })
  }
  const youtubeByAccount = new Map<string, YouTubeMeta>()
  for (const [accountId, input] of Object.entries(body.youtube ?? {})) {
    if (!targetIdSet.has(accountId)) continue
    const normalized = normalizeYouTubeMeta({ ...input, description: input.description ?? (text ?? post.text) })
    if (!normalized.ok) return NextResponse.json({ error: normalized.error, accountId }, { status: 400 })
    youtubeByAccount.set(accountId, normalized.meta)
  }

  const newIds = targetIds.filter(id => !originalTargets.has(id))
  const newAccounts = await prisma.socialAccount.findMany({
    where: { id: { in: newIds }, userId: session.user.id, isActive: true },
    select: { id: true, userId: true, isActive: true, platform: true, accountType: true },
  })
  if (newAccounts.length !== newIds.length) {
    return NextResponse.json({ error: 'One or more accounts are unavailable.' }, { status: 403 })
  }
  const accounts = new Map(newAccounts.map(account => [account.id, account]))
  const originalArticle = (target: (typeof post.targets)[number] | undefined): ArticleFields | null => {
    if (!target?.articleTitle && !target?.content) return null
    return {
      title: target.articleTitle ?? '',
      content: target.content ?? '',
      excerpt: target.articleExcerpt ?? '',
      slug: target.articleSlug ?? '',
      categories: target.articleCategories ?? [],
      tags: target.articleTags ?? [],
      featuredImageUrl: target.featuredImageUrl ?? undefined,
      status: target.articleStatus === 'draft' ? 'draft' : 'publish',
    }
  }
  const originalYouTube = (target: (typeof post.targets)[number] | undefined): YouTubeMeta | null => {
    if (!target?.youtubeTitle) return null
    return {
      title: target.youtubeTitle,
      description: target.youtubeDescription ?? '',
      tags: target.youtubeTags ?? [],
      categoryId: target.youtubeCategoryId ?? '',
      privacy: (target.youtubePrivacy as YouTubeMeta['privacy']) ?? 'private',
      madeForKids: target.youtubeMadeForKids ?? false,
      syntheticMedia: target.youtubeSynthetic ?? false,
      thumbnailUrl: target.youtubeThumbnailUrl ?? undefined,
      playlistId: target.youtubePlaylistId ?? undefined,
    }
  }
  const originalInstagram = (target: (typeof post.targets)[number] | undefined) => {
    if (!target || (target.instagramShareToFeed === null && target.instagramCoverUrl === null)) return null
    return {
      shareToFeed: target.instagramShareToFeed ?? true,
      coverUrl: target.instagramCoverUrl ?? undefined,
    }
  }
  const targets = targetIds.map(accountId => {
    const original = originalTargets.get(accountId)
    const article = articleByAccount.get(accountId) ?? originalArticle(original)
    const video = youtubeByAccount.get(accountId) ?? originalYouTube(original)
    const instagramSettings = instagramByAccount.get(accountId) ?? originalInstagram(original)
    const facebookSettings = facebookByAccount.get(accountId) ??
      (original?.facebookFormat ? { format: original.facebookFormat === 'reel' ? 'reel' as const : 'video' as const } : null)
    const tiktokSettings: TikTokSettingsStored | null = tiktokByAccount.get(accountId) ??
      (original?.tiktokDelivery ? {
        delivery: original.tiktokDelivery === 'direct' ? 'direct' : 'inbox',
        privacy: original.tiktokPrivacy ?? undefined,
        disableComment: original.tiktokCommentDisabled ?? undefined,
        disableDuet: original.tiktokDuetDisabled ?? undefined,
        disableStitch: original.tiktokStitchDisabled ?? undefined,
        coverTimestampMs: original.tiktokCoverTimestampMs ?? undefined,
        brandContent: original.tiktokBrandContent ?? undefined,
        brandOrganic: original.tiktokBrandOrganic ?? undefined,
        aigc: original.tiktokAigc ?? undefined,
        consent: original.tiktokConsent ?? undefined,
      } : null)
    return {
      accountId,
      original,
      account: original?.socialAccount ?? accounts.get(accountId),
      article,
      video,
      instagramSettings,
      facebookSettings,
      tiktokSettings,
      linkedinSettings: linkedinByAccount.get(accountId) ??
        (original?.linkedinVideoTitle ? { videoTitle: original.linkedinVideoTitle } : null),
      threadsSettings: threadsByAccount.get(accountId) ??
        (original?.threadsReplyControl || original?.threadsTopicTag ? {
          replyControl: original.threadsReplyControl ?? undefined,
          topicTag: original.threadsTopicTag ?? undefined,
        } : null),
      blueskySettings: blueskyByAccount.get(accountId) ??
        (original?.blueskyVideoAlt || original?.blueskyVideoWidth || original?.blueskyVideoHeight ? {
          videoAlt: original.blueskyVideoAlt ?? undefined,
          width: original.blueskyVideoWidth ?? undefined,
          height: original.blueskyVideoHeight ?? undefined,
        } : null),
      content: article?.content ?? (body.overrides?.[accountId]?.trim() ?? original?.content ?? null),
    }
  })

  if (scheduledAt) {
    if (targets.length === 0) {
      return NextResponse.json({ error: 'Select at least one destination before scheduling' }, { status: 400 })
    }
    const mediaSizesBytes = mediaUrls.map(getManagedImageSize)
    for (const { accountId, account, content, article, video, instagramSettings, facebookSettings, tiktokSettings, linkedinSettings, threadsSettings, blueskySettings } of targets) {
      if (!account?.isActive || account.userId !== session.user.id) {
        return NextResponse.json({ error: 'Reconnect or remove the unavailable destination' }, { status: 400 })
      }
      if (account.platform === 'WORDPRESS') {
        if (!article) return NextResponse.json({ error: 'Add an article title and content for this WordPress site.', accountId }, { status: 400 })
        if (article.featuredImageUrl) {
          const imageError = validateManagedMedia([article.featuredImageUrl], ['image'], { ownerId: session.user.id })
          if (imageError) return NextResponse.json({ error: imageError, accountId }, { status: 400 })
        }
      }
      if (account.platform === 'YOUTUBE') {
        if (!video) return NextResponse.json({ error: 'Add a title and metadata for this YouTube channel.', accountId }, { status: 400 })
        if (video.thumbnailUrl) {
          const imageError = validateManagedMedia([video.thumbnailUrl], ['image'], { ownerId: session.user.id })
          if (imageError) return NextResponse.json({ error: imageError, accountId }, { status: 400 })
        }
      }
      const error = validateServerDestinationContent({
        platform: account.platform,
        accountType: account.accountType,
        text: effectiveDestinationText(text ?? post.text, content),
        mediaUrls,
        mediaTypes,
        mediaSizesBytes,
        ...(article && { article }),
        ...(video && { youtube: video }),
        ...(instagramSettings && { instagram: instagramSettings }),
        ...(facebookSettings && { facebook: facebookSettings }),
        ...(tiktokSettings && { tiktok: tiktokSettings }),
        ...(linkedinSettings && { linkedin: linkedinSettings }),
        ...(threadsSettings && { threads: threadsSettings }),
        ...(blueskySettings && { bluesky: blueskySettings }),
      })
      if (error) return NextResponse.json({ error, accountId }, { status: 400 })
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await updatePostBeforeDispatch(tx, post, {
      ...(text !== undefined && { text }),
      ...(body.mediaUrls && { mediaUrls, mediaTypes }),
      updatedAt: new Date(Math.max(Date.now(), post.updatedAt.getTime() + 1)),
      scheduledAt,
      status: scheduledAt ? 'SCHEDULED' : 'DRAFT',
      ...(post.brandKey == null && editBrandKey && { brandKey: editBrandKey }),
      ...((scheduledAt || post.status === 'SCHEDULED') && { scheduleRevision: { increment: 1 } }),
    })
    if (!changed) return null

    if (body.targetAccountIds) {
      await tx.postTarget.deleteMany({ where: { postId: id, socialAccountId: { notIn: targetIds } } })
      await tx.postTarget.createMany({
        data: targets.filter(target => !target.original).map(target => ({
          postId: id,
          socialAccountId: target.accountId,
          ...(target.article
            ? articleStorageColumns(target.article)
            : { content: target.content || null }),
          ...(target.instagramSettings && {
            instagramShareToFeed: target.instagramSettings.shareToFeed ?? null,
            instagramCoverUrl: target.instagramSettings.coverUrl ?? null,
          }),
          ...(target.facebookSettings && { facebookFormat: target.facebookSettings.format ?? null }),
          ...(target.linkedinSettings && { linkedinVideoTitle: target.linkedinSettings.videoTitle ?? null }),
          ...(target.threadsSettings && {
            threadsReplyControl: target.threadsSettings.replyControl ?? null,
            threadsTopicTag: target.threadsSettings.topicTag ?? null,
          }),
          ...(target.blueskySettings && {
            blueskyVideoAlt: target.blueskySettings.videoAlt ?? null,
            blueskyVideoWidth: target.blueskySettings.width ?? null,
            blueskyVideoHeight: target.blueskySettings.height ?? null,
          }),
          ...(target.tiktokSettings && {
            tiktokDelivery: target.tiktokSettings.delivery ?? null,
            tiktokPrivacy: target.tiktokSettings.privacy ?? null,
            tiktokCommentDisabled: target.tiktokSettings.disableComment ?? null,
            tiktokDuetDisabled: target.tiktokSettings.disableDuet ?? null,
            tiktokStitchDisabled: target.tiktokSettings.disableStitch ?? null,
            tiktokCoverTimestampMs: target.tiktokSettings.coverTimestampMs ?? null,
            tiktokBrandContent: target.tiktokSettings.brandContent ?? null,
            tiktokBrandOrganic: target.tiktokSettings.brandOrganic ?? null,
            tiktokAigc: target.tiktokSettings.aigc ?? null,
            tiktokConsent: target.tiktokSettings.consent ?? null,
          }),
          ...(target.video && {
            youtubeTitle: target.video.title,
            youtubeDescription: target.video.description || null,
            youtubeTags: target.video.tags,
            youtubeCategoryId: target.video.categoryId,
            youtubePrivacy: target.video.privacy,
            youtubeMadeForKids: target.video.madeForKids,
            youtubeSynthetic: target.video.syntheticMedia,
            youtubeThumbnailUrl: target.video.thumbnailUrl ?? null,
            youtubePlaylistId: target.video.playlistId ?? null,
          }),
        })),
      })
    }
    for (const { accountId, original, content, article, video, instagramSettings, facebookSettings, tiktokSettings, linkedinSettings, threadsSettings, blueskySettings } of targets) {
      if (!original) continue
      const data: Record<string, unknown> = {}
      if (blueskyByAccount.has(accountId) && blueskySettings) {
        data.blueskyVideoAlt = blueskySettings.videoAlt ?? null
        data.blueskyVideoWidth = blueskySettings.width ?? null
        data.blueskyVideoHeight = blueskySettings.height ?? null
      }
      if (threadsByAccount.has(accountId) && threadsSettings) {
        data.threadsReplyControl = threadsSettings.replyControl ?? null
        data.threadsTopicTag = threadsSettings.topicTag ?? null
      }
      if (linkedinByAccount.has(accountId) && linkedinSettings) data.linkedinVideoTitle = linkedinSettings.videoTitle ?? null
      if (tiktokByAccount.has(accountId) && tiktokSettings) {
        Object.assign(data, {
          tiktokDelivery: tiktokSettings.delivery ?? null,
          tiktokPrivacy: tiktokSettings.privacy ?? null,
          tiktokCommentDisabled: tiktokSettings.disableComment ?? null,
          tiktokDuetDisabled: tiktokSettings.disableDuet ?? null,
          tiktokStitchDisabled: tiktokSettings.disableStitch ?? null,
          tiktokCoverTimestampMs: tiktokSettings.coverTimestampMs ?? null,
          tiktokBrandContent: tiktokSettings.brandContent ?? null,
          tiktokBrandOrganic: tiktokSettings.brandOrganic ?? null,
          tiktokAigc: tiktokSettings.aigc ?? null,
          tiktokConsent: tiktokSettings.consent ?? null,
        })
      }
      if (facebookByAccount.has(accountId) && facebookSettings) data.facebookFormat = facebookSettings.format
      if (instagramByAccount.has(accountId) && instagramSettings) {
        Object.assign(data, {
          instagramShareToFeed: instagramSettings.shareToFeed ?? null,
          instagramCoverUrl: instagramSettings.coverUrl ?? null,
        })
      }
      if (articleByAccount.has(accountId) && article) Object.assign(data, articleStorageColumns(article))
      else if (original.content !== (content || null)) data.content = content || null
      if (youtubeByAccount.has(accountId) && video) {
        Object.assign(data, {
          youtubeTitle: video.title,
          youtubeDescription: video.description || null,
          youtubeTags: video.tags,
          youtubeCategoryId: video.categoryId,
          youtubePrivacy: video.privacy,
          youtubeMadeForKids: video.madeForKids,
          youtubeSynthetic: video.syntheticMedia,
          youtubeThumbnailUrl: video.thumbnailUrl ?? null,
          youtubePlaylistId: video.playlistId ?? null,
        })
      }
      if (Object.keys(data).length) {
        await tx.postTarget.update({ where: { id: original.id }, data })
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
