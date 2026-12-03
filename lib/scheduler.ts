import Bull from 'bull'
import { prisma } from './prisma'
import { publishPost } from './publisher'
import { safeCaptureException, safeCaptureMessage } from './sentry'
import './env'  // startup env validation (runs on import)
import { safeError } from './safe-error'
import { refreshExpiringTokens } from './token-refresh'
import { markUncertain } from './publishing-outcome'

// ─── Queue setup ─────────────────────────────────────────────────────────────
let publishQueue: Bull.Queue | null = null

function initQueue(): Bull.Queue {
  const queue = new Bull('postify:publish', {
    redis: process.env.REDIS_URL || 'redis://localhost:6379',
    // A multi-platform publish can take longer than Bull's default 30s job
    // lock (image uploads, slow platform APIs). With the default lock, the
    // stalled-job checker re-processes a still-running job -> duplicate
    // publishes. 5 minutes comfortably covers a full multi-platform run
    // while still surfacing genuinely hung jobs.
    settings: { lockDuration: 300000 },
    defaultJobOptions: {
      // 5 attempts × exponential backoff 5s/10s/20s/40s/80s covers short
      // PostgreSQL/Redis restarts (transient DB errors during the outage
      // window would otherwise exhaust 3 attempts and strand PENDING
      // targets until a manual queue retry).
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  })

  return queue
}

// ─── Processing mode ─────────────────────────────────────────────────────────
// PUBLISH_WORKER env selects who registers the Bull processor:
//   'true'  → this process is a dedicated worker (always processes)
//   'false' → this process never processes (web in a split deployment)
//   unset   → legacy single-process mode: the web process processes (backwards
//             compatible with existing deployments)
export function queueShouldProcessLocally(): boolean {
  return process.env.PUBLISH_WORKER !== 'true' && process.env.PUBLISH_WORKER !== 'false'
}

// Registers the publish processor + queue event handlers. Called exactly once
// by the process that owns processing (worker entry or web instrumentation).
export function registerPublishProcessor(queue: Bull.Queue): void {
  // ─── Process jobs ─────────────────────────────────────────────────────
  queue.process(async (job) => {
    const { postId, revision } = job.data as { postId: string; revision?: number }
    if (!TOKEN_REFRESH_JOB || job.name === 'publish') {
      // fine
    }
    if (revision !== undefined) {
      // Atomic gate: only the current revision of a still-SCHEDULED, due post
      // may dispatch. A cancelled/rescheduled/duplicate job is rejected here,
      // before any provider call.
      const claimed = await prisma.post.updateMany({
        where: {
          id: postId,
          status: 'SCHEDULED',
          scheduleRevision: revision,
          scheduledAt: { lte: new Date(Date.now() + 60_000) },
        },
        data: { status: 'PUBLISHING' },
      })
      if (claimed.count === 0) {
        console.log(`[Scheduler] Obsolete job ignored for post ${postId} (revision ${revision})`)
        return { skipped: true }
      }
    }
    console.log(`[Scheduler] Publishing post ${postId}`)
    const result = await publishPost(postId)
    console.log(`[Scheduler] Done: ${result.successCount}/${result.totalTargets} succeeded`)
    return result
  })

  // ─── Daily token refresh (replaces the external cron) ──────────────────
  // Coolify has no scheduled task for this deployment and no host cron exists,
  // so platform tokens (X, Bluesky, Meta, Pinterest) were never refreshed.
  // A Bull repeatable job keeps it inside the existing queue infrastructure.
  registerTokenRefreshSchedule(queue)

  // ─── Event handlers ───────────────────────────────────────────────────
  queue.on('completed', (job, result) => {
    console.log(`[Queue] Job ${job.id} completed`, result)
  })

  queue.on('failed', (job, err) => {
    console.error(`[Queue] Job ${job.id} failed:`, safeError(err))
    safeCaptureException(err, { phase: 'queue-job-failed', jobId: String(job.id) })
  })

  queue.on('stalled', (job) => {
    console.warn(`[Queue] Job ${job.id} stalled`)
    safeCaptureMessage('Queue job stalled', 'warning', { phase: 'queue-job-stalled', jobId: String(job.id) })
  })
}

export const TOKEN_REFRESH_JOB = 'token-refresh'

/** Registers the daily token-refresh repeatable job and its processor. */
export async function registerTokenRefreshSchedule(queue: Bull.Queue): Promise<void> {
  queue.process(TOKEN_REFRESH_JOB, async () => {
    console.log('[Scheduler] Daily token refresh starting')
    await refreshExpiringTokens()
    console.log('[Scheduler] Daily token refresh finished')
    return { refreshedAt: new Date().toISOString() }
  })

  try {
    await queue.add(
      TOKEN_REFRESH_JOB,
      {},
      {
        repeat: { cron: '0 3 * * *' }, // container TZ (UTC)
        jobId: 'postify-token-refresh-daily',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 50,
      }
    )
    console.log('[Scheduler] Token refresh scheduled daily at 03:00')
  } catch (err) {
    console.error('[Scheduler] Could not schedule token refresh:', safeError(err))
  }
}

export function getPublishQueue(): Bull.Queue {
  if (!publishQueue) {
    publishQueue = initQueue()
  }
  return publishQueue
}

// ─── Scheduled-job reconciliation ────────────────────────────────────────────
// Recreates BullMQ jobs for SCHEDULED posts that are missing from Redis.
// Recovers posts stuck in PUBLISHING state for more than 30 minutes.
// Safe to run on every startup: uses deterministic jobIds (post:<postId>),
// so duplicate jobs are never created.
//
// NOTE: invoked explicitly from instrumentation.ts at server startup.
// Must NOT run as a module-load side effect — the route handlers import this
// module dynamically, and a fire-and-forget reconciliation there races with
// the route's own scheduledJob.create() (causing P2002 / HTTP 500).

const STUCK_PUBLISH_TIMEOUT_MS = 30 * 60 * 1000

export async function reconcileScheduledJobs(): Promise<void> {
  // Re-enqueue scheduled posts whose Redis job vanished (restart, Redis loss).
  try {
    const recovered = await (await import('./schedule-recovery')).recoverMissingScheduledJobs()
    if (recovered.enqueued > 0) console.log(`[Scheduler] Re-enqueued ${recovered.enqueued} scheduled posts with missing jobs`)
  } catch (err) {
    console.error('[Scheduler] schedule recovery failed:', safeError(err))
  }
  const queue = getPublishQueue()
  const now = new Date()

  try {
    const posts = await prisma.post.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledAt: { gt: now },
      },
      include: { scheduledJob: true },
    })

    console.log(`[Scheduler] Reconciliation: found ${posts.length} future scheduled posts`)

    let recovered = 0
    let skipped = 0
    let failed = 0

    for (const post of posts) {
      try {
        const scheduledJob = post.scheduledJob
        const existingJobId = scheduledJob?.bullJobId
        if (existingJobId) {
          const existingJob = await queue.getJob(existingJobId)
          if (existingJob) {
            skipped++
            continue
          }
        }

        // Recreate the Bull job (deterministic jobId prevents duplicates)
        const jobId = await schedulePost(post.id, post.scheduledAt!)

        // If the ScheduledJob DB row is missing (edge case), create it
        if (!scheduledJob) {
          await prisma.scheduledJob.create({
            data: {
              postId: post.id,
              userId: post.userId,
              bullJobId: jobId,
              runAt: post.scheduledAt!,
            },
          })
        }
        recovered++
      } catch (err) {
        failed++
        console.error(`[Scheduler] Reconciliation failed for post ${post.id}:`, safeError(err))
      }
    }

    console.log(
      `[Scheduler] Reconciliation done: ${recovered} recovered, ${skipped} skipped, ${failed} failed`
    )

    // ─── Recover stuck PUBLISHING posts ────────────────────────────────────
    const stuckThreshold = new Date(Date.now() - STUCK_PUBLISH_TIMEOUT_MS)
    const stuckPosts = await prisma.post.findMany({
      where: {
        status: 'PUBLISHING',
        updatedAt: { lt: stuckThreshold },
      },
      include: {
        targets: {
          where: { status: { in: ['PENDING', 'PUBLISHING'] } },
        },
      },
    })

    for (const post of stuckPosts) {
      try {
        // Mark stuck PENDING/PUBLISHING targets as FAILED. PUBLISHING targets
        // mean the platform call may already have succeeded (crash between
        // claim and finalize) — never auto-republish them; require manual
        // verification. PENDING targets never started, so they are simply
        // failed.
        for (const target of post.targets) {
          const interrupted = target.status === 'PUBLISHING'
          await prisma.postTarget.update({
            where: { id: target.id },
            data: {
              status: 'FAILED',
              errorMessage: interrupted
                ? markUncertain(
                    'Publish interrupted — the platform may have received this post. Verify on the platform before retrying.'
                  )
                : 'Publish timed out — container may have restarted',
            },
          })
        }

        // Update post status: PARTIAL if some targets succeeded, FAILED otherwise
        const successCount = await prisma.postTarget.count({
          where: { postId: post.id, status: 'SUCCESS' },
        })
        const finalStatus = successCount > 0 ? 'PARTIAL' : 'FAILED'
        await prisma.post.update({
          where: { id: post.id },
          data: { status: finalStatus },
        })

        console.log(`[Scheduler] Recovered stuck PUBLISHING post ${post.id} → ${finalStatus} (${successCount} succeeded)`)
      } catch (err) {
        console.error(`[Scheduler] Failed to recover stuck post ${post.id}:`, safeError(err))
      }
    }

    if (stuckPosts.length > 0) {
      console.log(`[Scheduler] Recovered ${stuckPosts.length} stuck PUBLISHING posts`)
    }
  } catch (err) {
    // Redis or DB unavailable — log and continue without crashing the app
    console.error('[Scheduler] Reconciliation skipped (Redis or DB unavailable):', safeError(err))
  }
}

// NOTE: queue initialization and reconciliation are invoked explicitly from
// instrumentation.ts at server startup. Do NOT re-add a module-load side
// effect here — it races with the dynamic import in the route handlers.

// ─── Schedule a post ─────────────────────────────────────────────────────────
export async function schedulePost(postId: string, runAt: Date, revision = 0): Promise<string> {
  const queue = getPublishQueue()
  const delay = Math.max(0, runAt.getTime() - Date.now())

  // Revision-aware job identity: a cancelled/rescheduled post gets a new
  // revision, so the old job can never be mistaken for the current one.
  const job = await queue.add(
    { postId, revision },
    { delay, jobId: `post:${postId}:${revision}` }
  )

  return String(job.id)
}

// ─── Cancel a scheduled post ─────────────────────────────────────────────────
export async function cancelScheduledPost(bullJobId: string): Promise<void> {
  const queue = getPublishQueue()
  const job = await queue.getJob(bullJobId)
  if (job) await job.remove()
}
