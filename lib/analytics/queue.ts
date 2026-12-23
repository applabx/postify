import Bull from 'bull'
import { createHash } from 'node:crypto'
import { prisma } from '../prisma'
import { safeCaptureException } from '../sentry'
import { collectorById } from './collectors'
import { todayUtc } from './dates'
import { evaluateAccountCapability } from './providers'
import { sanitizeAnalyticsError } from './store'
import { AnalyticsSyncError, syncAccount } from './sync'
import type { AnalyticsSyncMode } from './types'

export const ANALYTICS_SYNC_JOB = 'analytics-sync-account'
export const ANALYTICS_SYNC_ALL_JOB = 'analytics-sync-all'
export const ANALYTICS_BACKOFF = 'postify-analytics'

const MAX_RETRY_BACKOFF_MS = 15 * 60 * 1000

let analyticsQueue: Bull.Queue | null = null
const registeredQueues = new WeakSet<Bull.Queue>()

function analyticsRetryDelay(attempts: number, err: unknown): number {
  const retryAfter = (err as { retryAfterMs?: unknown })?.retryAfterMs
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(Math.max(retryAfter, 1000), MAX_RETRY_BACKOFF_MS)
  }
  return Math.min(10_000 * (2 ** Math.max(0, attempts - 1)), MAX_RETRY_BACKOFF_MS)
}

export function createAnalyticsQueue(name = process.env.ANALYTICS_QUEUE_NAME || 'postify:analytics'): Bull.Queue {
  return new Bull(name, {
    redis: process.env.REDIS_URL || 'redis://localhost:6379',
    settings: {
      lockDuration: 180_000,
      maxStalledCount: 1,
      backoffStrategies: {
        [ANALYTICS_BACKOFF]: analyticsRetryDelay,
      },
    },
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: ANALYTICS_BACKOFF },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  })
}

export function getAnalyticsQueue(): Bull.Queue {
  if (!analyticsQueue) analyticsQueue = createAnalyticsQueue()
  return analyticsQueue
}

export async function closeAnalyticsQueue(): Promise<void> {
  if (!analyticsQueue) return
  const queue = analyticsQueue
  analyticsQueue = null
  try {
    await queue.close()
  } catch {
    // ignore shutdown errors
  }
}

function syncConcurrency(env: Record<string, string | undefined>): number {
  const raw = Number(env.ANALYTICS_SYNC_CONCURRENCY)
  if (!Number.isFinite(raw) || raw < 1) return 2
  return Math.min(10, Math.floor(raw))
}

export interface EnqueueOptions {
  mode?: AnalyticsSyncMode
  windowStart?: string
  windowEnd?: string
  force?: boolean
  jobId?: string
  chunk?: number
}

export async function enqueueAccountSync(
  accountId: string,
  options: EnqueueOptions = {},
  queue: Bull.Queue = getAnalyticsQueue(),
): Promise<{ jobId: string | null; queued: boolean }> {
  const data = {
    accountId,
    mode: options.mode ?? 'INCREMENTAL',
    ...(options.windowStart ? { windowStart: options.windowStart } : {}),
    ...(options.windowEnd ? { windowEnd: options.windowEnd } : {}),
    force: options.force === true,
    ...(typeof options.chunk === 'number' && options.chunk > 0 ? { chunk: options.chunk } : {}),
  }
  const job = await queue.add(ANALYTICS_SYNC_JOB, data, {
    jobId: options.jobId,
  })
  return { jobId: job.id === undefined ? null : String(job.id), queued: true }
}

/**
 * Registers the analytics processors. Called only by the process that owns
 * background processing (dedicated worker or legacy web process). Analytics
 * runs on its own queue so failures/rate limits never block publishing.
 */
export function registerAnalyticsProcessor(queue: Bull.Queue = getAnalyticsQueue()): void {
  if (registeredQueues.has(queue)) return
  registeredQueues.add(queue)

  queue.process(ANALYTICS_SYNC_JOB, syncConcurrency(process.env), async (job) => {
    const { accountId, mode, windowStart, windowEnd, force, chunk } = job.data ?? {}
    if (typeof accountId !== 'string' || !accountId) {
      throw new AnalyticsSyncError('Analytics job is missing accountId.', 'invalid_job', 400)
    }
    const resolvedMode: AnalyticsSyncMode = mode === 'BACKFILL' || mode === 'MANUAL' ? mode : 'INCREMENTAL'
    const result = await syncAccount(accountId, {
      mode: resolvedMode,
      windowStart: typeof windowStart === 'string' ? windowStart : undefined,
      windowEnd: typeof windowEnd === 'string' ? windowEnd : undefined,
      force: force === true,
    })
    // Resumable backfill: chain the next chunk when a collector returns a
    // cursor, respecting cancellation and a bounded chunk budget.
    if (resolvedMode === 'BACKFILL' && result.cursorAfter && result.backfillStatus !== 'CANCELLED') {
      const maxChunksRaw = Number(process.env.ANALYTICS_BACKFILL_MAX_CHUNKS)
      const maxChunks = Number.isFinite(maxChunksRaw) && maxChunksRaw > 0 ? Math.min(100, Math.floor(maxChunksRaw)) : 20
      const currentChunk = typeof chunk === 'number' && Number.isFinite(chunk) ? chunk : 0
      const cancelState = await prisma.analyticsSyncState.findUnique({
        where: { socialAccountId: accountId },
        select: { backfillCancelRequestedAt: true, backfillStatus: true },
      }).catch(() => null)
      if (!cancelState?.backfillCancelRequestedAt && cancelState?.backfillStatus !== 'CANCELLED' && currentChunk < maxChunks) {
        const nextChunk = currentChunk + 1
        const cursorHash = createHash('sha1').update(result.cursorAfter).digest('hex').slice(0, 16)
        const jobId = `analytics:backfill:${accountId}:${windowStart ?? 'default'}:${windowEnd ?? 'default'}:${nextChunk}:${cursorHash}`
        await enqueueAccountSync(accountId, {
          mode: 'BACKFILL',
          windowStart: typeof windowStart === 'string' ? windowStart : undefined,
          windowEnd: typeof windowEnd === 'string' ? windowEnd : undefined,
          force: true,
          chunk: nextChunk,
          jobId,
        }, queue)
      } else if (cancelState?.backfillCancelRequestedAt || cancelState?.backfillStatus === 'CANCELLED') {
        await prisma.analyticsSyncState.update({
          where: { socialAccountId: accountId },
          data: { backfillStatus: 'CANCELLED' },
        }).catch(() => {})
      }
    }
    return result
  })

  queue.process(ANALYTICS_SYNC_ALL_JOB, async () => {
    return enqueueDueAccounts(queue)
  })

  queue.on('failed', (job, err) => {
    console.error(`[AnalyticsQueue] Job ${job.id} failed: ${sanitizeAnalyticsError(err)}`)
    safeCaptureException(err, { phase: 'analytics-job-failed', jobId: String(job.id) })
  })
  queue.on('stalled', (job) => {
    console.warn(`[AnalyticsQueue] Job ${job.id} stalled`)
  })
  queue.on('error', (err) => {
    console.error(`[AnalyticsQueue] Queue error: ${sanitizeAnalyticsError(err)}`)
  })
}

