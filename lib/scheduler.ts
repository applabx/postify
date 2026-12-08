import Bull from 'bull'
import { prisma } from './prisma'
import { publishPost } from './publisher'
import { safeCaptureException, safeCaptureMessage } from './sentry'
import './env'  // startup env validation (runs on import)
import { safeError } from './safe-error'
import { refreshExpiringTokens } from './token-refresh'
import { claimDueScheduledPost } from './schedule-fence'

// ─── Queue setup ─────────────────────────────────────────────────────────────
let publishQueue: Bull.Queue | null = null

export function createPublishQueue(name = 'postify:publish'): Bull.Queue {
  return new Bull(name, {
    redis: process.env.REDIS_URL || 'redis://localhost:6379',
    // A multi-platform publish can take longer than Bull's default 30s job
    // lock (image uploads, slow platform APIs). With the default lock, the
    // stalled-job checker re-processes a still-running job -> duplicate
    // publishes. 5 minutes comfortably covers a full multi-platform run
    // while still surfacing genuinely hung jobs.
    settings: {
      lockDuration: 300000,
      backoffStrategies: {
        [SCHEDULE_BACKOFF]: (attempts, err) => err instanceof EarlyScheduledJob
          ? err.delay
          : 5000 * (2 ** (attempts - 1)),
      },
    },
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
  queue.process((job) => dispatchScheduledJob(queue, job))

  queue.process('schedule-recovery', async () => {
    await reconcileScheduledJobs(queue)
    await queue.client.set(queue.toKey('schedule-recovery:last'), JSON.stringify({
      completedAt: new Date().toISOString(),
      commit: process.env.SOURCE_COMMIT ?? null,
    }), 'EX', 900)
  })
  const requestRecovery = () => {
    void queue.add('schedule-recovery', {}, {
      jobId: 'postify-schedule-recovery',
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    }).catch((err) => console.error('[Scheduler] Could not queue recovery:', safeError(err)))
  }
  // An owner-side timer restores the recovery job after Redis data loss.
  // Recovery itself stays on Bull so shutdown drains it like any other job.
  requestRecovery()
  // During a rolling deploy the previous consumer can take the first job
  // before it has drained, including when it lacks this named handler.
  const startupRetry = setTimeout(requestRecovery, 30_000)
  startupRetry.unref()
  const recoveryTimer = setInterval(requestRecovery, 5 * 60 * 1000)
  recoveryTimer.unref()
  queue.once('close', () => {
    clearTimeout(startupRetry)
    clearInterval(recoveryTimer)
  })

  // ─── Daily token refresh (replaces the external cron) ──────────────────
  // Coolify has no scheduled task for this deployment and no host cron exists,
  // so platform tokens (X, Bluesky, Meta, Pinterest) were never refreshed.
  // A Bull repeatable job keeps it inside the existing queue infrastructure.
  void registerTokenRefreshSchedule(queue)
  void registerStatusRefreshSchedule(queue)

  // ─── Event handlers ───────────────────────────────────────────────────
  queue.on('completed', (job, result) => {
    console.log(`[Queue] Job ${job.id} completed`, result)
  })

  queue.on('failed', (job, err) => {
    if (err instanceof EarlyScheduledJob) return
    console.error(`[Queue] Job ${job.id} failed:`, safeError(err))
    safeCaptureException(err, { phase: 'queue-job-failed', jobId: String(job.id) })
  })

  queue.on('stalled', (job) => {
    console.warn(`[Queue] Job ${job.id} stalled`)
    safeCaptureMessage('Queue job stalled', 'warning', { phase: 'queue-job-stalled', jobId: String(job.id) })
  })
}

export const STATUS_REFRESH_JOB = 'status-refresh'

/** Slow repeatable status refresh for delivered-but-not-final assets.
 * It never uploads media. It may continue a target exactly once when the
 * provider asset is conclusively ready and no publish was attempted. */
export async function registerStatusRefreshSchedule(queue: Bull.Queue): Promise<void> {
  queue.process(STATUS_REFRESH_JOB, async () => {
    const { refreshDeliveredStatuses } = await import('@/lib/status-refresh')
    const result = await refreshDeliveredStatuses()
    const refreshedAt = new Date().toISOString()
    // Durable receipt so /api/health can prove the background job runs.
    try {
      await queue.client.set(
        queue.toKey('status-refresh:last'),
        JSON.stringify({
          completedAt: refreshedAt,
          checked: result.checked,
          refreshed: result.refreshed,
          commit: process.env.SOURCE_COMMIT || null,
        }),
        'EX', 7 * 24 * 3600,
      )
    } catch {
      // Observability must never fail the refresh itself.
    }
    return { ...result, refreshedAt }
  })
  try {
    await queue.add(
      STATUS_REFRESH_JOB,
      {},
      {
        repeat: { cron: '*/10 * * * *' },
        jobId: 'postify-status-refresh',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    )
    console.log('[Scheduler] Processing status refresh scheduled every 10 minutes')
  } catch (err) {
    console.error('[Scheduler] Could not schedule status refresh:', safeError(err))
  }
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
    publishQueue = createPublishQueue()
  }
  return publishQueue
}

const SCHEDULE_BACKOFF = 'postify-schedule'
class EarlyScheduledJob extends Error {
  constructor(readonly delay: number) {
    super('Scheduled job arrived before its due time')
  }
}

type Schedule = { id: string; userId: string; scheduledAt: Date; scheduleRevision: number }
type ScheduleCandidate = Schedule & { scheduledJob?: { bullJobId: string | null; runAt: Date } | null }

export async function dispatchScheduledJob(queue: Bull.Queue, job: Bull.Job) {
  const { postId, revision } = job.data ?? {}
  if (typeof postId !== 'string') return { skipped: true }

  // Pre-revision Bull jobs represent revision zero only. The identity check
  // excludes any old or malformed job whose revision cannot be determined.
  const scheduledRevision = revision === undefined && job.id === `post:${postId}` ? 0 : revision
  if (typeof scheduledRevision !== 'number' || !Number.isSafeInteger(scheduledRevision) || scheduledRevision < 0) {
    return { skipped: true }
  }

  const now = new Date()
  const claimed = await claimDueScheduledPost(postId, scheduledRevision, now)
  if (!claimed) {
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: { id: true, userId: true, scheduledAt: true, scheduleRevision: true, status: true },
    })
    if (!post?.scheduledAt || post.scheduleRevision !== scheduledRevision) return { skipped: true }

    if (post.status === 'SCHEDULED') {
      const remaining = post.scheduledAt.getTime() - now.getTime()
      if (remaining <= 0) return { skipped: true }

      if (typeof job.opts.backoff === 'object' && job.opts.backoff.type === SCHEDULE_BACKOFF) {
        throw new EarlyScheduledJob(remaining)
      }

      // Earlier releases used exponential retries that could expire well
      // before the due time. Replace an early legacy job with a delayed job.
      await queueScheduledPost(
        { ...post, scheduledAt: post.scheduledAt },
        queue,
        `post:${post.id}:${post.scheduleRevision}:at:${post.scheduledAt.getTime()}`,
      )
      return { deferred: true }
    }

    // Bull retries can resume after the parent claim but before any target
    // claim. Target attempt fencing prevents replay of started targets.
    if (post.status !== 'PUBLISHING' || post.scheduledAt > now) return { skipped: true }
  }

  return publishPost(postId, { expectedScheduleRevision: scheduledRevision })
}

