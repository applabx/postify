import { prisma } from './prisma'
import { decryptSecret } from './secrets'
import { getYouTubeVideoState } from './youtube'
import { getFacebookReelStatus, getInstagramContainerStatus } from './oauth/meta'
import { getTikTokPublishStatus, tiktokVideoUrl } from './oauth/tiktok'
import { getLinkedInVideoStatus } from './oauth/linkedin'
import { getThreadsContainerStatus } from './oauth/threads'
import { isOpenClawManagedSubmission } from './openclaw-managed'
import {
  blueskyJobBlob,
  blueskyJobFailed,
  blueskyJobFailureMessage,
  getBlueskyVideoJob,
} from './oauth/bluesky'

/**
 * Lightweight status refresh for delivered-but-not-final assets.
 *
 * - YouTube: a video uploaded while processing was still running is stored as
 *   SUCCESS with externalStatus=processing. Refresh reads videos.list and
 *   replaces the status with the visibility YouTube now reports (or 'failed').
 * - Instagram: a Reels container that outlived the dispatch polling window is
 *   stored on a FAILED target with externalStatus=processing. Refresh reads the
 *   container status; when it is FINISHED it reopens exactly one target and
 *   publishes the existing container. A publish that may already have reached
 *   Instagram is never repeated. Refresh never uploads media.
 *
 * Bounded to recently touched targets and a small batch, invoked by the
 * existing Bull worker on a slow repeatable schedule.
 */
const STALE_AFTER_MS = 6 * 60 * 60 * 1000

