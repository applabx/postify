import { Prisma } from '@prisma/client'
import type Bull from 'bull'
import { prisma } from '../prisma'
import { parseInternalBrands, resolveBrandGroups } from './brands'
import { addDaysIso, dateAtUtcMidnight, isoDate, isValidIsoDate, todayUtc } from './dates'
import { enqueueAccountSync } from './queue'
import { evaluateAccountCapability } from './providers'
import { AnalyticsSyncError, resolveSyncWindow } from './sync'
import type {
  AnalyticsBackfillAccountProgress,
  AnalyticsBackfillProgressResponse,
} from './contracts'

const BODY_STATUSES = ['IDLE', 'QUEUED', 'RUNNING', 'PARTIAL', 'COMPLETED', 'CANCELLED', 'FAILED', 'SKIPPED', 'CANCELLING']

export type BackfillAction = 'start' | 'resume' | 'cancel'

async function loadOwnerAccounts(owner: { id: string; email?: string | null }) {
  const [brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, pageId: true, accessToken: true, refreshToken: true,
        pageToken: true, tokenExpiry: true, scopes: true, isActive: true, brandId: true,
        createdAt: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
  ])
  const accounts = accountRows.map(account => ({
    ...account,
    platform: String(account.platform),
    accountType: String(account.accountType),
  }))
  const groups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRows,
    accounts,
    internalBrands: parseInternalBrands(),
  })
  const brandByAccount = new Map<string, { id: string; name: string }>()
  for (const group of groups) {
    for (const accountId of group.accountIds) {
      brandByAccount.set(accountId, { id: group.id, name: group.name })
    }
  }
  return { accounts, brandByAccount, groups }
}

function filterAccounts<T extends { id: string; platform: string; brandId?: string | null }>(
  accounts: T[],
  brandByAccount: Map<string, { id: string; name: string }>,
  filters: { accountId?: string | null; brandId?: string | null; platform?: string | null },
  groups: Array<{ id: string; key: string; accountIds: string[] }>,
): T[] {
  let scoped = accounts
  if (filters.accountId) {
    const found = scoped.find(account => account.id === filters.accountId)
    if (!found) throw new AnalyticsSyncError('Account not found.', 'account_not_found', 404)
    scoped = [found]
  }
  if (filters.brandId) {
    const group = groups.find(item => item.id === filters.brandId || item.key === filters.brandId)
    if (!group) throw new AnalyticsSyncError('Brand not found.', 'brand_not_found', 404)
    const ids = new Set(group.accountIds)
    scoped = scoped.filter(account => ids.has(account.id))
  }
  if (filters.platform) {
    const platform = filters.platform.trim().toUpperCase()
    scoped = scoped.filter(account => account.platform.toUpperCase() === platform)
  }
  return scoped
}

interface GroupedCountRow {
  socialAccountId: string
  total: number | bigint
  imported?: number | bigint
  earliest?: Date | string | null
}

interface MergedMetricRow {
  socialAccountId: string
  metrics: number | bigint
  earliest: Date | string | null
}

function dbDateToIso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date && Number.isFinite(value.getTime())) return isoDate(value)
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isFinite(parsed.getTime())) return isoDate(parsed)
  }
  return null
}

