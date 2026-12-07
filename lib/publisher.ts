import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secrets'
import {
  postToLinkedInMember,
  getLinkedInMemberUrn,
  LinkedInAmbiguousError,
  initializeLinkedInImageUpload,
  uploadLinkedInImage,
} from '@/lib/oauth/linkedin'
import {
  createInstagramReelContainer,
  InstagramApiError,
  postToFacebookPage,
  postToInstagram,
  publishInstagramContainer,
  waitForInstagramContainer,
} from '@/lib/oauth/meta'
import { postTweet, postToBluesky, postToPinterest, postToTumblr, uploadBlueskyBlob } from "@/lib/oauth/platforms"
import { postToTelegram } from '@/lib/oauth/telegram'
import { normalizeWordPressSite, publishWordPressArticle, splitBasicCredential } from '@/lib/oauth/wordpress'
import { normalizeArticle } from '@/lib/wordpress-article'
import { publishYouTubeVideo } from '@/lib/youtube'
import { normalizeYouTubeMeta } from '@/lib/youtube-meta'
import { getManagedImageSize, validateManagedImages, validateManagedMedia } from '@/lib/managed-media'
import { downloadManagedImage } from '@/lib/media-download'
import { getPublishAccount, ReauthRequiredError } from '@/lib/token-refresh'
import { detectMediaType, effectiveDestinationText, PLATFORMS } from '@/lib/platforms'
import { validateServerDestinationContent } from '@/lib/platform-validation'
import { publishPosts, publishTargets } from '@/lib/metrics'
import { safeCaptureException } from '@/lib/sentry'
import { markUncertain } from '@/lib/publishing-outcome'
import { humanizePublishError } from '@/lib/error-message'
import { sanitizeForLog } from '@/lib/safe-error'
import { claimTarget, finalizeTarget, refreshPostOutcome, startTargetDispatch } from '@/lib/target-fencing'
import type { PostStatus, SocialAccount } from '@prisma/client'

type PostTarget = {
  id: string
  content?: string | null
  articleTitle?: string | null
  articleExcerpt?: string | null
  articleSlug?: string | null
  articleStatus?: string | null
  articleCategories?: number[]
  articleTags?: number[]
  featuredImageUrl?: string | null
  youtubeTitle?: string | null
  youtubeDescription?: string | null
  youtubeTags?: string[]
  youtubeCategoryId?: string | null
  youtubePrivacy?: string | null
  youtubeMadeForKids?: boolean | null
  youtubeSynthetic?: boolean | null
  youtubeThumbnailUrl?: string | null
  youtubePlaylistId?: string | null
  resumableUploadUri?: string | null
  resumableUploadOffset?: number | null
  providerContainerId?: string | null
  instagramShareToFeed?: boolean | null
  instagramCoverUrl?: string | null
  socialAccount: SocialAccount
}

type PublishOutcome = { externalId: string; externalUrl?: string; externalStatus?: string }
type Dispatch = (send: () => Promise<string>) => Promise<string>

class UnknownProviderOutcome extends Error {}

async function providerDispatch(send: () => Promise<string>): Promise<string> {
  try {
    const id = await send()
    if (typeof id !== 'string' || !id.trim()) {
      throw new UnknownProviderOutcome('The provider returned no external publication identifier.')
    }
    return id
  } catch (error) {
    const failure = error as { ambiguous?: boolean; response?: { status?: number } }
    const status = failure?.response?.status
    if (error instanceof UnknownProviderOutcome) throw error
    if (error instanceof LinkedInAmbiguousError) {
      const message = error.missingId
        ? 'LinkedIn returned no post id. Verify it on LinkedIn.'
        : 'LinkedIn publish outcome unknown. Verify it on LinkedIn.'
      throw new UnknownProviderOutcome(message)
    }
    if (failure?.ambiguous || status === undefined || status < 400 || status === 408 || status === 409 || status >= 500) {
      throw new UnknownProviderOutcome('Publication may have reached the provider. Verify it on the platform.')
    }
    throw error
  }
}