export async function refreshDeliveredStatuses(options: { limit?: number; now?: number } = {}): Promise<{
  checked: number
  refreshed: number
}> {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 50)
  const now = options.now ?? Date.now()
  const targets = await prisma.postTarget.findMany({
    where: {
      post: { updatedAt: { gte: new Date(now - STALE_AFTER_MS) } },
      OR: [
        {
          status: 'SUCCESS',
          externalStatus: 'processing',
          socialAccount: { platform: 'YOUTUBE' },
          externalPostId: { not: null },
        },
        {
          status: 'FAILED',
          externalStatus: 'processing',
          providerContainerId: { not: null },
          socialAccount: { platform: 'INSTAGRAM' },
        },
        {
          status: 'SUCCESS',
          externalStatus: 'processing',
          externalPostId: { not: null },
          socialAccount: { platform: 'FACEBOOK' },
        },
        {
          status: 'SUCCESS',
          externalStatus: { in: ['processing', 'inbox'] },
          externalPostId: { not: null },
          socialAccount: { platform: 'TIKTOK' },
        },
        {
          status: 'FAILED',
          externalStatus: 'processing',
          providerContainerId: { not: null },
          socialAccount: { platform: 'LINKEDIN' },
        },
        {
          status: 'FAILED',
          externalStatus: 'processing',
          providerContainerId: { not: null },
          socialAccount: { platform: 'THREADS' },
        },
        {
          status: 'FAILED',
          externalStatus: 'processing',
          providerContainerId: { not: null },
          socialAccount: { platform: 'BLUESKY' },
        },
      ],
    },
    select: {
      id: true,
      postId: true,
      status: true,
      externalPostId: true,
      providerContainerId: true,
      providerUploadState: true,
      tiktokDelivery: true,
      post: { select: { submissionKey: true } },
      socialAccount: { select: { platform: true, accessToken: true, pageToken: true, handle: true } },
    },
    orderBy: { post: { updatedAt: 'asc' } },
    take: limit,
  })

  let refreshed = 0
  for (const target of targets) {
    // OpenClaw-managed executions are owned by OpenClaw's approval ledger;
    // Postify's worker never continues or re-dispatches their targets.
    if (isOpenClawManagedSubmission(target.post?.submissionKey)) continue
    try {
      if (target.socialAccount.platform === 'YOUTUBE' && target.externalPostId) {
        const token = decryptSecret(target.socialAccount.accessToken)
        const state = await getYouTubeVideoState(token, target.externalPostId)
        if (state.uploadStatus === 'failed' || state.uploadStatus === 'rejected' ||
            state.processingStatus === 'failed' || state.failureReason || state.rejectionReason) {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: { externalStatus: 'failed' },
          })
          refreshed++
        } else if (state.processingStatus === 'succeeded' && state.privacyStatus !== 'processing') {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: { externalStatus: state.privacyStatus },
          })
          refreshed++
        }
        continue
      }

      if (target.socialAccount.platform === 'THREADS' && target.providerContainerId) {
        const token = decryptSecret(target.socialAccount.accessToken)
        const status = await getThreadsContainerStatus(token, target.providerContainerId)
        const uploadState = target.providerUploadState as { published?: boolean; publishAttempted?: boolean } | null
        if (uploadState?.published || uploadState?.publishAttempted) {
          // A publish may already have reached Threads; never publish again.
          continue
        }
        if (status.status === 'FINISHED') {
          const reopened = await prisma.postTarget.updateMany({
            where: { id: target.id, status: 'FAILED', externalStatus: 'processing' },
            data: { status: 'PENDING', errorMessage: null, publishedAt: null },
          })
          if (reopened.count) {
            await prisma.post.update({ where: { id: target.postId }, data: { status: 'PUBLISHING' } })
            const { publishPost } = await import('./publisher')
            await publishPost(target.postId)
            refreshed++
          }
        } else if (status.status === 'ERROR' || status.status === 'EXPIRED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: {
              externalStatus: 'failed',
              providerContainerId: null,
              providerUploadState: null as unknown as object,
              errorMessage: `Threads could not process this post${status.errorMessage ? `: ${status.errorMessage.slice(0, 160)}` : '.'}`,
            },
          })
          refreshed++
        }
        continue
      }

      if (target.socialAccount.platform === 'BLUESKY' && target.providerContainerId) {
        const uploadState = target.providerUploadState as {
          kind?: string
          published?: boolean
          publishAttempted?: boolean
        } | null
        if (!uploadState || uploadState.kind !== 'video') continue
        if (uploadState.published || uploadState.publishAttempted) {
          // A publish may already have reached Bluesky; never publish again.
          continue
        }
        const token = decryptSecret(target.socialAccount.accessToken)
        const job = await getBlueskyVideoJob(token, target.providerContainerId)
        if (blueskyJobFailed(job)) {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: {
              externalStatus: 'failed',
              providerContainerId: null,
              providerUploadState: null as unknown as object,
              errorMessage: blueskyJobFailureMessage(job),
            },
          })
          refreshed++
        } else if (blueskyJobBlob(job)) {
          const reopened = await prisma.postTarget.updateMany({
            where: { id: target.id, status: 'FAILED', externalStatus: 'processing' },
            data: { status: 'PENDING', errorMessage: null, publishedAt: null },
          })
          if (reopened.count) {
            await prisma.post.update({ where: { id: target.postId }, data: { status: 'PUBLISHING' } })
            const { publishPost } = await import('./publisher')
            await publishPost(target.postId)
            refreshed++
          }
        }
        continue
      }

      if (target.socialAccount.platform === 'LINKEDIN' && target.providerContainerId) {
        const token = decryptSecret(target.socialAccount.accessToken)
        const status = await getLinkedInVideoStatus(token, target.providerContainerId)
        if (status.status === 'AVAILABLE') {
          // Continue publication exactly once: only a FAILED processing target
          // with no post id can be reopened, and the conditional update is the
          // fence against a concurrent refresh or dispatch.
          const reopened = await prisma.postTarget.updateMany({
            where: { id: target.id, status: 'FAILED', externalStatus: 'processing' },
            data: { status: 'PENDING', errorMessage: null, publishedAt: null },
          })
          if (reopened.count) {
            await prisma.post.update({
              where: { id: target.postId },
              data: { status: 'PUBLISHING' },
            })
            const { publishPost } = await import('./publisher')
            await publishPost(target.postId)
            refreshed++
          }
        } else if (status.status === 'PROCESSING_FAILED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: {
              externalStatus: 'failed',
              providerContainerId: null,
              providerUploadState: null as unknown as object,
              errorMessage: `LinkedIn could not process the video${status.processingFailureReason ? `: ${status.processingFailureReason.slice(0, 160)}` : '.'}`,
            },
          })
          refreshed++
        }
        continue
      }

      if (target.socialAccount.platform === 'TIKTOK' && target.externalPostId) {
        const token = decryptSecret(target.socialAccount.accessToken)
        const status = await getTikTokPublishStatus(token, target.externalPostId)
        let next: string | null = null
        if (status.status === 'PUBLISH_COMPLETE') next = 'published'
        else if (status.status === 'SEND_TO_USER_INBOX') next = 'inbox'
        else if (status.status === 'FAILED') next = 'failed'
        if (next) {
          const url = next === 'published'
            ? tiktokVideoUrl(target.socialAccount.handle, status.publicPostIds[0])
            : null
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: { in: ['processing', 'inbox'] } },
            data: { externalStatus: next, ...(url && { externalUrl: url }) },
          })
          refreshed++
        }
        continue
      }

      if (target.socialAccount.platform === 'FACEBOOK' && target.externalPostId) {
        const token = decryptSecret(target.socialAccount.pageToken || target.socialAccount.accessToken)
        const status = await getFacebookReelStatus({ videoId: target.externalPostId, pageAccessToken: token })
        const failed = status.processingError || status.videoStatus === 'error'
        const ready = status.videoStatus === 'ready' ||
          (status.uploadingStatus === 'complete' && status.processingStatus === 'complete' && status.publishingStatus === 'complete')
        if (failed || ready) {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: { externalStatus: failed ? 'failed' : 'published' },
          })
          refreshed++
        }
        continue
      }

      if (target.socialAccount.platform === 'INSTAGRAM' && target.providerContainerId) {
        const token = decryptSecret(target.socialAccount.pageToken || target.socialAccount.accessToken)
        const status = await getInstagramContainerStatus({
          containerId: target.providerContainerId,
          pageAccessToken: token,
        })
        const reelState = target.providerUploadState as { kind?: string; publishAttempted?: boolean } | null
        if (reelState?.publishAttempted) {
          // A media_publish may already have reached Instagram. Never retry it.
          if (status === 'FINISHED' || status === 'PUBLISHED') {
            await prisma.postTarget.updateMany({
              where: { id: target.id, externalStatus: 'processing' },
              data: {
                externalStatus: 'failed',
                errorMessage: '[UNCERTAIN] A Reel publish was already attempted. Verify it on Instagram before retrying.',
              },
            })
            refreshed++
          }
          continue
        }
        if (status === 'FINISHED') {
          // Processing finished after the dispatch budget: continue publication
          // exactly once, reusing the existing container.
          const reopened = await prisma.postTarget.updateMany({
            where: { id: target.id, status: 'FAILED', externalStatus: 'processing' },
            data: { status: 'PENDING', errorMessage: null, publishedAt: null },
          })
          if (reopened.count) {
            await prisma.post.update({ where: { id: target.postId }, data: { status: 'PUBLISHING' } })
            const { publishPost } = await import('./publisher')
            await publishPost(target.postId)
            refreshed++
          }
        } else if (status === 'PUBLISHED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: {
              externalStatus: 'failed',
              errorMessage: '[UNCERTAIN] Instagram reports this Reel container as already published. Verify it on Instagram before retrying.',
            },
          })
          refreshed++
        } else if (status === 'ERROR' || status === 'EXPIRED') {
          await prisma.postTarget.updateMany({
            where: { id: target.id, externalStatus: 'processing' },
            data: {
              externalStatus: 'failed',
              providerContainerId: null,
              providerUploadState: null as unknown as object,
              errorMessage: status === 'EXPIRED'
                ? 'Instagram expired the Reel container. Retry to create a new container.'
                : 'Instagram could not process this Reel. Retry with a supported video.',
            },
          })
          refreshed++
        }
      }
    } catch {
      // Provider unreachable or token expired: leave the state for the next tick.
    }
  }
  return { checked: targets.length, refreshed }
}
