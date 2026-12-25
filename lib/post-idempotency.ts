import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { articleStorageColumns, type ArticleFields } from './wordpress-article'
import type { YouTubeMeta } from './youtube-meta'
import type { TikTokSettingsInput } from './tiktok-schema'
import type { LinkedInSettingsInput } from './linkedin-schema'
import type { ThreadsSettingsInput } from './threads-schema'
import type { BlueskySettingsInput } from './bluesky-schema'
import { prisma } from './prisma'

/**
 * Durable, owner-scoped submission idempotency.
 *
 * The client sends a stable key with each submit action. Two concurrent requests
 * with the same key create exactly one Post: the unique (userId, submissionKey)
 * index makes the second insert fail, and we return the existing row instead.
 */
export class SubmissionConflictError extends Error {
  constructor() {
    super('This submission key was already used with different content')
    this.name = 'SubmissionConflictError'
  }
}

function payloadHash(input: {
  text: string
  mediaUrls: string[]
  status: string
  scheduledAt: Date | null
  brandKey?: string | null
  targets: Array<{
    socialAccountId: string
    content?: string | null
    article?: ArticleFields | null
    youtube?: YouTubeMeta | null
    instagram?: { shareToFeed?: boolean; coverUrl?: string } | null
    facebook?: { format?: 'video' | 'reel' } | null
    tiktok?: TikTokSettingsInput | null
    linkedin?: LinkedInSettingsInput | null
    threads?: ThreadsSettingsInput | null
    bluesky?: BlueskySettingsInput | null
  }>
}): string {
  const canonical = JSON.stringify({
    text: input.text,
    media: input.mediaUrls,
    status: input.status,
    scheduledAt: input.scheduledAt ? input.scheduledAt.toISOString() : null,
    brandKey: input.brandKey ?? null,
    targets: [...input.targets]
      .map((t) => `${t.socialAccountId}:${(t.content ?? '').trim()}:${t.article ? JSON.stringify(t.article) : ''}:${t.youtube ? JSON.stringify(t.youtube) : ''}:${t.instagram ? JSON.stringify(t.instagram) : ''}:${t.facebook ? JSON.stringify(t.facebook) : ''}:${t.tiktok ? JSON.stringify(t.tiktok) : ''}:${t.linkedin ? JSON.stringify(t.linkedin) : ''}:${t.threads ? JSON.stringify(t.threads) : ''}:${t.bluesky ? JSON.stringify(t.bluesky) : ''}`)
      .sort(),
  })
  return createHash('sha256').update(canonical).digest('hex')
}

type Submission = {
  userId: string
  submissionKey?: string | null
  text: string
  mediaUrls: string[]
  mediaTypes: string[]
  status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHING'
  scheduledAt: Date | null
  brandKey?: string | null
  targets: Array<{
    socialAccountId: string
    content?: string | null
    article?: ArticleFields | null
    youtube?: YouTubeMeta | null
    instagram?: { shareToFeed?: boolean; coverUrl?: string } | null
    facebook?: { format?: 'video' | 'reel' } | null
    tiktok?: TikTokSettingsInput | null
    linkedin?: LinkedInSettingsInput | null
    threads?: ThreadsSettingsInput | null
    bluesky?: BlueskySettingsInput | null
  }>
}

export class SubmissionKeyRequiredError extends Error {
  constructor() {
    super('A submission key is required to publish or schedule a post')
    this.name = 'SubmissionKeyRequiredError'
  }
}

export async function findPostSubmission(input: Submission): Promise<{ id: string } | null> {
  const key = input.submissionKey?.trim()
  if (!key) {
    if (input.status !== 'DRAFT') throw new SubmissionKeyRequiredError()
    return null
  }

  const existing = await prisma.post.findUnique({
    where: { userId_submissionKey: { userId: input.userId, submissionKey: key } },
    select: { id: true, submissionHash: true },
  })
  if (!existing) return null
  if (existing.submissionHash !== payloadHash(input)) throw new SubmissionConflictError()
  return { id: existing.id }
}

export async function createPostIdempotent(input: Submission): Promise<{ post: { id: string }; created: false } | { post: { id: string; userId: string; updatedAt: Date; scheduleRevision: number }; created: true }> {
  const existing = await findPostSubmission(input)
  if (existing) return { post: existing, created: false }

  const key = input.submissionKey?.trim() || null
  const hash = key ? payloadHash(input) : null

  try {
    const post = await prisma.post.create({
      data: {
        userId: input.userId,
        submissionKey: key,
        submissionHash: hash,
        text: input.text,
        mediaUrls: input.mediaUrls,
        mediaTypes: input.mediaTypes,
        status: input.status,
        scheduledAt: input.scheduledAt,
        brandKey: input.brandKey ?? null,
        targets: {
          create: input.targets.map((t) => ({
            socialAccountId: t.socialAccountId,
            status: 'PENDING',
            ...(t.article ? articleStorageColumns(t.article) : { content: t.content?.trim() ? t.content : null }),
            ...(t.youtube && {
              youtubeTitle: t.youtube.title,
              youtubeDescription: t.youtube.description || null,
              youtubeTags: t.youtube.tags,
              youtubeCategoryId: t.youtube.categoryId,
              youtubePrivacy: t.youtube.privacy,
              youtubeMadeForKids: t.youtube.madeForKids,
              youtubeSynthetic: t.youtube.syntheticMedia,
              youtubeThumbnailUrl: t.youtube.thumbnailUrl ?? null,
              youtubePlaylistId: t.youtube.playlistId ?? null,
            }),
            ...(t.instagram && {
              instagramShareToFeed: t.instagram.shareToFeed ?? null,
              instagramCoverUrl: t.instagram.coverUrl ?? null,
            }),
            ...(t.facebook && { facebookFormat: t.facebook.format ?? null }),
            ...(t.tiktok && {
              tiktokDelivery: t.tiktok.delivery ?? null,
              tiktokPrivacy: t.tiktok.privacy ?? null,
              tiktokCommentDisabled: t.tiktok.disableComment ?? null,
              tiktokDuetDisabled: t.tiktok.disableDuet ?? null,
              tiktokStitchDisabled: t.tiktok.disableStitch ?? null,
              tiktokCoverTimestampMs: t.tiktok.coverTimestampMs ?? null,
              tiktokBrandContent: t.tiktok.brandContent ?? null,
              tiktokBrandOrganic: t.tiktok.brandOrganic ?? null,
              tiktokAigc: t.tiktok.aigc ?? null,
              tiktokConsent: t.tiktok.consent ?? null,
            }),
            ...(t.linkedin && { linkedinVideoTitle: t.linkedin.videoTitle ?? null }),
            ...(t.bluesky && {
              blueskyVideoAlt: t.bluesky.videoAlt ?? null,
              blueskyVideoWidth: t.bluesky.width ?? null,
              blueskyVideoHeight: t.bluesky.height ?? null,
            }),
            ...(t.threads && {
              threadsReplyControl: t.threads.replyControl ?? null,
              threadsTopicTag: t.threads.topicTag ?? null,
            }),
          })),
        },
      },
      select: { id: true, userId: true, updatedAt: true, scheduleRevision: true },
    })
    return { post, created: true }
  } catch (err) {
    // Lost the race against a concurrent identical submission.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && key) {
      const existing = await findPostSubmission(input)
      if (existing) return { post: existing, created: false }
    }
    throw err
  }
}