/** Dispatches pending targets of an admitted parent. Scheduled admission is owned by the queue. */
export async function publishPost(
  postId: string,
  { expectedScheduleRevision, mediaCloudName }: { expectedScheduleRevision?: number; mediaCloudName?: string } = {},
): Promise<PublishResult> {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    include: { targets: true },
  })

  const mediaScope = { ownerId: post.userId, cloudName: mediaCloudName }
  const due = !post.scheduledAt || post.scheduledAt <= new Date()
  const matchingSchedule = expectedScheduleRevision === undefined ||
    (post.scheduledAt !== null && post.scheduleRevision === expectedScheduleRevision)
  if (post.status === 'PUBLISHING' && due && matchingSchedule) {
    const pending = post.targets.filter((target) => target.status === 'PENDING')
    const results = await Promise.allSettled(pending.map(async (target) => {
      const attemptId = await claimTarget(target.id, expectedScheduleRevision)
      if (!attemptId) return

      let externalId: string
      let externalUrl: string | undefined
      let externalStatus: string | undefined
      let platform = 'unknown'
      try {
        const account = await getPublishAccount(target.socialAccountId, post.userId, process.env.PUBLISH_DRY_RUN !== 'true')
        platform = account.platform
        const dispatch: Dispatch = async (send) => {
          if (!await startTargetDispatch(target.id, attemptId, account, expectedScheduleRevision)) {
            throw new Error('The destination or schedule changed before dispatch. Check the connection and retry.')
          }
          return providerDispatch(send)
        }
        const targetText = effectiveDestinationText(post.text, target.content)
        const outcome = await publishToTarget(
          targetText, post.mediaUrls, post.mediaTypes, {
            id: target.id,
            content: target.content,
            youtubeTitle: target.youtubeTitle,
            youtubeDescription: target.youtubeDescription,
            youtubeTags: target.youtubeTags,
            youtubeCategoryId: target.youtubeCategoryId,
            youtubePrivacy: target.youtubePrivacy,
            youtubeMadeForKids: target.youtubeMadeForKids,
            youtubeSynthetic: target.youtubeSynthetic,
            youtubeThumbnailUrl: target.youtubeThumbnailUrl,
            youtubePlaylistId: target.youtubePlaylistId,
            resumableUploadUri: target.resumableUploadUri,
            resumableUploadOffset: target.resumableUploadOffset,
            providerContainerId: target.providerContainerId,
            instagramShareToFeed: target.instagramShareToFeed,
            instagramCoverUrl: target.instagramCoverUrl,
            articleTitle: target.articleTitle,
            articleExcerpt: target.articleExcerpt,
            articleSlug: target.articleSlug,
            articleStatus: target.articleStatus,
            articleCategories: target.articleCategories,
            articleTags: target.articleTags,
            featuredImageUrl: target.featuredImageUrl,
            socialAccount: account,
          }, dispatch, mediaScope,
        )
        externalId = outcome.externalId
        externalUrl = outcome.externalUrl
        externalStatus = outcome.externalStatus
      } catch (error) {
        const uncertain = error instanceof UnknownProviderOutcome
        const graphCode = (error as { response?: { data?: { error?: { code?: number } } } })?.response?.data?.error?.code
        const invalidMetaGrant = graphCode === 190 && (platform === 'FACEBOOK' || platform === 'INSTAGRAM')
        const failure = invalidMetaGrant ? new ReauthRequiredError() : error
        const message = sanitizeForLog(failure instanceof Error ? failure.message : 'Unknown publishing error')
        console.error(`Failed to post to ${platform}: ${message}`)
        publishTargets.inc({ platform, result: 'failure' })
        safeCaptureException(error, { phase: 'publish-target', platform, postId })
        await finalizeTarget(target.id, attemptId, {
          status: 'FAILED',
          uncertain,
          errorMessage: uncertain ? markUncertain(message) : message,
        })
        return
      }

      // A database failure here must leave the dispatch fence intact. The
      // provider has accepted the post and the target must never be replayed.
      if (await finalizeTarget(target.id, attemptId, { status: 'SUCCESS', externalPostId: externalId, externalUrl, externalStatus })) {
        publishTargets.inc({ platform, result: 'success' })
      }
    }))
    const rejected = results.find((result) => result.status === 'rejected')
    if (rejected?.status === 'rejected') throw rejected.reason

    await refreshPostOutcome(postId)
  }

  const persisted = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: { status: true, targets: { select: { status: true } } },
  })
  publishPosts.inc({ result: persisted.status })
  return {
    postId,
    status: persisted.status,
    successCount: persisted.targets.filter((target) => target.status === 'SUCCESS').length,
    failCount: persisted.targets.filter((target) => target.status === 'FAILED').length,
    totalTargets: persisted.targets.length,
  }
}

