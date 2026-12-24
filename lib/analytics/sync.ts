import { Prisma, type SocialAccount } from '@prisma/client'
import { prisma } from '../prisma'
import { collectorById, collectorForProvider } from './collectors'
import type { AnalyticsCollector, CollectorContext } from './collectors/shared'
import { addDaysIso, clampWindowToRetention, dateAtUtcMidnight, isValidIsoDate, isoDate, todayUtc } from './dates'
import { evaluateAccountCapability } from './providers'
import { errorCodeOf, linkPostifyContentForAccount, persistCollectionResult, sanitizeAnalyticsError } from './store'
import { invalidateAnalyticsCache } from './cache'
import { autoRegisterInventoryForConnectedAccount } from './inventory'
import type { AnalyticsAccountLike, AnalyticsSyncMode, CollectorWindow, ProviderAnalyticsKey } from './types'

export class AnalyticsSyncError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'AnalyticsSyncError'
    this.code = code
    this.status = status
  }
}

export interface SyncAccountOptions {
  mode?: AnalyticsSyncMode
  windowStart?: string
  windowEnd?: string
  force?: boolean
  now?: Date
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  collector?: AnalyticsCollector
  tumblrClientFactory?: CollectorContext['tumblrClientFactory']
  linkedInHistoryFetcher?: CollectorContext['linkedInHistoryFetcher']
  threadsHistoryFetcher?: CollectorContext['threadsHistoryFetcher']
}

export interface SyncAccountResult {
  status: 'success' | 'partial' | 'skipped' | 'failed'
  runId: string
  accountId: string
  providerKey: ProviderAnalyticsKey | null
  code?: string
  reason?: string
  window?: CollectorWindow
  snapshotsWritten?: number
  contentWritten?: number
  warningCount?: number
  httpRequests?: number
  cursorAfter?: string | null
  backfillStatus?: string
  backfillComplete?: boolean
}