export async function getBackfillProgress(
  owner: { id: string; email?: string | null },
  params: { brandId?: string | null; platform?: string | null; accountId?: string | null; status?: string | null; page?: number; pageSize?: number } = {},
  now: Date = new Date(),
): Promise<AnalyticsBackfillProgressResponse> {
  const { accounts, brandByAccount, groups } = await loadOwnerAccounts(owner)
  const scoped = filterAccounts(accounts, brandByAccount, params, groups)
  const accountIds = scoped.map(account => account.id)
  const [states, contentRows, metricRows] = await Promise.all([
    prisma.analyticsSyncState.findMany({
      where: { socialAccountId: { in: accountIds } },
    }),
    prisma.$queryRaw<GroupedCountRow[]>(Prisma.sql`
      SELECT "socialAccountId",
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE source <> 'POSTIFY')::int AS imported,
        MIN("publishedAt") AS earliest
      FROM "AnalyticsContent"
      WHERE "socialAccountId" IN (${Prisma.join(accountIds.length > 0 ? accountIds : ['__none__'])})
      GROUP BY "socialAccountId"
    `),
    prisma.$queryRaw<MergedMetricRow[]>(Prisma.sql`
      SELECT x."socialAccountId", SUM(x.cnt)::int AS metrics, MIN(x.earliest) AS earliest
      FROM (
        SELECT "socialAccountId", COUNT(*)::int AS cnt, MIN("metricDate") AS earliest
        FROM "MetricDailyAggregate"
        WHERE "socialAccountId" IN (${Prisma.join(accountIds.length > 0 ? accountIds : ['__none__'])})
        GROUP BY "socialAccountId"
        UNION ALL
        SELECT "socialAccountId", COUNT(*)::int AS cnt, MIN("snapshotDate") AS earliest
        FROM "AccountMetricSnapshot"
        WHERE "socialAccountId" IN (${Prisma.join(accountIds.length > 0 ? accountIds : ['__none__'])})
        GROUP BY "socialAccountId"
        UNION ALL
        SELECT c."socialAccountId", COUNT(*)::int AS cnt, MIN(cm."snapshotDate") AS earliest
        FROM "ContentMetricSnapshot" cm
        JOIN "AnalyticsContent" c ON c.id = cm."contentId"
        WHERE c."socialAccountId" IN (${Prisma.join(accountIds.length > 0 ? accountIds : ['__none__'])})
        GROUP BY c."socialAccountId"
      ) x
      GROUP BY x."socialAccountId"
    `),
  ])
  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const contentByAccount = new Map(contentRows.map(row => [row.socialAccountId, row]))
  const metricByAccount = new Map(metricRows.map(row => [row.socialAccountId, row]))
  const items: AnalyticsBackfillAccountProgress[] = scoped.map(account => {
    const state = stateByAccount.get(account.id)
    const evaluation = evaluateAccountCapability(account)
    const content = contentByAccount.get(account.id)
    const metric = metricByAccount.get(account.id)
    const backfillStatus = state?.backfillStatus ?? 'IDLE'
    const eligible = evaluation.available && account.isActive
    const cursorPresent = state?.cursor !== null && state?.cursor !== undefined
    // A PARTIAL state with no cursor and a completed timestamp means the
    // backfill finished but provider warnings remain (for example legacy UGC
    // posts without share statistics). It is terminal, not active/resumable.
    const terminalPartial = backfillStatus === 'PARTIAL' && !cursorPresent && Boolean(state?.backfillCompletedAt)
    const canCancel = !terminalPartial && ['QUEUED', 'RUNNING', 'PARTIAL', 'CANCELLING'].includes(backfillStatus) && !state?.backfillCancelRequestedAt
    return {
      accountId: account.id,
      accountName: account.name,
      platform: account.platform,
      accountType: account.accountType,
      brandId: brandByAccount.get(account.id)?.id ?? null,
      brandName: brandByAccount.get(account.id)?.name ?? null,
      providerKey: evaluation.providerKey,
      eligible,
      eligibilityCode: eligible ? null : (account.isActive ? evaluation.code : 'account_inactive'),
      eligibilityReason: eligible ? null : (account.isActive ? evaluation.reason : 'Account is inactive or disconnected.'),
      enabled: state?.enabled ?? true,
      syncFrequencyMinutes: state?.syncFrequencyMinutes ?? 360,
      backfillStatus,
      backfillWindowStart: state?.backfillWindowStart ? isoDate(state.backfillWindowStart) : null,
      backfillWindowEnd: state?.backfillWindowEnd ? isoDate(state.backfillWindowEnd) : null,
      backfillStartedAt: state?.backfillStartedAt ? state.backfillStartedAt.toISOString() : null,
      backfillCompletedAt: state?.backfillCompletedAt ? state.backfillCompletedAt.toISOString() : null,
      backfillCancelRequestedAt: state?.backfillCancelRequestedAt ? state.backfillCancelRequestedAt.toISOString() : null,
      cursorPresent,
      retentionDays: evaluation.capability?.maxBackfillDays ?? null,
      retentionNote: evaluation.capability?.retention ?? 'Provider retention not documented.',
      postsDiscovered: Number(content?.total ?? 0),
      postsImported: Number(content?.imported ?? 0),
      metricsRetrieved: Number(metric?.metrics ?? 0),
      earliestContentDate: dbDateToIso(content?.earliest),
      earliestMetricDate: dbDateToIso(metric?.earliest),
      lastSuccessAt: state?.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
      lastAttemptAt: state?.lastAttemptAt ? state.lastAttemptAt.toISOString() : null,
      lastErrorCode: state?.lastErrorCode ?? null,
      lastErrorMessage: state?.lastErrorMessage ?? null,
      canStart: eligible && !['QUEUED', 'RUNNING', 'CANCELLING'].includes(backfillStatus),
      canResume: eligible && ['PARTIAL', 'FAILED', 'CANCELLED', 'SKIPPED'].includes(backfillStatus) && cursorPresent,
      canCancel,
    }
  })
  const statusFilter = params.status && BODY_STATUSES.includes(params.status.toUpperCase()) ? params.status.toUpperCase() : null
  const filtered = statusFilter ? items.filter(item => item.backfillStatus === statusFilter) : items
  const page = Number.isFinite(params.page) && (params.page ?? 0) > 0 ? Math.floor(params.page as number) : 1
  const pageSize = Number.isFinite(params.pageSize) && (params.pageSize ?? 0) > 0
    ? Math.min(100, Math.floor(params.pageSize as number))
    : 25
  const start = (page - 1) * pageSize
  const isActiveBackfill = (item: AnalyticsBackfillAccountProgress) =>
    ['QUEUED', 'RUNNING', 'CANCELLING'].includes(item.backfillStatus) ||
    (item.backfillStatus === 'PARTIAL' && (item.cursorPresent || !item.backfillCompletedAt))
  const summary = {
    accounts: items.length,
    eligible: items.filter(item => item.eligible).length,
    inProgress: items.filter(isActiveBackfill).length,
    completed: items.filter(item => item.backfillStatus === 'COMPLETED').length,
    partial: items.filter(item => item.backfillStatus === 'PARTIAL' && !isActiveBackfill(item)).length,
    failed: items.filter(item => item.backfillStatus === 'FAILED').length,
    cancelled: items.filter(item => item.backfillStatus === 'CANCELLED').length,
    neverStarted: items.filter(item => item.backfillStatus === 'IDLE').length,
  }
  return {
    generatedAt: now.toISOString(),
    note: 'Historical backfill uses provider retention limits and resumable cursors where supported. Lifetime content metrics retrieved today are stored as snapshots, not reconstructed daily history. Postify-published posts are deduplicated by provider content id.',
    summary,
    items: filtered.slice(start, start + pageSize),
    pagination: { page, pageSize, total: filtered.length, hasMore: start + pageSize < filtered.length },
    filters: {
      brandId: params.brandId?.trim() || null,
      platform: params.platform?.trim().toUpperCase() || null,
      accountId: params.accountId?.trim() || null,
      status: statusFilter,
    },
  }
}

