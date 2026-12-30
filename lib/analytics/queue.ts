import Bull from 'bull'
import { createHash } from 'node:crypto'
import { prisma } from '../prisma'
import { safeCaptureException } from '../sentry'
import { collectorById } from './collectors'
import { todayUtc } from './dates'
import { evaluateAccountCapability } from './providers'
import { sanitizeAnalyticsError } from './store'
import { AnalyticsSyncError, syncAccount } from './sync'
import { invalidateAnalyticsCache, prewarmDashboardCache } from './cache'
import { addDaysIso } from './dates'
import { autoRegisterMissingInventoryForAllOwners } from './inventory'
import { Ga4Error, getGa4AuthStatus } from './ga4/auth'
import { Ga4SyncError, syncWebsiteGa4 } from './ga4/sync'
import { hostnameMatchesWebsite } from './ga4/schema'
import { getReportDeliveryConfig, isReportPreset, runScheduledReports, type ReportPreset } from './reports'
import { getIntelligenceConfig } from './intelligence/config'
import { runScheduledIntelligenceRefresh } from './intelligence/service'
import type { AnalyticsSyncMode } from './types'

export const ANALYTICS_SYNC_JOB = 'analytics-sync-account'
export const ANALYTICS_SYNC_ALL_JOB = 'analytics-sync-all'
export const ANALYTICS_GA4_SYNC_JOB = 'analytics-ga4-sync-website'
export const ANALYTICS_GA4_SYNC_ALL_JOB = 'analytics-ga4-sync-all'
export const ANALYTICS_WARM_JOB = 'analytics-warm-dashboard'
export const ANALYTICS_WARM_ALL_JOB = 'analytics-warm-all'
export const ANALYTICS_REPORT_JOB = 'analytics-report'
export const ANALYTICS_INTELLIGENCE_REFRESH_JOB = 'analytics-intelligence-refresh'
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

export interface Ga4EnqueueOptions {
  mode?: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'
  windowStart?: string
  windowEnd?: string
  jobId?: string
  chunk?: number
}

export async function enqueueGa4Sync(
  websiteId: string,
  options: Ga4EnqueueOptions = {},
  queue: Bull.Queue = getAnalyticsQueue(),
): Promise<{ jobId: string | null; queued: boolean }> {
  const data = {
    websiteId,
    mode: options.mode ?? 'INCREMENTAL',
    ...(options.windowStart ? { windowStart: options.windowStart } : {}),
    ...(options.windowEnd ? { windowEnd: options.windowEnd } : {}),
    ...(typeof options.chunk === 'number' && options.chunk > 0 ? { chunk: options.chunk } : {}),
  }
  const job = await queue.add(ANALYTICS_GA4_SYNC_JOB, data, {
    jobId: options.jobId,
    attempts: 3,
    backoff: { type: ANALYTICS_BACKOFF },
    removeOnComplete: 100,
    removeOnFail: 100,
  })
  return { jobId: job.id === undefined ? null : String(job.id), queued: true }
}

export interface Ga4SyncAllResult {
  examined: number
  enqueued: number
  skippedBlocked: number
  skippedDisabled: number
  skippedNotDue: number
  truncated: boolean
}

/**
 * Enqueues daily incremental GA4 synchronization for active websites whose
 * property is mapped/verified and whose owner has a configured read-only GA4
 * authorization. Missing authorization or unvalidated properties are skipped
 * without external calls.
 */
