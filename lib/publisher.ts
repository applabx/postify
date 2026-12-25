import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secrets'
import {
  postToLinkedInMember,
  getLinkedInMemberUrn,
  getLinkedInOrganizationUrn,
  LinkedInAmbiguousError,
  LinkedInVideoError,
  type LinkedInVideoUploadState,
  finalizeLinkedInVideoUpload,
  initializeLinkedInImageUpload,
  initializeLinkedInVideoUpload,
  uploadLinkedInImage,
  uploadLinkedInVideoPart,
  waitForLinkedInVideo,
} from '@/lib/oauth/linkedin'
import {
  FacebookReelError,
  facebookReelPermalink,
  finishFacebookReel,
  getFacebookReelStatus,
  initializeFacebookReel,
  waitForFacebookReel,
  uploadFacebookReel,
  createInstagramReelContainer,
  InstagramApiError,
  postToFacebookPage,
  postToInstagram,
  publishInstagramContainer,
  waitForInstagramContainer,
} from '@/lib/oauth/meta'
import { postTweet, postToBluesky, postToPinterest, postToTumblr, uploadBlueskyBlob } from "@/lib/oauth/platforms"
import { pinterestLinkFromText } from '@/lib/pinterest-link'
import { postToTelegram } from '@/lib/oauth/telegram'
import { normalizeWordPressSite, publishWordPressArticle, splitBasicCredential } from '@/lib/oauth/wordpress'
import { normalizeArticle } from '@/lib/wordpress-article'
import { publishYouTubeVideo } from '@/lib/youtube'
import { normalizeYouTubeMeta } from '@/lib/youtube-meta'
import { publishTikTokVideo, TikTokError } from '@/lib/oauth/tiktok'
import {
  createThreadsContainer,
  getThreadsPermalink,
  publishThreadsContainer,
  ThreadsError,
  waitForThreadsContainer,
} from '@/lib/oauth/threads'
import {
  blueskyAspectRatio,
  BlueskyVideoError,
  blueskyJobBlob,
  blueskyJobFailed,
  blueskyJobFailureMessage,
  blueskyPostUrl,
  getBlueskySession,
  getBlueskyVideoLimits,
  uploadBlueskyVideo,
  waitForBlueskyVideo,
} from '@/lib/oauth/bluesky'
import { downloadManagedVideo } from '@/lib/media-video-download'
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
import { archivedBrandAccountIds } from '@/lib/brand-portfolio'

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
  externalStatus?: string | null
  providerContainerId?: string | null
  providerUploadState?: unknown
  linkedinVideoTitle?: string | null
  facebookFormat?: string | null
  tiktokDelivery?: string | null
  tiktokPrivacy?: string | null
  tiktokCommentDisabled?: boolean | null
  tiktokDuetDisabled?: boolean | null
  tiktokStitchDisabled?: boolean | null
  tiktokCoverTimestampMs?: number | null
  tiktokBrandContent?: boolean | null
  tiktokBrandOrganic?: boolean | null
  tiktokAigc?: boolean | null
  tiktokConsent?: boolean | null
  threadsReplyControl?: string | null
  threadsTopicTag?: string | null
  blueskyVideoAlt?: string | null
  blueskyVideoWidth?: number | null
  blueskyVideoHeight?: number | null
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
    const owner = await prisma.user.findUnique({ where: { id: post.userId }, select: { id: true, email: true } })
    const archivedAccountIds = owner ? await archivedBrandAccountIds(owner) : new Set<string>()
    const results = await Promise.allSettled(pending.map(async (target) => {
      if (archivedAccountIds.has(target.socialAccountId)) {
        // Record a fenced, definitive preflight failure (never dispatched to the
        // provider) so internal-publish returns 422 provider_rejected, History
        // shows a normal failure, and the target is not misread as uncertain.
        const attemptId = await claimTarget(target.id, expectedScheduleRevision)
        if (attemptId) {
          await finalizeTarget(target.id, attemptId, {
            status: 'FAILED',
            uncertain: false,
            errorMessage: 'Brand is archived in Postify. Reactivate the brand before publishing.',
          })
        }
        console.warn(`Blocked publish for archived brand destination ${target.socialAccountId} on post ${postId}`)
        return
      }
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
            externalStatus: target.externalStatus,
            providerContainerId: target.providerContainerId,
            providerUploadState: target.providerUploadState,
            linkedinVideoTitle: target.linkedinVideoTitle,
            facebookFormat: target.facebookFormat,
            tiktokDelivery: target.tiktokDelivery,
            tiktokPrivacy: target.tiktokPrivacy,
            tiktokCommentDisabled: target.tiktokCommentDisabled,
            tiktokDuetDisabled: target.tiktokDuetDisabled,
            tiktokStitchDisabled: target.tiktokStitchDisabled,
            tiktokCoverTimestampMs: target.tiktokCoverTimestampMs,
            tiktokBrandContent: target.tiktokBrandContent,
            tiktokBrandOrganic: target.tiktokBrandOrganic,
            tiktokAigc: target.tiktokAigc,
            tiktokConsent: target.tiktokConsent,
            threadsReplyControl: target.threadsReplyControl,
            threadsTopicTag: target.threadsTopicTag,
            blueskyVideoAlt: target.blueskyVideoAlt,
            blueskyVideoWidth: target.blueskyVideoWidth,
            blueskyVideoHeight: target.blueskyVideoHeight,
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
    ...(acc.platform === 'LINKEDIN' && {
      linkedin: { videoTitle: target.linkedinVideoTitle ?? undefined },
    }),
    ...(acc.platform === 'THREADS' && {
      threads: {
        replyControl: target.threadsReplyControl ?? undefined,
        topicTag: target.threadsTopicTag ?? undefined,
      },
    }),
    ...(acc.platform === 'BLUESKY' && {
      bluesky: {
        videoAlt: target.blueskyVideoAlt ?? undefined,
        width: target.blueskyVideoWidth ?? undefined,
        height: target.blueskyVideoHeight ?? undefined,
      },
    }),
    ...(acc.platform === 'INSTAGRAM' && {
      instagram: {
        shareToFeed: target.instagramShareToFeed ?? true,
        coverUrl: target.instagramCoverUrl ?? undefined,
      },
    }),
    ...(acc.platform === 'TIKTOK' && {
      tiktok: {
        delivery: (target.tiktokDelivery as 'direct' | 'inbox' | null) ?? 'inbox',
        privacy: target.tiktokPrivacy ?? undefined,
        disableComment: target.tiktokCommentDisabled ?? undefined,
        disableDuet: target.tiktokDuetDisabled ?? undefined,
        disableStitch: target.tiktokStitchDisabled ?? undefined,
        coverTimestampMs: target.tiktokCoverTimestampMs ?? undefined,
        brandContent: target.tiktokBrandContent ?? false,
        brandOrganic: target.tiktokBrandOrganic ?? false,
        aigc: target.tiktokAigc ?? false,
        consent: target.tiktokConsent === true,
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
      const isCompanyPage = acc.accountType === 'PAGE'
      const authorUrn = isCompanyPage
        ? getLinkedInOrganizationUrn(acc.pageId)
        : getLinkedInMemberUrn(acc.externalId)
      const kind = mediaUrls.length === 1 ? (mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])) : null

      if (kind === 'video') {
        const { buffer } = await downloadManagedVideo(mediaUrls[0], mediaScope, 90 * 1024 * 1024)
        const persistState = async (state: LinkedInVideoUploadState, streaming = true) => {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerContainerId: state.videoUrn,
              providerUploadState: state as unknown as object,
              ...(streaming && { externalStatus: 'uploading' }),
            },
          })
        }

        let state = target.providerUploadState as LinkedInVideoUploadState | null
        try {
          if (!state || (!state.finalized && state.uploadUrlsExpireAt && state.uploadUrlsExpireAt < Date.now())) {
            const session = await initializeLinkedInVideoUpload(accessToken, authorUrn, buffer.length)
            state = { ...session, parts: {}, finalized: false }
            await persistState(state)
          }

          if (!state.finalized) {
            for (const [index, instruction] of state.instructions.entries()) {
              if (state.parts[String(index)]) continue
              const chunk = buffer.subarray(
                instruction.firstByte,
                Math.min(instruction.lastByte + 1, buffer.length),
              )
              const etag = await uploadLinkedInVideoPart(accessToken, instruction.uploadUrl, chunk)
              state = { ...state, parts: { ...state.parts, [String(index)]: etag } }
              await persistState(state)
            }
            const partIds = state.instructions.map((_, index) => state?.parts[String(index)]).filter(Boolean) as string[]
            if (partIds.length !== state.instructions.length) {
              throw new LinkedInVideoError('Not all LinkedIn video parts were uploaded. Retry to continue.', { status: 422, data: {} })
            }
            await finalizeLinkedInVideoUpload(accessToken, state, partIds)
            state = { ...state, finalized: true }
            await persistState(state)
          }
        } catch (error) {
          if (error instanceof LinkedInVideoError && error.response) throw error
          throw new LinkedInVideoError(
            `${error instanceof Error ? error.message : 'LinkedIn video upload failed'}. Retry this destination; uploaded parts are reused.`,
            { status: 422, data: {} },
          )
        }

        const processing = await waitForLinkedInVideo({ accessToken, videoUrn: state.videoUrn })
        if (processing.status === 'PROCESSING_FAILED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerContainerId: null, providerUploadState: null as unknown as object, externalStatus: 'failed' },
          })
          throw new LinkedInVideoError(
            `LinkedIn could not process the video${processing.processingFailureReason ? `: ${processing.processingFailureReason.slice(0, 160)}` : '.'} Retry with a supported MP4.`,
            { status: 422, data: {} },
          )
        }
        if (processing.status !== 'AVAILABLE') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { externalStatus: 'processing' },
          })
          throw new LinkedInVideoError(
            'LinkedIn is still processing this video. It will be retried automatically; the uploaded video is reused.',
            { status: 422, data: {} },
          )
        }

        return {
          externalId: await dispatch(() => postToLinkedInMember({
            accessToken,
            authorUrn,
            text,
            videoUrn: state.videoUrn,
            videoTitle: target.linkedinVideoTitle ?? undefined,
          })),
          externalStatus: 'published',
        }
      }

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

    case 'FACEBOOK': {
      const fbToken = pageToken || accessToken
      const isVideo = mediaUrls.length === 1 && (mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])) === 'video'
      if (isVideo && target.facebookFormat === 'reel') {
        // Facebook Reels: start session -> upload bytes -> finish (publish) ->
        // bounded processing checks. Upload acceptance is not publication; the
        // finish step is the publication request.
        const { buffer } = await downloadManagedVideo(mediaUrls[0], mediaScope, 90 * 1024 * 1024)
        let videoId = target.providerContainerId ?? null
        let uploadUrl = target.resumableUploadUri ?? null
        let offset = target.resumableUploadOffset ?? 0
        const alreadyFinished = target.externalStatus === 'processing'

        if (!videoId || !uploadUrl) {
          const session = await initializeFacebookReel({ pageId: acc.externalId, pageAccessToken: fbToken })
          videoId = session.videoId
          uploadUrl = session.uploadUrl
          offset = 0
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerContainerId: videoId,
              resumableUploadUri: uploadUrl,
              resumableUploadOffset: 0,
              externalStatus: 'uploading',
            },
          })
        }

        if (!alreadyFinished) {
          let resumeAttempts = 0
          while (offset < buffer.length) {
            try {
              offset = await uploadFacebookReel({
                uploadUrl,
                pageAccessToken: fbToken,
                video: buffer,
                offset,
              })
              await prisma.postTarget.updateMany({
                where: { id: target.id },
                data: { resumableUploadOffset: offset },
              })
            } catch (error) {
              // Resume from the provider-reported byte offset when possible.
              resumeAttempts++
              const status = await getFacebookReelStatus({ videoId, pageAccessToken: fbToken }).catch(() => null)
              const resumed = Math.max(offset, status?.bytesTransferred ?? 0)
              if (resumeAttempts > 2 || resumed <= offset) {
                throw new FacebookReelError(
                  'The Facebook Reel upload was interrupted. Retry this destination; the existing upload session is reused.',
                  { status: 422, data: {} },
                )
              }
              offset = resumed
              await prisma.postTarget.updateMany({
                where: { id: target.id },
                data: { resumableUploadOffset: offset },
              })
              void error
            }
          }

          await dispatch(async () => {
            await finishFacebookReel({
              pageId: acc.externalId,
              pageAccessToken: fbToken,
              videoId: videoId as string,
              description: text,
            })
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: { externalStatus: 'processing' },
            })
            return videoId as string
          })
        }

        const status = await waitForFacebookReel({ videoId: videoId as string, pageAccessToken: fbToken })
        if (status.processingError || status.videoStatus === 'error') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { externalStatus: 'failed', providerContainerId: null, resumableUploadUri: null, resumableUploadOffset: null },
          })
          throw new FacebookReelError(
            `Facebook could not process the Reel${status.processingError ? `: ${status.processingError.slice(0, 160)}` : '.'} Review the video and retry.`,
            { status: 422, data: {} },
          )
        }
        const ready = status.videoStatus === 'ready' ||
          (status.uploadingStatus === 'complete' && status.processingStatus === 'complete' && status.publishingStatus === 'complete')
        return {
          externalId: videoId as string,
          externalUrl: facebookReelPermalink(videoId) ?? undefined,
          externalStatus: ready ? 'published' : 'processing',
        }
      }

      return {
        externalId: await postToFacebookPage({
          pageId: acc.externalId,
          pageAccessToken: fbToken,
          message: text,
          mediaUrls,
        }, dispatch),
      }
    }

    case 'INSTAGRAM': {
      const token = pageToken || accessToken
      if (!mediaUrls.length) throw new Error('Instagram requires at least one image or a Reels video')
      const kind = mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])

      if (kind === 'video') {
        // Reels: create (or reuse) the media container, wait for processing,
        // then publish. Container creation is not publication.
        const reelState = target.providerUploadState as { kind?: string; publishAttempted?: boolean } | null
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
          if (reelState?.publishAttempted) {
            await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'failed' } })
            throw new InstagramApiError(
              '[UNCERTAIN] A Reel publish was already attempted for this container. Verify it on Instagram before retrying.',
              { status: 422, data: {} },
            )
          }
          // Write-ahead: a media_publish that may have reached Instagram must
          // never be sent twice.
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerUploadState: { kind: 'reel', publishAttempted: true } as unknown as object },
          })
          let mediaId: string
          try {
            mediaId = await dispatch(() => publishInstagramContainer({
              igAccountId: acc.externalId,
              pageAccessToken: token,
              containerId: containerId as string,
            }))
          } catch (error) {
            if (!(error instanceof UnknownProviderOutcome)) {
              // A definitive rejection did not publish; keep the container for
              // a manual retry but stop automatic continuation.
              await prisma.postTarget.updateMany({
                where: { id: target.id },
                data: {
                  providerUploadState: { kind: 'reel', publishAttempted: false } as unknown as object,
                  externalStatus: 'failed',
                },
              })
            }
            throw error
          }
          return { externalId: mediaId, externalStatus: 'published' }
        }
        if (status === 'PUBLISHED') {
          // The container was already published; never publish it twice. Run
          // this through dispatch so the outcome is recorded as ambiguous
          // (verification required) rather than a definitive failure.
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerUploadState: { kind: 'reel', publishAttempted: true } as unknown as object,
              externalStatus: 'failed',
            },
          })
          await dispatch(async () => {
            throw new Error('Instagram already published this Reel container. Verify it on Instagram before retrying.')
          })
        }
        if (status === 'ERROR' || status === 'EXPIRED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerContainerId: null,
              providerUploadState: null as unknown as object,
              externalStatus: 'failed',
            },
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
          'Instagram is still processing this Reel. It will continue automatically once processing finishes; the existing container is reused.',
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
      const videoIndex = mediaUrls.findIndex((url, index) =>
        (mediaTypes?.[index] ?? detectMediaType(url)) === 'video')
      if (videoIndex < 0) {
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
        const uri = await dispatch(() => postToBluesky({
          did: acc.externalId,
          accessJwt: accessToken,
          text,
          imageBlobs,
        }))
        return {
          externalId: uri,
          externalUrl: blueskyPostUrl(uri, acc.handle) ?? undefined,
        }
      }

      type VideoState = {
        kind: 'video'
        jobId: string
        blob?: unknown
        state?: string
        publishAttempted?: boolean
        published?: boolean
      }
      let state = target.providerUploadState as VideoState | null
      if (state?.published) {
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'failed' } })
        throw new BlueskyVideoError('processing', '[UNCERTAIN] Bluesky already published this video. Verify it on Bluesky before retrying.')
      }
      if (state?.publishAttempted) {
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'failed' } })
        throw new BlueskyVideoError('processing', '[UNCERTAIN] A Bluesky publish was already attempted for this video. Verify it on Bluesky before retrying.')
      }

      try {
        if (!state || state.kind !== 'video') {
          // Eligibility and limits come first, so a blocked account never
          // downloads the whole video for nothing.
          const session = await getBlueskySession(accessToken)
          if (session.did !== acc.externalId) {
            throw new BlueskyVideoError('reauth', 'Bluesky account identity changed — reconnect the account.')
          }
          if (session.emailConfirmed === false) {
            throw new BlueskyVideoError('email_unverified', 'Bluesky requires a verified email before accepting video uploads. Verify the email on your Bluesky account, then try again.')
          }
          const limits = await getBlueskyVideoLimits(accessToken)
          if (!limits.canUpload) {
            throw new BlueskyVideoError(
              'upload_limit',
              limits.message || 'Bluesky has temporarily disabled video uploads for this account.',
            )
          }
          if (typeof limits.remainingDailyVideos === 'number' && limits.remainingDailyVideos <= 0) {
            throw new BlueskyVideoError('upload_limit', 'This Bluesky account reached its daily video upload limit. Try again later.')
          }
          const { buffer, mimeType } = await downloadManagedVideo(
            mediaUrls[videoIndex], mediaScope, 90 * 1024 * 1024,
          )
          if (mimeType !== 'video/mp4') {
            throw new BlueskyVideoError('invalid', 'Bluesky native video uploads require an MP4 file.')
          }
          if (typeof limits.remainingDailyBytes === 'number' && limits.remainingDailyBytes < buffer.length) {
            throw new BlueskyVideoError('upload_limit', 'This Bluesky account does not have enough daily video upload bytes left for this file. Try again later.')
          }
          const job = await uploadBlueskyVideo({
            accessJwt: accessToken,
            session,
            buffer,
            filename: `postify-${target.id}.mp4`,
          })
          state = { kind: 'video', jobId: job.jobId, blob: job.blob, state: job.state }
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerContainerId: job.jobId,
              providerUploadState: state as unknown as object,
              externalStatus: 'processing',
            },
          })
          if (blueskyJobFailed(job)) {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: {
                providerContainerId: null,
                providerUploadState: null as unknown as object,
                externalStatus: 'failed',
              },
            })
            throw new BlueskyVideoError('processing', blueskyJobFailureMessage(job))
          }
        }

        if (!state) throw new BlueskyVideoError('unknown', 'Bluesky returned no video processing state.')
        if (!state.blob) {
          const job = await waitForBlueskyVideo({ accessJwt: accessToken, jobId: state.jobId })
          if (blueskyJobFailed(job)) {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: {
                providerContainerId: null,
                providerUploadState: null as unknown as object,
                externalStatus: 'failed',
              },
            })
            throw new BlueskyVideoError('processing', blueskyJobFailureMessage(job))
          }
          const blob = blueskyJobBlob(job)
          if (!blob) {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: { externalStatus: 'processing' },
            })
            throw new BlueskyVideoError(
              'processing',
              'Bluesky is still processing this video. It will continue automatically once the video is ready.',
            )
          }
          state = { ...state, blob, state: job.state }
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerUploadState: state as unknown as object },
          })
        }

        // Write-ahead: a createRecord that may have reached Bluesky must never
        // be sent twice.
        state = { ...state, publishAttempted: true }
        const videoBlob = state.blob
        await prisma.postTarget.updateMany({
          where: { id: target.id },
          data: { providerUploadState: state as unknown as object },
        })
        let uri: string
        try {
          uri = await dispatch(() => postToBluesky({
            did: acc.externalId,
            accessJwt: accessToken,
            text,
            video: {
              blob: videoBlob,
              alt: target.blueskyVideoAlt?.trim() || undefined,
              aspectRatio: blueskyAspectRatio(target.blueskyVideoWidth, target.blueskyVideoHeight),
            },
          }))
        } catch (error) {
          if (!(error instanceof UnknownProviderOutcome)) {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: { providerUploadState: { ...state, publishAttempted: false } as unknown as object },
            })
          }
          throw error
        }
        await prisma.postTarget.updateMany({
          where: { id: target.id },
          data: {
            providerUploadState: { ...state, published: true } as unknown as object,
            externalStatus: 'published',
          },
        })
        return {
          externalId: uri,
          externalStatus: 'published',
          externalUrl: blueskyPostUrl(uri, acc.handle) ?? undefined,
        }
      } catch (error) {
        if (error instanceof BlueskyVideoError && error.code === 'reauth') {
          throw new ReauthRequiredError(error.message)
        }
        throw error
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
          link: pinterestLinkFromText(text),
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

    case 'THREADS': {
      const kind = mediaUrls.length === 0 ? 'TEXT' : mediaUrls.length === 1 ? 'SINGLE' : 'CAROUSEL'
      type State = { kind: string; children?: string[]; containerId?: string; published?: boolean; publishAttempted?: boolean }
      let state = target.providerUploadState as State | null
      if (state?.published) {
        // The container was already published in an earlier attempt; never
        // publish it again.
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'failed' } })
        throw new ThreadsError('Threads already published this container. Verify it on Threads before retrying.', { status: 422, data: {} })
      }
      if (state?.publishAttempted) {
        // A publish request may have reached Threads. The provider offers no
        // way to prove that it did not, so never send a second one.
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'failed' } })
        throw new ThreadsError(
          '[UNCERTAIN] A Threads publish was already attempted for this container. Verify it on Threads before retrying.',
          { status: 422, data: {} },
        )
      }
      if (!state || state.kind !== kind) {
        if (kind === 'TEXT') {
          const containerId = await createThreadsContainer({
            userId: acc.externalId, accessToken, kind: 'TEXT', text,
            replyControl: target.threadsReplyControl ?? undefined,
            topicTag: target.threadsTopicTag ?? undefined,
          })
          state = { kind, containerId }
        } else if (kind === 'SINGLE') {
          const isVideo = (mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])) === 'video'
          const containerId = await createThreadsContainer({
            userId: acc.externalId, accessToken,
            kind: isVideo ? 'VIDEO' : 'IMAGE',
            ...(isVideo ? { videoUrl: mediaUrls[0] } : { imageUrl: mediaUrls[0] }),
            text,
            replyControl: target.threadsReplyControl ?? undefined,
            topicTag: target.threadsTopicTag ?? undefined,
          })
          state = { kind, containerId }
        } else {
          const children: string[] = []
          for (const [index, url] of mediaUrls.entries()) {
            const isVideo = (mediaTypes?.[index] ?? detectMediaType(url)) === 'video'
            children.push(await createThreadsContainer({
              userId: acc.externalId, accessToken,
              kind: isVideo ? 'VIDEO' : 'IMAGE',
              ...(isVideo ? { videoUrl: url } : { imageUrl: url }),
              isCarouselItem: true,
            }))
          }
          const containerId = await createThreadsContainer({
            userId: acc.externalId, accessToken, kind: 'TEXT', children, text,
            replyControl: target.threadsReplyControl ?? undefined,
            topicTag: target.threadsTopicTag ?? undefined,
          })
          state = { kind, children, containerId }
        }
        await prisma.postTarget.updateMany({
          where: { id: target.id },
          data: {
            providerContainerId: state.containerId,
            providerUploadState: state as unknown as object,
            externalStatus: 'processing',
          },
        })
      }

      const containerId = String(state.containerId)
      const status = await waitForThreadsContainer({ accessToken, containerId })
      if (status.status === 'ERROR' || status.status === 'EXPIRED') {
        await prisma.postTarget.updateMany({
          where: { id: target.id },
          data: { providerContainerId: null, providerUploadState: null as unknown as object, externalStatus: 'failed' },
        })
        throw new ThreadsError(
          `Threads could not process this post${status.errorMessage ? `: ${status.errorMessage.slice(0, 160)}` : '.'} Retry with supported media.`,
          { status: 422, data: {} },
        )
      }
      if (status.status === 'PUBLISHED') {
        // The provider already published this container, but this attempt has
        // no publication id. Never publish it a second time.
        await prisma.postTarget.updateMany({
          where: { id: target.id },
          data: {
            providerUploadState: { ...state, published: true } as unknown as object,
            externalStatus: 'failed',
          },
        })
        throw new ThreadsError(
          '[UNCERTAIN] Threads reports this container as already published. Verify it on Threads before retrying.',
          { status: 422, data: {} },
        )
      }
      if (status.status !== 'FINISHED') {
        await prisma.postTarget.updateMany({ where: { id: target.id }, data: { externalStatus: 'processing' } })
        throw new ThreadsError(
          'Threads is still processing this post. It will be retried automatically; the container is reused.',
          { status: 422, data: {} },
        )
      }

      // Write-ahead: record that a publish request is about to be sent, so a
      // crash or network failure can never trigger a duplicate publication.
      state = { ...state, publishAttempted: true }
      await prisma.postTarget.updateMany({
        where: { id: target.id },
        data: { providerUploadState: state as unknown as object },
      })
      let publishedId: string
      try {
        publishedId = await dispatch(() => publishThreadsContainer({ userId: acc.externalId, accessToken, containerId }))
      } catch (error) {
        if (!(error instanceof UnknownProviderOutcome)) {
          // A definitive rejection means Threads did not publish. Allow a
          // later retry against the same container.
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: { providerUploadState: { ...state, publishAttempted: false } as unknown as object },
          })
        }
        throw error
      }
      await prisma.postTarget.updateMany({
        where: { id: target.id },
        data: { providerUploadState: { ...state, published: true } as unknown as object, externalStatus: 'published' },
      })
      const permalink = await getThreadsPermalink(accessToken, publishedId).catch(() => null)
      return { externalId: publishedId, externalStatus: 'published', externalUrl: permalink ?? undefined }
    }

    case 'TIKTOK': {
      const delivery = target.tiktokDelivery === 'direct' ? 'direct' : 'inbox'
      let deliveredStatus: 'published' | 'inbox' | 'processing' = 'processing'
      let deliveredUrl: string | undefined
      let publishId: string
      try {
        publishId = await dispatch(async () => {
        const result = await publishTikTokVideo({
          accessToken,
          videoUrl: mediaUrls[0],
          delivery,
          creatorUsername: acc.handle,
          scope: mediaScope,
          publishId: target.providerContainerId,
          uploadUrl: target.resumableUploadUri,
          offset: target.resumableUploadOffset,
          postInfo: {
            caption: text,
            privacyLevel: String(target.tiktokPrivacy || 'SELF_ONLY'),
            disableComment: target.tiktokCommentDisabled === true,
            disableDuet: target.tiktokDuetDisabled === true,
            disableStitch: target.tiktokStitchDisabled === true,
            ...(target.tiktokCoverTimestampMs !== null && target.tiktokCoverTimestampMs !== undefined && {
              coverTimestampMs: target.tiktokCoverTimestampMs,
            }),
            brandContent: target.tiktokBrandContent === true,
            brandOrganic: target.tiktokBrandOrganic === true,
            isAigc: target.tiktokAigc === true,
          },
          onSession: async session => {
            await prisma.postTarget.updateMany({
              where: { id: target.id },
              data: {
                providerContainerId: session.publishId,
                resumableUploadUri: session.uploadUrl,
                resumableUploadOffset: session.offset,
                externalStatus: 'uploading',
              },
            })
          },
        })
        deliveredStatus = result.externalStatus
        deliveredUrl = result.externalUrl
        return result.publishId
        })
      } catch (error) {
        if (error instanceof TikTokError && error.code === 'tiktok_publish_failed') {
          await prisma.postTarget.updateMany({
            where: { id: target.id },
            data: {
              providerContainerId: null,
              resumableUploadUri: null,
              resumableUploadOffset: null,
              externalStatus: 'failed',
            },
          })
        }
        throw error
      }
      return { externalId: publishId, externalStatus: deliveredStatus, externalUrl: deliveredUrl }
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