function envInt(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const value = Number(env[key])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

export function resolveSyncWindow(input: {
  mode: AnalyticsSyncMode
  providerKey: ProviderAnalyticsKey
  maxBackfillDays: number | null
  state?: { lastSuccessAt?: Date | null } | null
  windowStart?: string
  windowEnd?: string
  env?: Record<string, string | undefined>
  now?: Date
}): CollectorWindow {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const today = todayUtc(now)
  const explicitStart = input.windowStart?.trim()
  const explicitEnd = input.windowEnd?.trim()
  if (explicitStart && !isValidIsoDate(explicitStart)) throw new AnalyticsSyncError('Invalid windowStart (expected YYYY-MM-DD).', 'invalid_window_start', 400)
  if (explicitEnd && !isValidIsoDate(explicitEnd)) throw new AnalyticsSyncError('Invalid windowEnd (expected YYYY-MM-DD).', 'invalid_window_end', 400)

  if (explicitStart && explicitEnd && explicitStart > explicitEnd) {
    throw new AnalyticsSyncError('windowStart must be on or before windowEnd.', 'invalid_window_order', 400)
  }

  let startDate: string
  let endDate: string

  if (explicitStart || explicitEnd) {
    endDate = explicitEnd || today
    startDate = explicitStart || addDaysIso(endDate, -(envInt(env, 'ANALYTICS_BACKFILL_DAYS', 90) - 1))
  } else if (input.mode === 'BACKFILL') {
    endDate = today
    const backfillDays = envInt(env, 'ANALYTICS_BACKFILL_DAYS', 90)
    startDate = addDaysIso(today, -(Math.max(1, backfillDays) - 1))
  } else {
    endDate = today
    const lastSuccess = input.state?.lastSuccessAt
    if (lastSuccess && Number.isFinite(lastSuccess.getTime())) {
      // One-day overlap catches late-arriving provider metrics while upserts dedupe.
      startDate = addDaysIso(isoDate(lastSuccess), -1)
      if (startDate > endDate) startDate = endDate
    } else {
      const initialDays = envInt(env, 'ANALYTICS_INITIAL_SYNC_DAYS', 30)
      startDate = addDaysIso(today, -(Math.max(1, initialDays) - 1))
    }
  }

  const clamped = clampWindowToRetention(startDate, endDate, input.maxBackfillDays, now)
  if (clamped.startDate > clamped.endDate) {
    throw new AnalyticsSyncError('Sync window is outside provider retention.', 'window_outside_retention', 400)
  }
  return clamped
}

function runKind(mode: AnalyticsSyncMode): 'INCREMENTAL' | 'BACKFILL' | 'MANUAL' {
  if (mode === 'BACKFILL') return 'BACKFILL'
  if (mode === 'MANUAL') return 'MANUAL'
  return 'INCREMENTAL'
}

function collectorMode(mode: AnalyticsSyncMode, explicitWindow: boolean): CollectorContext['mode'] {
  if (mode === 'MANUAL' && explicitWindow) return 'BACKFILL'
  return mode
}

async function recordSkippedRun(input: {
  accountId: string
  kind: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'
  code: string
  reason: string
  window?: CollectorWindow
  providerKey: ProviderAnalyticsKey | null
  metadata?: Record<string, unknown>
}): Promise<string> {
  const now = new Date()
  const run = await prisma.analyticsSyncRun.create({
    data: {
      socialAccountId: input.accountId,
      kind: input.kind,
      status: 'SKIPPED',
      startedAt: now,
      completedAt: now,
      windowStart: input.window ? dateAtUtcMidnight(input.window.startDate) : null,
      windowEnd: input.window ? dateAtUtcMidnight(input.window.endDate) : null,
      errorCode: input.code.slice(0, 120),
      errorMessage: input.reason.slice(0, 500),
      metadata: {
        providerKey: input.providerKey,
        ...(input.metadata ?? {}),
      } as Prisma.InputJsonValue,
    },
    select: { id: true },
  })
  return run.id
}

/**
 * Core sync execution for one social account. Records every attempt in
 * AnalyticsSyncRun, honors capability/scope gates without network calls, and
 * persists collector output idempotently. Throws after recording FAILED so a
 * Bull retry can run; publishing is never involved.
 */
export async function runSyncForAccount(
  account: AnalyticsAccountLike,
  options: SyncAccountOptions = {},
): Promise<SyncAccountResult> {
  const env = options.env ?? process.env
  const now = options.now ?? new Date()
  const mode: AnalyticsSyncMode = options.mode ?? 'INCREMENTAL'
  const explicitWindow = Boolean(options.windowStart || options.windowEnd)
  const kind = runKind(mode)
  const evaluation = evaluateAccountCapability(account, env)

  if (!evaluation.providerKey || !evaluation.capability) {
    const runId = await recordSkippedRun({
      accountId: account.id,
      kind,
      code: evaluation.code,
      reason: evaluation.reason,
      providerKey: null,
    })
    return {
      status: 'skipped',
      runId,
      accountId: account.id,
      providerKey: null,
      code: evaluation.code,
      reason: evaluation.reason,
    }
  }
  const providerKey = evaluation.providerKey

  if (!evaluation.available) {
    const runId = await recordSkippedRun({
      accountId: account.id,
      kind,
      code: evaluation.code,
      reason: evaluation.reason,
      providerKey,
      metadata: {
        capabilityStatus: evaluation.status,
        missingScopes: evaluation.missingScopes,
        collectorStatus: evaluation.capability.collector.status,
      },
    })
    await prisma.analyticsSyncState.upsert({
      where: { socialAccountId: account.id },
      create: { socialAccountId: account.id, lastAttemptAt: now },
      update: { lastAttemptAt: now },
    })
    return {
      status: 'skipped',
      runId,
      accountId: account.id,
      providerKey,
      code: evaluation.code,
      reason: evaluation.reason,
    }
  }

  const state = await prisma.analyticsSyncState.upsert({
    where: { socialAccountId: account.id },
    create: { socialAccountId: account.id, lastAttemptAt: now },
    update: { lastAttemptAt: now },
    select: {
      enabled: true, lastSuccessAt: true, cursor: true, historyStartAt: true,
      backfillStatus: true, backfillStartedAt: true, backfillWindowStart: true,
      backfillWindowEnd: true, backfillCancelRequestedAt: true,
    },
  })
  if (kind === 'BACKFILL' && state.backfillCancelRequestedAt) {
    const runId = await recordSkippedRun({
      accountId: account.id,
      kind,
      code: 'backfill_cancelled',
      reason: 'Historical backfill was cancelled; resume it from the cursor to continue.',
      providerKey,
    })
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: { backfillStatus: 'CANCELLED', lastAttemptAt: now },
    }).catch(() => {})
    return {
      status: 'skipped',
      runId,
      accountId: account.id,
      providerKey,
      code: 'backfill_cancelled',
      reason: 'Historical backfill was cancelled; resume it from the cursor to continue.',
    }
  }
  if (!state.enabled && !options.force && mode !== 'MANUAL') {
    const runId = await recordSkippedRun({
      accountId: account.id,
      kind,
      code: 'sync_disabled',
      reason: 'Analytics sync is disabled for this account.',
      providerKey,
    })
    return { status: 'skipped', runId, accountId: account.id, providerKey, code: 'sync_disabled', reason: 'Analytics sync is disabled for this account.' }
  }

  const window = resolveSyncWindow({
    mode,
    providerKey,
    maxBackfillDays: evaluation.capability.maxBackfillDays,
    state,
    windowStart: options.windowStart,
    windowEnd: options.windowEnd,
    env,
    now,
  })

  const collector = options.collector ?? collectorById(evaluation.collectorId) ?? collectorForProvider(providerKey)
  if (!collector) {
    const reason = 'No collector implementation is registered for this provider.'
    const runId = await recordSkippedRun({ accountId: account.id, kind, code: 'collector_not_found', reason, window, providerKey })
    return { status: 'skipped', runId, accountId: account.id, providerKey, code: 'collector_not_found', reason }
  }

  const cursorBefore = typeof state.cursor === 'string' ? state.cursor : null
  const run = await prisma.analyticsSyncRun.create({
    data: {
      socialAccountId: account.id,
      kind,
      status: 'RUNNING',
      startedAt: now,
      windowStart: dateAtUtcMidnight(window.startDate),
      windowEnd: dateAtUtcMidnight(window.endDate),
      cursorBefore,
      metadata: { providerKey, mode, window: { startDate: window.startDate, endDate: window.endDate } } as Prisma.InputJsonValue,
    },
    select: { id: true },
  })

  if (kind === 'BACKFILL') {
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: {
        backfillStatus: 'RUNNING',
        backfillStartedAt: state.backfillStartedAt ?? now,
        backfillWindowStart: dateAtUtcMidnight(window.startDate),
        backfillWindowEnd: dateAtUtcMidnight(window.endDate),
      },
    }).catch(() => {})
  }
  let linkified = 0
  try {
    linkified = await linkPostifyContentForAccount(account.id, account.userId, now)
    const recentContent = await prisma.analyticsContent.findMany({
      where: { socialAccountId: account.id },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: { providerContentId: true },
    })
    let pinterestOwnerGroup: CollectorContext['pinterestOwnerGroup']
    if (providerKey === 'PINTEREST') {
      const siblings = await prisma.socialAccount.findMany({
        where: { userId: account.userId, platform: 'PINTEREST', isActive: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      // Account-level Pinterest analytics are token-user scoped; every stored
      // board row shares that user account. Pick the oldest board row as the
      // single canonical collector to avoid double-counting account metrics.
      const canonical = siblings[0]?.id ?? account.id
      pinterestOwnerGroup = { canonicalAccountId: canonical, accountIds: siblings.map(item => item.id) }
    }
    const result = await collector.collect({
      account,
      window,
      mode: collectorMode(mode, explicitWindow),
      cursor: mode === 'BACKFILL' || (mode === 'MANUAL' && explicitWindow) ? cursorBefore : null,
      now,
      env,
      fetchImpl: options.fetchImpl,
      tumblrClientFactory: options.tumblrClientFactory,
      recentContent,
      pinterestOwnerGroup,
      linkedInHistoryFetcher: options.linkedInHistoryFetcher,
      threadsHistoryFetcher: options.threadsHistoryFetcher,
    })

    if ('skipped' in result) {
      await prisma.analyticsSyncRun.update({
        where: { id: run.id },
        data: {
          status: 'SKIPPED',
          completedAt: new Date(),
          httpRequests: result.httpRequests ?? 0,
          errorCode: result.reasonCode.slice(0, 120),
          errorMessage: result.reasonMessage.slice(0, 500),
          metadata: {
            providerKey,
            ...(result.metadata ?? {}),
            linkified,
          } as Prisma.InputJsonValue,
        },
      })
      await prisma.analyticsSyncState.update({
        where: { socialAccountId: account.id },
        data: {
          lastAttemptAt: now,
          lastErrorCode: result.reasonCode.slice(0, 120),
          lastErrorMessage: result.reasonMessage.slice(0, 500),
          lastErrorAt: new Date(),
          ...(kind === 'BACKFILL' ? { backfillStatus: 'SKIPPED' } : {}),
        },
      })
      return {
        status: 'skipped',
        runId: run.id,
        accountId: account.id,
        providerKey,
        code: result.reasonCode,
        reason: result.reasonMessage,
        window,
      }
    }

    const persisted = await persistCollectionResult(account.id, result, now)
    const completedAt = new Date()
    const warnings = result.warnings ?? []
    const status: 'success' | 'partial' = warnings.length > 0 ? 'partial' : 'success'
    const cursorAfter = result.cursorAfter ?? null
    const clearingBackfillCursor = kind === 'BACKFILL' && !cursorAfter
    const nextStateCursor = kind === 'BACKFILL'
      ? (cursorAfter ? cursorAfter : Prisma.DbNull)
      : undefined

    await prisma.analyticsSyncRun.update({
      where: { id: run.id },
      data: {
        status: status === 'success' ? 'SUCCESS' : 'PARTIAL',
        completedAt,
        recordsFetched: result.accountSnapshots.length + result.dailyMetrics.length + result.content.length + result.contentMetrics.length,
        snapshotsWritten: persisted.snapshotsWritten,
        httpRequests: result.httpRequests,
        cursorAfter,
        errorCode: null,
        errorMessage: null,
        metadata: {
          providerKey,
          window,
          contentWritten: persisted.contentWritten,
          skippedRows: persisted.skippedRows,
          linkified,
          warnings,
          ...(result.metadata ?? {}),
        } as unknown as Prisma.InputJsonValue,
      },
    })

    const latestBackfillState = kind === 'BACKFILL'
      ? await prisma.analyticsSyncState.findUnique({
          where: { socialAccountId: account.id },
          select: { backfillCancelRequestedAt: true, backfillStartedAt: true },
        }).catch(() => null)
      : null
    const backfillCancelled = Boolean(kind === 'BACKFILL' && latestBackfillState?.backfillCancelRequestedAt)
    const nextBackfillStatus = kind === 'BACKFILL'
      ? backfillCancelled
        ? 'CANCELLED'
        : clearingBackfillCursor
          ? (status === 'partial' ? 'PARTIAL' : 'COMPLETED')
          : 'PARTIAL'
      : undefined
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: {
        lastAttemptAt: now,
        lastSuccessAt: completedAt,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorAt: null,
        ...(state.historyStartAt ? {} : { historyStartAt: dateAtUtcMidnight(window.startDate) }),
        ...(nextStateCursor !== undefined ? { cursor: nextStateCursor } : {}),
        ...(kind === 'BACKFILL' ? {
          backfillStatus: nextBackfillStatus,
          backfillStartedAt: latestBackfillState?.backfillStartedAt ?? state.backfillStartedAt ?? now,
          backfillWindowStart: dateAtUtcMidnight(window.startDate),
          backfillWindowEnd: dateAtUtcMidnight(window.endDate),
          ...(backfillCancelled
            ? {}
            : {
                backfillCancelRequestedAt: null,
                ...(clearingBackfillCursor ? { backfillCompletedAt: completedAt } : { backfillCompletedAt: null }),
              }),
        } : {}),
      },
    })
    await invalidateAnalyticsCache(account.userId).catch(() => {})

    return {
      status,
      runId: run.id,
      accountId: account.id,
      providerKey,
      window,
      snapshotsWritten: persisted.snapshotsWritten,
      contentWritten: persisted.contentWritten,
      warningCount: warnings.length,
      httpRequests: result.httpRequests,
      ...(kind === 'BACKFILL' ? {
        cursorAfter,
        backfillStatus: nextBackfillStatus,
        backfillComplete: !backfillCancelled && clearingBackfillCursor,
      } : {}),
    }
  } catch (error) {
    const completedAt = new Date()
    const code = errorCodeOf(error)
    const message = sanitizeAnalyticsError(error)
    await prisma.analyticsSyncRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        completedAt,
        errorCode: code,
        errorMessage: message,
        metadata: { providerKey, window, linkified } as unknown as Prisma.InputJsonValue,
      },
    }).catch(() => {})
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: {
        lastAttemptAt: now,
        lastErrorCode: code,
        lastErrorMessage: message,
        lastErrorAt: completedAt,
        ...(kind === 'BACKFILL' ? { backfillStatus: 'FAILED' } : {}),
      },
    }).catch(() => {})
    console.error(`[Analytics] Sync failed for account ${account.id} (${providerKey}): ${code}: ${message}`)
    throw error
  }
}

function accountLike(account: SocialAccount): AnalyticsAccountLike {
  return {
    id: account.id,
    userId: account.userId,
    platform: account.platform,
    accountType: account.accountType,
    externalId: account.externalId,
    name: account.name,
    handle: account.handle,
    pageId: account.pageId,
    accessToken: account.accessToken,
    refreshToken: account.refreshToken,
    pageToken: account.pageToken,
    tokenExpiry: account.tokenExpiry,
    scopes: account.scopes,
    isActive: account.isActive,
    brandId: account.brandId,
  }
}

export async function syncAccount(accountId: string, options: SyncAccountOptions = {}): Promise<SyncAccountResult> {
  const account = await prisma.socialAccount.findUnique({ where: { id: accountId } })
  if (!account) {
    throw new AnalyticsSyncError('Social account not found.', 'account_not_found', 404)
  }
  // Ensure every connected account is automatically represented in inventory
  // using authoritative provider identity (idempotent; safe on failure).
  await autoRegisterInventoryForConnectedAccount(account.id).catch(() => null)
  return runSyncForAccount(accountLike(account), options)
}