export interface BackfillActionInput {
  owner: { id: string; email?: string | null }
  action: BackfillAction
  accountId?: string | null
  brandId?: string | null
  platform?: string | null
  from?: string | null
  to?: string | null
  env?: Record<string, string | undefined>
  now?: Date
  queue?: Bull.Queue
}

export async function runBackfillAction(input: BackfillActionInput): Promise<{
  ok: true
  action: BackfillAction
  queued: Array<{ accountId: string; accountName: string; providerKey: string | null; windowStart?: string; windowEnd?: string; jobId: string | null }>
  cancelled: Array<{ accountId: string; accountName: string; backfillStatus: string }>
  skipped: Array<{ accountId: string; accountName: string; code: string; reason: string }>
}> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const from = input.from?.trim() || null
  const to = input.to?.trim() || null
  if (from && !isValidIsoDate(from)) throw new AnalyticsSyncError('from must be YYYY-MM-DD.', 'invalid_window_start', 400)
  if (to && !isValidIsoDate(to)) throw new AnalyticsSyncError('to must be YYYY-MM-DD.', 'invalid_window_end', 400)
  if (from && to && from > to) throw new AnalyticsSyncError('from must be on or before to.', 'invalid_window_order', 400)

  const { accounts, brandByAccount, groups } = await loadOwnerAccounts(input.owner)
  const scoped = filterAccounts(accounts, brandByAccount, {
    accountId: input.accountId,
    brandId: input.brandId,
    platform: input.platform,
  }, groups)
  const queued: Array<{ accountId: string; accountName: string; providerKey: string | null; windowStart?: string; windowEnd?: string; jobId: string | null }> = []
  const cancelled: Array<{ accountId: string; accountName: string; backfillStatus: string }> = []
  const skipped: Array<{ accountId: string; accountName: string; code: string; reason: string }> = []

  if (input.action === 'cancel') {
    for (const account of scoped) {
      const state = await prisma.analyticsSyncState.findUnique({ where: { socialAccountId: account.id } })
      if (!state || ['IDLE', 'COMPLETED', 'CANCELLED'].includes(state.backfillStatus)) {
        skipped.push({ accountId: account.id, accountName: account.name, code: 'no_active_backfill', reason: 'No active historical backfill to cancel.' })
        continue
      }
      const updated = await prisma.analyticsSyncState.update({
        where: { socialAccountId: account.id },
        data: {
          backfillCancelRequestedAt: now,
          backfillStatus: state.backfillStatus === 'QUEUED' ? 'CANCELLING' : 'CANCELLING',
        },
        select: { backfillStatus: true },
      })
      cancelled.push({ accountId: account.id, accountName: account.name, backfillStatus: updated.backfillStatus })
    }
    return { ok: true, action: input.action, queued, cancelled, skipped }
  }

  const maxAccountsRaw = Number(env.ANALYTICS_MAX_BACKFILL_ACCOUNTS)
  const maxAccounts = Number.isFinite(maxAccountsRaw) && maxAccountsRaw > 0 ? Math.min(500, Math.floor(maxAccountsRaw)) : 100
  let accepted = 0
  for (const account of scoped) {
    const evaluation = evaluateAccountCapability(account, env)
    if (!account.isActive || !evaluation.available || !evaluation.providerKey || !evaluation.capability) {
      skipped.push({
        accountId: account.id,
        accountName: account.name,
        code: account.isActive ? evaluation.code : 'account_inactive',
        reason: account.isActive ? evaluation.reason : 'Account is inactive or disconnected.',
      })
      continue
    }
    if (accepted >= maxAccounts) {
      skipped.push({ accountId: account.id, accountName: account.name, code: 'backfill_account_limit', reason: `Backfill queue limit of ${maxAccounts} accounts per request reached.` })
      continue
    }
    const state = await prisma.analyticsSyncState.findUnique({ where: { socialAccountId: account.id } })
    if (input.action === 'resume') {
      const status = state?.backfillStatus ?? 'IDLE'
      if (['IDLE', 'COMPLETED', 'QUEUED', 'RUNNING', 'CANCELLING'].includes(status)) {
        skipped.push({
          accountId: account.id,
          accountName: account.name,
          code: 'backfill_not_incomplete',
          reason: 'Historical backfill is not incomplete or resumable.',
        })
        continue
      }
      if (status === 'PARTIAL' && !state?.cursor && state?.backfillCompletedAt) {
        skipped.push({
          accountId: account.id,
          accountName: account.name,
          code: 'backfill_completed_with_warnings',
          reason: 'Historical backfill finished with provider warnings; no resumable cursor remains.',
        })
        continue
      }
    }
    const savedStart = state?.backfillWindowStart ? isoDate(state.backfillWindowStart) : null
    const savedEnd = state?.backfillWindowEnd ? isoDate(state.backfillWindowEnd) : null
    const useSavedWindow = input.action === 'resume' && !from && !to && savedStart && savedEnd
    let window
    try {
      window = resolveSyncWindow({
        mode: 'BACKFILL',
        providerKey: evaluation.providerKey,
        maxBackfillDays: evaluation.capability.maxBackfillDays,
        state,
        windowStart: useSavedWindow ? savedStart : (from ?? undefined),
        windowEnd: useSavedWindow ? savedEnd : (to ?? undefined),
        env,
        now,
      })
    } catch (error) {
      skipped.push({
        accountId: account.id,
        accountName: account.name,
        code: error instanceof AnalyticsSyncError ? error.code : 'invalid_window',
        reason: error instanceof Error ? error.message : 'Invalid backfill window.',
      })
      continue
    }
    const windowStart = dateAtUtcMidnight(window.startDate)
    const windowEnd = dateAtUtcMidnight(window.endDate)
    const resetCursor = input.action === 'start'
    await prisma.analyticsSyncState.upsert({
      where: { socialAccountId: account.id },
      create: {
        socialAccountId: account.id,
        backfillStatus: 'QUEUED',
        backfillWindowStart: windowStart,
        backfillWindowEnd: windowEnd,
        backfillCancelRequestedAt: null,
        backfillCompletedAt: null,
      },
      update: {
        enabled: true,
        backfillStatus: 'QUEUED',
        backfillWindowStart: windowStart,
        backfillWindowEnd: windowEnd,
        backfillCancelRequestedAt: null,
        backfillCompletedAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorAt: null,
        ...(resetCursor ? { cursor: Prisma.DbNull, backfillStartedAt: null } : {}),
      },
    })
    const job = await enqueueAccountSync(account.id, {
      mode: 'BACKFILL',
      windowStart: window.startDate,
      windowEnd: window.endDate,
      force: true,
      chunk: 0,
      jobId: `analytics:backfill:${input.action}:${account.id}:${window.startDate}:${window.endDate}:${Math.floor(now.getTime() / 60_000)}`,
    }, input.queue)
    accepted++
    queued.push({
      accountId: account.id,
      accountName: account.name,
      providerKey: evaluation.providerKey,
      windowStart: window.startDate,
      windowEnd: window.endDate,
      jobId: job.jobId,
    })
  }
  return { ok: true, action: input.action, queued, cancelled, skipped }
}

export function defaultBackfillWindow(env: Record<string, string | undefined> = process.env, now: Date = new Date()): { from: string; to: string } {
  const daysRaw = Number(env.ANALYTICS_BACKFILL_DAYS)
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.floor(daysRaw) : 90
  const to = todayUtc(now)
  return { from: addDaysIso(to, -(days - 1)), to }
}