export async function enqueueDueGa4Websites(
  queue: Bull.Queue = getAnalyticsQueue(),
  now: Date = new Date(),
): Promise<Ga4SyncAllResult> {
  const env = process.env
  const maxWebsites = Math.max(1, Number(env.GA4_MAX_WEBSITES_PER_RUN) || 500)
  const websites = await prisma.website.findMany({
    where: { isActive: true, ga4PropertyId: { not: null } },
    include: { ga4SyncState: true },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: maxWebsites + 1,
  })
  const truncated = websites.length > maxWebsites
  const scoped = truncated ? websites.slice(0, maxWebsites) : websites
  const result: Ga4SyncAllResult = {
    examined: scoped.length,
    enqueued: 0,
    skippedBlocked: 0,
    skippedDisabled: 0,
    skippedNotDue: 0,
    truncated,
  }
  const authByOwner = new Map<string, boolean>()
  for (const website of scoped) {
    if (website.connectionStatus === 'unconfigured' || website.connectionStatus === 'needs_validation' ||
      website.connectionStatus === 'needs_hostname_confirmation' || website.connectionStatus === 'needs_authorization' ||
      !website.propertyVerifiedAt ||
      !website.propertyVerifiedHostnames.some(host => hostnameMatchesWebsite(host, website.canonicalHostname, website.domain))) {
      result.skippedBlocked++
      continue
    }
    const state = website.ga4SyncState
    if (state && !state.enabled) {
      result.skippedDisabled++
      continue
    }
    if (!authByOwner.has(website.ownerId)) {
      const auth = await getGa4AuthStatus(website.ownerId, env).catch(() => null)
      authByOwner.set(website.ownerId, Boolean(auth?.configured))
    }
    if (!authByOwner.get(website.ownerId)) {
      result.skippedBlocked++
      continue
    }
    const frequencyMinutes = Math.max(15, state?.syncFrequencyMinutes ?? 1440)
    const last = state?.lastSuccessAt ?? state?.lastAttemptAt ?? null
    if (last && now.getTime() - last.getTime() < frequencyMinutes * 60_000) {
      result.skippedNotDue++
      continue
    }
    const slot = Math.floor(now.getTime() / (frequencyMinutes * 60_000))
    await enqueueGa4Sync(website.id, {
      mode: 'INCREMENTAL',
      jobId: `ga4:${website.id}:incremental:${todayUtc(now)}:${slot}`,
    }, queue)
    result.enqueued++
  }
  return result
}

export async function enqueueDashboardWarm(
  ownerId: string,
  options: { slot?: string; delayMs?: number } = {},
  queue: Bull.Queue = getAnalyticsQueue(),
): Promise<{ jobId: string | null; queued: boolean }> {
  const now = new Date()
  const slot = options.slot ?? `${todayUtc(now)}:${Math.floor(now.getTime() / (5 * 60_000))}`
  const job = await queue.add(
    ANALYTICS_WARM_JOB,
    { ownerId },
    {
      jobId: `analytics-warm:${ownerId}:${slot}`,
      delay: options.delayMs ?? 0,
      attempts: 1,
      removeOnComplete: 20,
      removeOnFail: 20,
    },
  )
  return { jobId: job.id === undefined ? null : String(job.id), queued: true }
}

