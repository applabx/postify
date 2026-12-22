import { prisma } from './prisma'
import { publishPost } from './publisher'
import { safeError } from './safe-error'
import { recoverInterruptedPost } from './target-fencing'
import { isOpenClawManagedSubmission } from './openclaw-managed'

const STUCK_PUBLISH_TIMEOUT_MS = 30 * 60 * 1000

export async function reconcileInterruptedPublications(): Promise<void> {
  const cutoff = new Date(Date.now() - STUCK_PUBLISH_TIMEOUT_MS)
  let afterId: string | undefined
  for (;;) {
    const posts = await prisma.post.findMany({
      where: { status: 'PUBLISHING', updatedAt: { lt: cutoff }, ...(afterId && { id: { gt: afterId } }) },
      select: { id: true, scheduledAt: true, scheduleRevision: true, submissionKey: true },
      orderBy: { id: 'asc' },
      take: 100,
    })
    if (posts.length === 0) return

    for (const post of posts) {
      // OpenClaw-managed publications are never recovered or re-dispatched by
      // Postify's worker loop; OpenClaw reconciles uncertain executions with
      // the owner before any new signed execution is issued.
      if (isOpenClawManagedSubmission(post.submissionKey)) continue
      try {
        if (await recoverInterruptedPost(post.id, cutoff)) {
          await publishPost(post.id, { expectedScheduleRevision: post.scheduledAt ? post.scheduleRevision : undefined })
        }
      } catch (error) {
        console.error(`[Publisher] Could not recover post ${post.id}:`, safeError(error))
      }
    }
    afterId = posts[posts.length - 1].id
  }
}