async function publishToTarget(
  text: string,
  mediaUrls: string[],
  mediaTypes: string[],
  target: PostTarget,
  dispatch: Dispatch,
  mediaScope: Parameters<typeof validateManagedImages>[1],
): Promise<PublishOutcome> {
  const acc = target.socialAccount

  const mediaError = validateManagedMedia(mediaUrls, mediaTypes, mediaScope)
  if (mediaError) throw new Error(mediaError)

  const capabilityError = validateServerDestinationContent({
    platform: acc.platform,
    accountType: acc.accountType,
    text,
    mediaUrls,
    mediaTypes,
    mediaSizesBytes: mediaUrls.map(getManagedImageSize),
    ...(acc.platform === 'YOUTUBE' && {
      youtube: {
        title: target.youtubeTitle ?? '',
        description: target.youtubeDescription ?? text,
        tags: target.youtubeTags ?? [],
        categoryId: target.youtubeCategoryId ?? '',
        privacy: (target.youtubePrivacy as 'public' | 'unlisted' | 'private' | null) ?? 'private',
        madeForKids: target.youtubeMadeForKids ?? undefined,
        syntheticMedia: target.youtubeSynthetic ?? false,
        thumbnailUrl: target.youtubeThumbnailUrl ?? undefined,
        playlistId: target.youtubePlaylistId ?? undefined,
      },
    }),
    ...(acc.platform === 'INSTAGRAM' && {
      instagram: {
        shareToFeed: target.instagramShareToFeed ?? true,
        coverUrl: target.instagramCoverUrl ?? undefined,
      },
    }),
    ...(acc.platform === 'WORDPRESS' && {
      article: {
        title: target.articleTitle ?? '',
        content: target.content ?? '',
        excerpt: target.articleExcerpt ?? '',
        slug: target.articleSlug ?? '',
        categories: target.articleCategories ?? [],
        tags: target.articleTags ?? [],
        featuredImageUrl: target.featuredImageUrl ?? undefined,
        status: target.articleStatus === 'draft' ? 'draft' : 'publish',
      },
    }),
  })
  if (capabilityError) throw new Error(capabilityError)

  // ─── Dry-run mode (soak/chaos/staging) ─────────────────────────────────
  // PUBLISH_DRY_RUN=true short-circuits the platform call: the full queue,
  // claim, and finalize state machine still runs, but nothing is sent to
  // external APIs. Used by the soak/chaos harness and staging environments.
  // PUBLISH_DRY_RUN_DELAY_MS simulates platform latency for realistic tests.
  if (process.env.PUBLISH_DRY_RUN === 'true') {
    const delayMs = Number(process.env.PUBLISH_DRY_RUN_DELAY_MS || 0)
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs))
    }
    const dryRunId = await dispatch(async () => `dry-run:${acc.platform}:${target.id}:${Date.now()}`)
    return { externalId: dryRunId }
  }

  const accessToken = decryptSecret(acc.accessToken)
  const refreshToken = acc.refreshToken ? decryptSecret(acc.refreshToken) : null
  const pageToken = acc.pageToken ? decryptSecret(acc.pageToken) : null

  switch (acc.platform) {
    case 'LINKEDIN': {
      if (acc.pageId) throw new Error('LinkedIn Company Page publishing requires approval. Select a personal profile.')
      const authorUrn = getLinkedInMemberUrn(acc.externalId)
      let imageUrn: string | undefined
      if (mediaUrls.length > 0) {
        const { buffer, mimeType } = await downloadManagedImage(
          mediaUrls[0], mediaScope, PLATFORMS.LINKEDIN.mediaSupport.maxImageSizeBytes,
        )
        const upload = await initializeLinkedInImageUpload(accessToken, authorUrn)
        await uploadLinkedInImage(accessToken, upload.uploadUrl, new Uint8Array(buffer), mimeType)
        imageUrn = upload.imageUrn
      }
      return { externalId: await dispatch(() => postToLinkedInMember({ accessToken, authorUrn, text, imageUrn })) }
    }

    case 'FACEBOOK':
      return {
        externalId: await postToFacebookPage({
          pageId: acc.externalId,
          pageAccessToken: pageToken || accessToken,
          message: text,
          mediaUrls,
        }, dispatch),
      }

    case 'INSTAGRAM': {
      const token = pageToken || accessToken
      if (!mediaUrls.length) throw new Error('Instagram requires at least one image or a Reels video')
      const kind = mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])

      if (kind === 'video') {
        // Reels: create (or reuse) the media container, wait for processing,
        // then publish. Container creation is not publication.
        let containerId = target.providerContainerId ?? null
        if (!containerId) {
          containerId = await createInstagramReelContainer({
            igAccountId: acc.externalId,
            pageAccessToken: token,
            videoUrl: mediaUrls[0],
            caption: text,
            shareToFeed: target.instagramShareToFeed ?? true,
            coverUrl: target.instagramCoverUrl ?? undefined,
          })
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerContainerId: containerId, externalStatus: 'processing' },
          })
        }

        const status = await waitForInstagramContainer({ containerId, pageAccessToken: token })
        if (status === 'FINISHED') {
          const mediaId = await dispatch(() => publishInstagramContainer({
            igAccountId: acc.externalId,
            pageAccessToken: token,
            containerId: containerId as string,
          }))
          return { externalId: mediaId, externalStatus: 'published' }
        }
        if (status === 'PUBLISHED') {
          // The container was already published; never publish it twice. Run
          // this through dispatch so the outcome is recorded as ambiguous
          // (verification required) rather than a definitive failure.
          await dispatch(async () => {
            throw new Error('Instagram already published this Reel container. Verify it on Instagram before retrying.')
          })
        }
        if (status === 'ERROR' || status === 'EXPIRED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerContainerId: null, externalStatus: 'failed' },
          })
          throw new InstagramApiError(
            status === 'EXPIRED'
              ? 'Instagram expired the Reel container (24-hour limit). Retry to create a new container.'
              : 'Instagram could not process this Reel. Retry to create a new container with a supported video.',
            { status: 422, data: {} },
          )
        }
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'processing' } })
        throw new InstagramApiError(
          'Instagram is still processing this Reel. Retry this destination once processing finishes; the existing container will be reused.',
          { status: 422, data: {} },
        )
      }

      const mediaType = mediaUrls.length > 1 ? 'CAROUSEL' : 'IMAGE'
      return {
        externalId: await postToInstagram({
          igAccountId: acc.externalId,
          pageAccessToken: token,
          caption: text,
          mediaUrl: mediaUrls[0],
          mediaUrls,
          mediaType,
        }, dispatch),
      }
    }

    case 'TWITTER':
      return { externalId: await dispatch(() => postTweet({ accessToken, text })) }

    case 'BLUESKY': {
      let imageBlobs: Array<{ blob: any; alt: string }> | undefined
      if (mediaUrls.length > 0) {
        imageBlobs = await Promise.all(
          mediaUrls.map(async (url) => {
            const { buffer, mimeType } = await downloadManagedImage(
              url, mediaScope, PLATFORMS.BLUESKY.mediaSupport.maxImageSizeBytes,
            )
            const blob = await uploadBlueskyBlob({
              accessJwt: accessToken,
              imageBuffer: buffer,
              mimeType,
            })
            return { blob, alt: '' }
          })
        )
      }
      return {
        externalId: await dispatch(() => postToBluesky({
          did: acc.externalId,
          accessJwt: accessToken,
          text,
          imageBlobs,
        })),
      }
    }

    case 'PINTEREST':
      if (!mediaUrls.length) throw new Error('Pinterest requires an image')
      return {
        externalId: await dispatch(() => postToPinterest({
          accessToken,
          boardId: acc.pageId || acc.externalId,
          title: text.substring(0, 100),
          description: text,
          mediaUrl: mediaUrls[0],
        })),
      }

    case 'TUMBLR':
      return {
        externalId: await dispatch(() => postToTumblr({
          accessToken,
          accessTokenSecret: refreshToken!,
          blogIdentifier: acc.handle || acc.externalId,
          content: text,
          mediaUrls,
        })),
      }

    case 'TELEGRAM':
      // Bot tokens do not expire; the channel id is stored in externalId.
      return {
        externalId: await dispatch(() => postToTelegram({
          botToken: accessToken,
          chatId: acc.externalId,
          text,
          mediaUrls,
          mediaTypes,
        })),
      }

    case 'YOUTUBE': {
      const meta = normalizeYouTubeMeta({
        title: target.youtubeTitle ?? '',
        // The shared caption is a sensible default description for a video.
        description: target.youtubeDescription ?? text,
        tags: target.youtubeTags ?? [],
        categoryId: target.youtubeCategoryId ?? '',
        privacy: (target.youtubePrivacy as 'public' | 'unlisted' | 'private' | null) ?? 'private',
        madeForKids: target.youtubeMadeForKids ?? undefined,
        syntheticMedia: target.youtubeSynthetic ?? false,
        thumbnailUrl: target.youtubeThumbnailUrl ?? undefined,
        playlistId: target.youtubePlaylistId ?? undefined,
      })
      if (!meta.ok) throw new Error(meta.error)
      const videoIndex = mediaUrls.findIndex((url, index) =>
        (mediaTypes?.[index] ?? detectMediaType(url)) === 'video')
      if (videoIndex < 0) throw new Error('YouTube needs a video attachment.')

      let publishedStatus: string | undefined
      const videoId = await dispatch(async () => {
        const published = await publishYouTubeVideo({
          accessToken,
          videoUrl: mediaUrls[videoIndex],
          meta: meta.meta,
          targetId: target.id,
          scope: mediaScope,
          session: target.resumableUploadUri
            ? { uri: target.resumableUploadUri, offset: target.resumableUploadOffset ?? 0 }
            : null,
          onSession: async session => {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: { resumableUploadUri: session.uri, resumableUploadOffset: session.offset },
            }).catch(() => {})
          },
        })
        publishedStatus = published.externalStatus
        return published.videoId
      })
      return {
        externalId: videoId,
        externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        externalStatus: publishedStatus,
      }
    }

    case 'WORDPRESS': {
      const site = normalizeWordPressSite(acc.externalId)
      const credential = splitBasicCredential(accessToken)
      if (!site || !credential) throw new Error('WordPress credentials are invalid — reconnect the site.')

      const article = normalizeArticle({
        title: target.articleTitle ?? '',
        content: target.content ?? '',
        excerpt: target.articleExcerpt ?? '',
        slug: target.articleSlug ?? '',
        categories: target.articleCategories ?? [],
        tags: target.articleTags ?? [],
        featuredImageUrl: target.featuredImageUrl ?? undefined,
        status: target.articleStatus === 'draft' ? 'draft' : 'publish',
      })
      if (!article.ok) throw new Error(article.error)

      let createdUrl: string | undefined
      const externalId = await dispatch(async () => {
        const created = await publishWordPressArticle({
          site,
          credential,
          article: article.article,
          targetId: target.id,
          scope: mediaScope,
        })
        // Drafts have no public permalink, so never advertise one.
        createdUrl = created.status === 'draft' ? undefined : created.url ?? undefined
        return created.id
      })
      return { externalId, externalUrl: createdUrl }
    }

    default:
      throw new Error(`Unsupported platform: ${acc.platform}`)
  }
}

export interface PublishResult {
  postId: string
  status: PostStatus
  successCount: number
  failCount: number
  totalTargets: number
}