export interface SyncAllResult {
  examined: number
  enqueued: number
  skippedBlocked: number
  skippedDisabled: number
  skippedNotDue: number
  truncated: boolean
}

/**
 * Enqueues incremental sync jobs for active accounts whose provider capability
 * is available and whose sync frequency is due. Unsupported/blocked accounts
 * are skipped here (dashboard shows live blockers) to avoid noisy skipped runs.
 */
export async function enqueueDueAccounts(
  queue: Bull.Queue = getAnalyticsQueue(),
  now: Date = new Date(),
): Promise<SyncAllResult> {
  const env = process.env
  const maxAccounts = Math.max(1, Number(env.ANALYTICS_MAX_ACCOUNTS_PER_RUN) || 2000)
  const accounts = await prisma.socialAccount.findMany({
    where: { isActive: true },
    select: {
      id: true,
      userId: true,
      platform: true,
      accountType: true,
      externalId: true,
      name: true,
      handle: true,
      pageId: true,
      accessToken: true,
      refreshToken: true,
      pageToken: true,
      tokenExpiry: true,
      scopes: true,
      isActive: true,
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: maxAccounts + 1,
  })
  const truncated = accounts.length > maxAccounts
  const scoped = truncated ? accounts.slice(0, maxAccounts) : accounts
  const states = await prisma.analyticsSyncState.findMany({
    where: { socialAccountId: { in: scoped.map(account => account.id) } },
    select: { socialAccountId: true, enabled: true, syncFrequencyMinutes: true, lastAttemptAt: true, lastSuccessAt: true },
  })
  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const result: SyncAllResult = {
    examined: scoped.length,
    enqueued: 0,
    skippedBlocked: 0,
    skippedDisabled: 0,
    skippedNotDue: 0,
    truncated,
  }

  for (const account of scoped) {
    const evaluation = evaluateAccountCapability(account, env)
    if (!evaluation.available) {
      result.skippedBlocked++
      continue
    }
    const collector = collectorById(evaluation.collectorId)
    if (!collector) {
      result.skippedBlocked++
      continue
    }
    const state = stateByAccount.get(account.id)
    if (state && !state.enabled) {
      result.skippedDisabled++
      continue
    }
    const frequencyMinutes = Math.max(15, state?.syncFrequencyMinutes ?? 360)
    const last = state?.lastSuccessAt ?? state?.lastAttemptAt ?? null
    if (last && now.getTime() - last.getTime() < frequencyMinutes * 60_000) {
      result.skippedNotDue++
      continue
    }
    const slot = Math.floor(now.getTime() / (frequencyMinutes * 60_000))
    await enqueueAccountSync(account.id, {
      mode: 'INCREMENTAL',
      jobId: `analytics:account:${account.id}:incremental:${todayUtc(now)}:${slot}`,
    }, queue)
    result.enqueued++
  }
  return result
}

export async function registerAnalyticsSchedule(queue: Bull.Queue = getAnalyticsQueue()): Promise<void> {
  if (process.env.ANALYTICS_SYNC_ENABLED === 'false') {
    console.log('[Analytics] Scheduler disabled via ANALYTICS_SYNC_ENABLED=false')
    return
  }
  const cron = process.env.ANALYTICS_SYNC_CRON?.trim() || '0 */6 * * *'
  try {
    await queue.add(
      ANALYTICS_SYNC_ALL_JOB,
      {},
      {
        repeat: { cron },
        jobId: 'postify-analytics-sync-all',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    )
    console.log(`[Analytics] Sync scheduler registered (${cron})`)
  } catch (err) {
    console.error(`[Analytics] Could not register sync schedule: ${sanitizeAnalyticsError(err)}`)
  }
}

export async function registerAnalyticsWorker(queue: Bull.Queue = getAnalyticsQueue()): Promise<Bull.Queue> {
  registerAnalyticsProcessor(queue)
  await registerAnalyticsSchedule(queue)
  return queue
}