export async function enqueueAllDashboardWarm(
  queue: Bull.Queue = getAnalyticsQueue(),
): Promise<{ owners: number; enqueued: number }> {
  const maxOwners = Math.max(1, Number(process.env.ANALYTICS_WARM_MAX_OWNERS) || 50)
  const owners = await prisma.socialAccount.findMany({
    where: { isActive: true },
    select: { userId: true },
    distinct: ['userId'],
    take: maxOwners,
  })
  let enqueued = 0
  for (const owner of owners) {
    await enqueueDashboardWarm(owner.userId, {}, queue)
    enqueued++
  }
  return { owners: owners.length, enqueued }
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
    const accounts = await enqueueDueAccounts(queue)
    const inventory = await autoRegisterMissingInventoryForAllOwners().catch(() => null)
    return { ...accounts, inventory }
  })

  queue.process(ANALYTICS_GA4_SYNC_JOB, syncConcurrency(process.env), async (job) => {
    const { websiteId, mode, windowStart, windowEnd, chunk } = job.data ?? {}
    if (typeof websiteId !== 'string' || !websiteId) {
      throw new Ga4SyncError('GA4 job is missing websiteId.', 'invalid_job', 400)
    }
    const resolvedMode = mode === 'BACKFILL' || mode === 'MANUAL' ? mode : 'INCREMENTAL'
    try {
      const result = await syncWebsiteGa4(websiteId, {
        kind: resolvedMode,
        windowStart: typeof windowStart === 'string' ? windowStart : undefined,
        windowEnd: typeof windowEnd === 'string' ? windowEnd : undefined,
      })
      await invalidateAnalyticsCache(result.ownerId).catch(() => {})
      if (resolvedMode === 'BACKFILL' && result.cursorAfter && result.backfillStatus === 'IN_PROGRESS') {
        const maxChunksRaw = Number(process.env.GA4_BACKFILL_MAX_CHUNKS)
        const maxChunks = Number.isFinite(maxChunksRaw) && maxChunksRaw > 0 ? Math.min(100, Math.floor(maxChunksRaw)) : 20
        const currentChunk = typeof chunk === 'number' && Number.isFinite(chunk) ? chunk : 0
        const cancelState = await prisma.ga4SyncState.findUnique({
          where: { websiteId },
          select: { backfillCancelRequestedAt: true, backfillStatus: true },
        }).catch(() => null)
        if (!cancelState?.backfillCancelRequestedAt && cancelState?.backfillStatus !== 'CANCELLED' && currentChunk < maxChunks) {
          const nextChunk = currentChunk + 1
          const cursorHash = createHash('sha1').update(result.cursorAfter).digest('hex').slice(0, 16)
          const jobId = `ga4:backfill:${websiteId}:${windowStart ?? 'default'}:${windowEnd ?? 'default'}:${nextChunk}:${cursorHash}`
          await enqueueGa4Sync(websiteId, {
            mode: 'BACKFILL',
            windowStart: typeof windowStart === 'string' ? windowStart : undefined,
            windowEnd: typeof windowEnd === 'string' ? windowEnd : undefined,
            chunk: nextChunk,
            jobId,
          }, queue)
        }
      }
      return result
    } catch (error) {
      // Non-retryable authorization/property errors are recorded in Ga4SyncRun
      // and returned without burning retry attempts; transient errors propagate.
      if (error instanceof Ga4Error && !error.retryable) {
        return { websiteId, status: 'FAILED', errorCode: error.code, errorMessage: error.message }
      }
      if (error instanceof Ga4SyncError && error.status >= 400 && error.status < 500) {
        return { websiteId, status: 'FAILED', errorCode: error.code, errorMessage: error.message }
      }
      throw error
    }
  })

  queue.process(ANALYTICS_GA4_SYNC_ALL_JOB, async () => {
    return enqueueDueGa4Websites(queue)
  })

  queue.process(ANALYTICS_WARM_ALL_JOB, async () => {
    return enqueueAllDashboardWarm(queue)
  })

  queue.process(ANALYTICS_WARM_JOB, async (job) => {
    const ownerId = typeof job.data?.ownerId === 'string' ? job.data.ownerId : ''
    if (!ownerId) throw new AnalyticsSyncError('Warm job is missing ownerId.', 'invalid_job', 400)
    const owner = await prisma.user.findUnique({
      where: { id: ownerId },
      select: { id: true, email: true, name: true },
    })
    if (!owner) return { skipped: true, reason: 'owner_not_found' }
    const now = new Date()
    const to = todayUtc(now)
    const from = addDaysIso(to, -29)
    const result = await prewarmDashboardCache({
      owner,
      filters: { from, to },
      now,
    })
    return {
      ownerId,
      cacheStatus: result.cacheStatus,
      generatedAt: result.data.generatedAt,
      bytes: JSON.stringify(result.data).length,
    }
  })

  queue.process(ANALYTICS_REPORT_JOB, async (job) => {
    const preset = job.data?.preset
    if (!isReportPreset(preset)) {
      throw new AnalyticsSyncError('Report job has invalid preset.', 'invalid_job', 400)
    }
    const result = await runScheduledReports({ preset: preset as ReportPreset, env: process.env })
    return {
      preset: result.preset,
      period: result.period,
      owners: result.records.length,
      deliveries: result.records.map(record => ({
        ownerId: record.ownerId,
        reportStored: record.reportStored,
        email: record.email.status,
        telegram: record.telegram.status,
      })),
    }
  })

  queue.process(ANALYTICS_INTELLIGENCE_REFRESH_JOB, async (job) => {
    const requestedOwners = Number(job.data?.maxOwners)
    const config = getIntelligenceConfig(process.env)
    const result = await runScheduledIntelligenceRefresh({
      maxOwners: Number.isFinite(requestedOwners) && requestedOwners > 0
        ? Math.min(Math.floor(requestedOwners), config.maxOwnersPerRun)
        : config.maxOwnersPerRun,
    })
    return result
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

export async function registerGa4Schedule(queue: Bull.Queue = getAnalyticsQueue()): Promise<void> {
  if (process.env.GA4_SYNC_ENABLED === 'false') {
    console.log('[Analytics] GA4 scheduler disabled via GA4_SYNC_ENABLED=false')
    return
  }
  const cron = process.env.GA4_SYNC_CRON?.trim() || '0 2 * * *'
  try {
    await queue.add(
      ANALYTICS_GA4_SYNC_ALL_JOB,
      {},
      {
        repeat: { cron },
        jobId: 'postify-analytics-ga4-sync-all',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    )
    console.log(`[Analytics] GA4 daily sync scheduler registered (${cron})`)
  } catch (err) {
    console.error(`[Analytics] Could not register GA4 schedule: ${sanitizeAnalyticsError(err)}`)
  }
}

export async function registerAnalyticsWarmSchedule(queue: Bull.Queue = getAnalyticsQueue()): Promise<void> {
  if (process.env.ANALYTICS_WARM_ENABLED === 'false') {
    console.log('[Analytics] Dashboard cache prewarm disabled via ANALYTICS_WARM_ENABLED=false')
    return
  }
  const cron = process.env.ANALYTICS_WARM_CRON?.trim() || '*/5 * * * *'
  try {
    await queue.add(
      ANALYTICS_WARM_ALL_JOB,
      {},
      {
        repeat: { cron },
        jobId: 'postify-analytics-warm-all',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    )
    // Warm once shortly after process start so the first user request after a
    // deploy is served from cache instead of paying the cold build cost.
    await queue.add(
      ANALYTICS_WARM_ALL_JOB,
      {},
      {
        jobId: `postify-analytics-warm-boot:${Math.floor(Date.now() / 300_000)}`,
        delay: 1500,
        attempts: 1,
        removeOnComplete: 5,
        removeOnFail: 5,
      },
    )
    console.log(`[Analytics] Dashboard cache prewarm scheduler registered (${cron})`)
  } catch (err) {
    console.error(`[Analytics] Could not register prewarm schedule: ${sanitizeAnalyticsError(err)}`)
  }
}

export async function registerReportSchedules(queue: Bull.Queue = getAnalyticsQueue()): Promise<void> {
  const config = getReportDeliveryConfig(process.env)
  if (!config.reportEnabled) {
    console.log('[Analytics] Executive report scheduler disabled via ANALYTICS_REPORT_ENABLED=false')
    return
  }
  const schedules: Array<{ preset: ReportPreset; cron: string }> = [
    { preset: 'daily', cron: config.dailyCron },
    { preset: 'weekly', cron: config.weeklyCron },
    { preset: 'monthly', cron: config.monthlyCron },
  ]
  for (const schedule of schedules) {
    try {
      await queue.add(
        ANALYTICS_REPORT_JOB,
        { preset: schedule.preset },
        {
          repeat: { cron: schedule.cron },
          jobId: `postify-analytics-report-${schedule.preset}`,
          attempts: 1,
          removeOnComplete: 10,
          removeOnFail: 20,
        },
      )
      console.log(`[Analytics] ${schedule.preset} report schedule registered (${schedule.cron})`)
    } catch (err) {
      console.error(`[Analytics] Could not register ${schedule.preset} report schedule: ${sanitizeAnalyticsError(err)}`)
    }
  }
}


export async function registerIntelligenceSchedule(queue: Bull.Queue = getAnalyticsQueue()): Promise<void> {
  if (process.env.ANALYTICS_INTELLIGENCE_ENABLED === 'false') {
    console.log('[Analytics] Intelligence refresh scheduler disabled via ANALYTICS_INTELLIGENCE_ENABLED=false')
    return
  }
  const cron = process.env.ANALYTICS_INTELLIGENCE_CRON?.trim() || '30 6 * * *'
  try {
    await queue.add(
      ANALYTICS_INTELLIGENCE_REFRESH_JOB,
      {},
      {
        repeat: { cron },
        jobId: 'postify-analytics-intelligence-refresh',
        attempts: 1,
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    )
    console.log(`[Analytics] Intelligence refresh scheduler registered (${cron})`)
  } catch (err) {
    console.error(`[Analytics] Could not register intelligence schedule: ${sanitizeAnalyticsError(err)}`)
  }
}

export async function registerAnalyticsWorker(queue: Bull.Queue = getAnalyticsQueue()): Promise<Bull.Queue> {
  registerAnalyticsProcessor(queue)
  await registerAnalyticsSchedule(queue)
  await registerGa4Schedule(queue)
  await registerAnalyticsWarmSchedule(queue)
  await registerReportSchedules(queue)
  await registerIntelligenceSchedule(queue)
  return queue
}