export async function reconcileScheduledJobs(queue: Bull.Queue = getPublishQueue()): Promise<void> {
  const failures: unknown[] = []
  try {
    const recovered = await (await import('./schedule-recovery')).recoverMissingScheduledJobs(50, queue)
    if (recovered.enqueued > 0) {
      console.log(`[Scheduler] Re-enqueued ${recovered.enqueued} scheduled posts with missing jobs`)
    }
  } catch (err) {
    failures.push(err)
    console.error('[Scheduler] Schedule recovery failed:', safeError(err))
  }

  try {
    await (await import('./publisher-recovery')).reconcileInterruptedPublications()
  } catch (err) {
    failures.push(err)
    console.error('[Scheduler] Interrupted publication recovery failed:', safeError(err))
  }
  if (failures.length) throw new AggregateError(failures, 'Schedule recovery did not complete')
}

function scheduleJobId(postId: string, revision: number): string {
  return `post:${postId}:${revision}`
}

export async function schedulePost(
  postId: string,
  runAt: Date,
  revision = 0,
  queue: Bull.Queue = getPublishQueue(),
  baseId = scheduleJobId(postId, revision),
): Promise<string> {
  // Bull retains completed and failed job IDs. Use deterministic successor IDs
  // without deleting a job another recovery process might already have re-added.
  let id = baseId
  for (let attempt = 1; ; attempt++) {
    const existing = await queue.getJob(id)
    if (!existing) break
    if (await isRunnable(existing)) return id
    id = `${baseId}:recovery:${attempt}`
  }

  const job = await queue.add({ postId, revision }, {
    delay: Math.max(0, runAt.getTime() - Date.now()),
    jobId: id,
    backoff: { type: SCHEDULE_BACKOFF },
  })
  return String(job.id)
}

async function isRunnable(job: Bull.Job): Promise<boolean> {
  const state = await job.getState()
  return state === 'active' || state === 'delayed' || state === 'waiting' || state === 'paused'
}

export async function hasLiveScheduledJob(post: ScheduleCandidate, queue: Bull.Queue): Promise<boolean> {
  const row = post.scheduledJob
  if (!row?.bullJobId || row.runAt.getTime() !== post.scheduledAt.getTime()) return false
  const job = await queue.getJob(row.bullJobId)
  if (!job || job.data.postId !== post.id) return false
  const legacy = post.scheduleRevision === 0 && job.id === `post:${post.id}` && job.data.revision === undefined
  return (legacy || job.data.revision === post.scheduleRevision) && await isRunnable(job)
}

export async function queueScheduledPost(
  post: Schedule,
  queue: Bull.Queue = getPublishQueue(),
  baseId?: string,
): Promise<string | null> {
  const bullJobId = await schedulePost(post.id, post.scheduledAt, post.scheduleRevision, queue, baseId)
  return prisma.$transaction(async (tx) => {
    // Lock the parent only during the metadata write. Concurrent edits and
    // cancellation use the same parent row, so a stale Redis enqueue cannot
    // replace the new revision's metadata or resurrect a cancelled schedule.
    const [current] = await tx.$queryRaw<{ scheduledAt: Date | null }[]>`
      SELECT "scheduledAt" FROM "Post"
      WHERE id = ${post.id} AND "userId" = ${post.userId} AND status = 'SCHEDULED'
        AND "scheduleRevision" = ${post.scheduleRevision}
      FOR UPDATE
    `
    if (current?.scheduledAt?.getTime() !== post.scheduledAt.getTime()) return null
    await tx.scheduledJob.upsert({
      where: { postId: post.id },
      update: { runAt: post.scheduledAt, bullJobId },
      create: { postId: post.id, userId: post.userId, runAt: post.scheduledAt, bullJobId },
    })
    return bullJobId
  })
}

// ─── Cancel a scheduled post ─────────────────────────────────────────────────
export async function cancelScheduledPost(bullJobId: string): Promise<void> {
  const queue = getPublishQueue()
  const job = await queue.getJob(bullJobId)
  if (job) await job.remove()
}
