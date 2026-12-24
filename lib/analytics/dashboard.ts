import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { formatDayLabel } from '../day-label'
import {
  COMPARISON_METRIC_KEYS,
  KPI_METRIC_KEYS,
  summarizeMetrics,
  type AccountMetricValues,
  type MetricSummary,
} from './aggregate'
import { parseInternalBrands, resolveBrandGroups, type BrandGroup } from './brands'
import { EXPECTED_METRIC_KEYS, staleThresholdHours } from './portfolio'
import type {
  AnalyticsAccountOption,
  AnalyticsBrandOption,
  AnalyticsComparisonRow,
  AnalyticsChangeDiagnostic,
  AnalyticsDashboardResponse,
  AnalyticsFreshnessAccount,
  AnalyticsMetricSeries,
  AnalyticsPeriodInfo,
  AnalyticsPublishingSummary,
  AnalyticsSeriesPoint,
  AnalyticsTopContentRow,
} from './contracts'
import { DAY_MS, addDaysIso, dateAtUtcMidnight, daysInclusive, isValidIsoDate, isoDate, todayUtc } from './dates'
import { METRIC_DEFINITIONS, getMetricDefinition, type CanonicalMetricKey } from './metrics'
import { evaluateAccountCapability, providerKeyForAccount, providerSummaryMatrix } from './providers'

const MAX_RANGE_DAYS = 730

export class AnalyticsQueryError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'AnalyticsQueryError'
    this.code = code
    this.status = status
  }
}

export interface DashboardFilters {
  from?: string
  to?: string
  brandId?: string
  platform?: string
  accountId?: string
  brandsPage?: string
  brandsPageSize?: string
  freshnessPage?: string
  freshnessPageSize?: string
  contentPage?: string
  contentPageSize?: string
  includeAccounts?: string
  accountsPage?: string
  accountsPageSize?: string
}

export interface DashboardPaginationInput {
  brandsPage: number
  brandsPageSize: number
  freshnessPage: number
  freshnessPageSize: number
  contentPage: number
  contentPageSize: number
  accountsPage: number
  accountsPageSize: number
}

function positiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(max, Math.floor(parsed))
}

function resolvePagination(filters: DashboardFilters): DashboardPaginationInput {
  return {
    brandsPage: positiveInt(filters.brandsPage, 1, 1_000_000),
    brandsPageSize: positiveInt(filters.brandsPageSize, 20, 100),
    freshnessPage: positiveInt(filters.freshnessPage, 1, 1_000_000),
    freshnessPageSize: positiveInt(filters.freshnessPageSize, 20, 100),
    contentPage: positiveInt(filters.contentPage, 1, 1_000_000),
    contentPageSize: positiveInt(filters.contentPageSize, 10, 50),
    accountsPage: positiveInt(filters.accountsPage, 1, 1_000_000),
    accountsPageSize: positiveInt(filters.accountsPageSize, 50, 100),
  }
}

interface AccountScope {
  ownerId: string
  accountIds: string[]
  allOwned: boolean
}

function scopeWhere(scope: AccountScope): Prisma.Sql {
  if (scope.allOwned) {
    return Prisma.sql`"socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${scope.ownerId})`
  }
  if (scope.accountIds.length === 0) return Prisma.sql`FALSE`
  return Prisma.sql`"socialAccountId" IN (${Prisma.join(scope.accountIds)})`
}

type AccountRow = {
  id: string
  userId: string
  platform: string
  accountType: string
  externalId: string
  name: string
  handle: string | null
  avatarUrl: string | null
  pageId: string | null
  accessToken: string
  refreshToken: string | null
  pageToken: string | null
  tokenExpiry: Date | null
  scopes: string[]
  isActive: boolean
  brandId: string | null
}

function resolvePeriod(filters: DashboardFilters, now: Date): AnalyticsPeriodInfo {
  const to = filters.to?.trim() || todayUtc(now)
  const from = filters.from?.trim() || addDaysIso(to, -29)
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    throw new AnalyticsQueryError('Date filters must be valid YYYY-MM-DD dates.', 'invalid_date', 400)
  }
  if (from > to) throw new AnalyticsQueryError('Start date must be on or before end date.', 'invalid_date_range', 400)
  const days = daysInclusive(from, to)
  if (days > MAX_RANGE_DAYS) {
    throw new AnalyticsQueryError(`Date range cannot exceed ${MAX_RANGE_DAYS} days.`, 'date_range_too_large', 400)
  }
  const previousTo = addDaysIso(from, -1)
  const previousFrom = addDaysIso(previousTo, -(days - 1))
  return {
    from,
    to,
    days,
    previous: { from: previousFrom, to: previousTo, days },
    timezone: 'UTC',
  }
}

function dbDateToIso(value: unknown): string | null {
  if (typeof value === 'string') {
    const date = value.slice(0, 10)
    return isValidIsoDate(date) ? date : null
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return isoDate(value)
  return null
}

async function queryFlowTotals(scope: AccountScope, from: string, to: string): Promise<Array<{ socialAccountId: string; metricKey: string; value: number; days: number }>> {
  if (!scope.allOwned && scope.accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ socialAccountId: string; metricKey: string; value: number | string; days: number | string }>>(Prisma.sql`
    WITH per_day AS (
      SELECT "socialAccountId", "metricKey", "metricDate", SUM(value)::float8 AS value
      FROM "MetricDailyAggregate"
      WHERE ${scopeWhere(scope)}
        AND "metricDate" >= ${dateAtUtcMidnight(from)}
        AND "metricDate" <= ${dateAtUtcMidnight(to)}
        AND "metricKey" <> 'ENGAGEMENT_RATE'
      GROUP BY "socialAccountId", "metricKey", "metricDate"
    )
    SELECT "socialAccountId", "metricKey", SUM(value)::float8 AS value, COUNT(*)::int AS days
    FROM per_day
    GROUP BY "socialAccountId", "metricKey"
  `)
  return rows
    .map(row => ({ ...row, value: Number(row.value), days: Number(row.days) }))
    .filter(row => Number.isFinite(row.value) && Number.isFinite(row.days))
}

interface FollowerSnapshotRow {
  socialAccountId: string
  value: number
  snapshotDate: string
}

async function queryLatestFollowerSnapshots(scope: AccountScope, endDate: string, before = false): Promise<Map<string, FollowerSnapshotRow>> {
  const out = new Map<string, FollowerSnapshotRow>()
  if (!scope.allOwned && scope.accountIds.length === 0) return out
  const end = dateAtUtcMidnight(endDate)
  const rows = await prisma.$queryRaw<Array<{ socialAccountId: string; value: number | string; snapshotDate: unknown }>>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountId")
      "socialAccountId", value, "snapshotDate"
    FROM "AccountMetricSnapshot"
    WHERE ${scopeWhere(scope)}
      AND "metricKey" = 'FOLLOWERS'
      AND "snapshotDate" ${before ? Prisma.sql`<` : Prisma.sql`<=`} ${end}
    ORDER BY "socialAccountId", "snapshotDate" DESC, "capturedAt" DESC, id DESC
  `)
  for (const row of rows) {
    const snapshotDate = dbDateToIso(row.snapshotDate)
    const value = Number(row.value)
    if (!snapshotDate || !Number.isFinite(value)) continue
    out.set(row.socialAccountId, { socialAccountId: row.socialAccountId, value, snapshotDate })
  }
  return out
}

async function queryPublishingCounts(scope: AccountScope, from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!scope.allOwned && scope.accountIds.length === 0) return out
  const endExclusive = new Date(dateAtUtcMidnight(to).getTime() + DAY_MS)
  const rows = await prisma.postTarget.groupBy({
    by: ['socialAccountId'],
    where: {
      ...(scope.allOwned ? { socialAccount: { userId: scope.ownerId } } : { socialAccountId: { in: scope.accountIds } }),
      status: 'SUCCESS',
      publishedAt: { gte: dateAtUtcMidnight(from), lt: endExclusive },
      post: { userId: scope.ownerId },
    },
    _count: { _all: true },
  })
  for (const row of rows) out.set(row.socialAccountId, row._count._all)
  return out
}

async function queryPublishingDaily(scope: AccountScope, from: string, to: string): Promise<Array<{ date: string; count: number }>> {
  if (!scope.allOwned && scope.accountIds.length === 0) return []
  const endExclusive = new Date(dateAtUtcMidnight(to).getTime() + DAY_MS)
  const accountCondition = scope.allOwned
    ? Prisma.sql`EXISTS (SELECT 1 FROM "SocialAccount" a WHERE a.id = t."socialAccountId" AND a."userId" = ${scope.ownerId})`
    : Prisma.sql`t."socialAccountId" IN (${Prisma.join(scope.accountIds)})`
  const rows = await prisma.$queryRaw<Array<{ date: string; count: number | bigint }>>(Prisma.sql`
    SELECT to_char(t."publishedAt", 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
    FROM "PostTarget" t
    JOIN "Post" p ON p.id = t."postId"
    WHERE p."userId" = ${scope.ownerId}
      AND ${accountCondition}
      AND t.status = 'SUCCESS'
      AND t."publishedAt" >= ${dateAtUtcMidnight(from)}
      AND t."publishedAt" < ${endExclusive}
    GROUP BY 1
    ORDER BY 1 ASC
  `)
  return rows.map(row => ({ date: String(row.date), count: Number(row.count) }))
}

async function queryFlowDailySeries(scope: AccountScope, from: string, to: string): Promise<Array<{ date: string; metricKey: string; value: number }>> {
  if (!scope.allOwned && scope.accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ date: string; metricKey: string; value: number | string }>>(Prisma.sql`
    SELECT to_char("metricDate", 'YYYY-MM-DD') AS date, "metricKey", SUM(value)::float8 AS value
    FROM "MetricDailyAggregate"
    WHERE ${scopeWhere(scope)}
      AND "metricDate" >= ${dateAtUtcMidnight(from)}
      AND "metricDate" <= ${dateAtUtcMidnight(to)}
      AND "metricKey" <> 'ENGAGEMENT_RATE'
    GROUP BY 1, 2
    ORDER BY 1 ASC
  `)
  return rows
    .map(row => ({ date: String(row.date), metricKey: row.metricKey, value: Number(row.value) }))
    .filter(row => isValidIsoDate(row.date) && Number.isFinite(row.value))
}

async function queryFollowerSeries(scope: AccountScope, from: string, to: string): Promise<AnalyticsSeriesPoint[]> {
  if (!scope.allOwned && scope.accountIds.length === 0) return []
  const snapshotAccountCondition = scope.allOwned
    ? Prisma.sql`s."socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${scope.ownerId})`
    : Prisma.sql`s."socialAccountId" IN (${Prisma.join(scope.accountIds)})`
  const rows = await prisma.$queryRaw<Array<{ date: string; value: number | string }>>(Prisma.sql`
    WITH ranked AS (
      SELECT s."socialAccountId", s."snapshotDate", s.value,
             ROW_NUMBER() OVER (
               PARTITION BY s."socialAccountId", s."snapshotDate"
               ORDER BY s."capturedAt" DESC, s.id DESC
             ) AS rn
      FROM "AccountMetricSnapshot" s
      WHERE ${snapshotAccountCondition}
        AND s."metricKey" = 'FOLLOWERS'
        AND s."snapshotDate" >= ${dateAtUtcMidnight(from)}
        AND s."snapshotDate" <= ${dateAtUtcMidnight(to)}
    )
    SELECT to_char("snapshotDate", 'YYYY-MM-DD') AS date, SUM(value)::float8 AS value
    FROM ranked
    WHERE rn = 1
    GROUP BY 1
    ORDER BY 1 ASC
  `)
  return rows
    .map(row => ({ date: String(row.date), value: Number(row.value) }))
    .filter(row => isValidIsoDate(row.date) && Number.isFinite(row.value))
}

interface TopContentRawRow {
  id: string
  socialAccountId: string
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: Date | string | null
  source: string
  metricKey: string
  value: number | string
  snapshotDate: unknown
}

async function queryTopContent(
  scope: AccountScope,
  period: AnalyticsPeriodInfo,
  limit: number,
  offset: number,
): Promise<{ rows: TopContentRawRow[]; hasMore: boolean }> {
  if (!scope.allOwned && scope.accountIds.length === 0) return { rows: [], hasMore: false }
  const fromDate = dateAtUtcMidnight(period.from)
  const toDate = dateAtUtcMidnight(period.to)
  const toEndExclusive = new Date(toDate.getTime() + DAY_MS)
  const contentAccountCondition = scope.allOwned
    ? Prisma.sql`c."socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${scope.ownerId})`
    : Prisma.sql`c."socialAccountId" IN (${Prisma.join(scope.accountIds)})`
  const rows = await prisma.$queryRaw<TopContentRawRow[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (s."contentId", s."metricKey", s."providerMetric")
        s."contentId", s."metricKey", s."providerMetric", s.value, s."snapshotDate"
      FROM "ContentMetricSnapshot" s
      JOIN "AnalyticsContent" c ON c.id = s."contentId"
      WHERE ${contentAccountCondition}
        AND s."snapshotDate" <= ${toDate}
      ORDER BY s."contentId", s."metricKey", s."providerMetric", s."snapshotDate" DESC, s."capturedAt" DESC
    ),
    aggregated AS (
      SELECT "contentId", "metricKey",
        CASE WHEN "metricKey" = 'ENGAGEMENT_RATE' THEN MAX(value) ELSE SUM(value) END AS value,
        MAX("snapshotDate") AS "snapshotDate"
      FROM latest
      GROUP BY "contentId", "metricKey"
    ),
    active_content AS (
      SELECT c.id
      FROM "AnalyticsContent" c
      WHERE ${contentAccountCondition}
        AND (
          (c."publishedAt" >= ${fromDate} AND c."publishedAt" < ${toEndExclusive})
          OR EXISTS (
            SELECT 1 FROM "ContentMetricSnapshot" x
            WHERE x."contentId" = c.id
              AND x."snapshotDate" >= ${fromDate}
              AND x."snapshotDate" <= ${toDate}
          )
        )
    ),
    scored AS (
      SELECT c.id,
        COALESCE(MAX(CASE WHEN a."metricKey" = 'ENGAGEMENTS' THEN a.value END),
          COALESCE(MAX(CASE WHEN a."metricKey" = 'LIKES' THEN a.value END), 0) +
          COALESCE(MAX(CASE WHEN a."metricKey" = 'COMMENTS' THEN a.value END), 0) +
          COALESCE(MAX(CASE WHEN a."metricKey" = 'SHARES' THEN a.value END), 0) +
          COALESCE(MAX(CASE WHEN a."metricKey" = 'SAVES' THEN a.value END), 0)
        ) AS score,
        MAX(ac."publishedAt") AS published_at
      FROM active_content c
      JOIN "AnalyticsContent" ac ON ac.id = c.id
      JOIN aggregated a ON a."contentId" = c.id
      GROUP BY c.id
      ORDER BY score DESC, published_at DESC NULLS LAST, c.id ASC
      LIMIT ${limit + 1} OFFSET ${offset}
    )
    SELECT c.id, c."socialAccountId", c."providerContentId", c."providerUrl", c."caption",
           c."mediaType", c."publishedAt", c.source, a."metricKey", a.value, a."snapshotDate"
    FROM scored s
    JOIN "AnalyticsContent" c ON c.id = s.id
    JOIN aggregated a ON a."contentId" = c.id
    ORDER BY s.score DESC, c."publishedAt" DESC NULLS LAST, c.id ASC
  `)
  const ids: string[] = []
  for (const row of rows) {
    if (!ids.includes(row.id)) ids.push(row.id)
  }
  const hasMore = ids.length > limit
  if (!hasMore) return { rows, hasMore: false }
  const allowedIds = new Set(ids.slice(0, limit))
  return { rows: rows.filter(row => allowedIds.has(row.id)), hasMore: true }
}

interface LatestRunRow {
  socialAccountId: string
  status: string
  startedAt: unknown
  completedAt: unknown
  errorCode: string | null
  errorMessage: string | null
}

async function queryLatestRuns(scope: AccountScope): Promise<Map<string, LatestRunRow>> {
  const out = new Map<string, LatestRunRow>()
  if (!scope.allOwned && scope.accountIds.length === 0) return out
  const rows = await prisma.$queryRaw<LatestRunRow[]>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountId")
      "socialAccountId", status, "startedAt", "completedAt", "errorCode", "errorMessage"
    FROM "AnalyticsSyncRun"
    WHERE ${scopeWhere(scope)}
    ORDER BY "socialAccountId", "startedAt" DESC, id DESC
  `)
  for (const row of rows) out.set(row.socialAccountId, row)
  return out
}

interface SyncStateRow {
  socialAccountId: string
  enabled: boolean
  syncFrequencyMinutes: number
  lastAttemptAt: Date | string | null
  lastSuccessAt: Date | string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  lastErrorAt: Date | string | null
}

async function querySyncStates(scope: AccountScope): Promise<SyncStateRow[]> {
  if (!scope.allOwned && scope.accountIds.length === 0) return []
  return prisma.$queryRaw<SyncStateRow[]>(Prisma.sql`
    SELECT "socialAccountId", enabled, "syncFrequencyMinutes", "lastAttemptAt", "lastSuccessAt",
           "lastErrorCode", "lastErrorMessage", "lastErrorAt"
    FROM "AnalyticsSyncState"
    WHERE ${scopeWhere(scope)}
  `)
}

function hasAnyProviderMetric(values: AccountMetricValues): boolean {
  const hasFlowOrSnapshot = Object.entries(values.current).some(([metricKey, value]) =>
    metricKey !== 'PUBLISHING_ACTIVITY' && typeof value === 'number' && Number.isFinite(value),
  )
  return hasFlowOrSnapshot || values.reachCurrent === true
}

function timestampToIso(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value === 'string') {
    const time = Date.parse(value)
    return Number.isFinite(time) ? new Date(time).toISOString() : null
  }
  return null
}

function buildAccountMetricValues(input: {
  accounts: AccountRow[]
  currentFlow: Array<{ socialAccountId: string; metricKey: string; value: number; days: number }>
  previousFlow: Array<{ socialAccountId: string; metricKey: string; value: number; days: number }>
  latestCurrent: Map<string, FollowerSnapshotRow>
  latestPrevious: Map<string, FollowerSnapshotRow>
  baselinePrevious: Map<string, FollowerSnapshotRow>
  publishingCurrent: Map<string, number>
  publishingPrevious: Map<string, number>
  period: AnalyticsPeriodInfo
}): AccountMetricValues[] {
  const {
    accounts, currentFlow, previousFlow,
    latestCurrent, latestPrevious, baselinePrevious, publishingCurrent, publishingPrevious, period,
  } = input
  const flowCurrentByAccount = new Map<string, Map<string, { value: number; days: number }>>()
  for (const row of currentFlow) {
    if (!flowCurrentByAccount.has(row.socialAccountId)) flowCurrentByAccount.set(row.socialAccountId, new Map())
    flowCurrentByAccount.get(row.socialAccountId)!.set(row.metricKey, { value: row.value, days: row.days })
  }
  const flowPreviousByAccount = new Map<string, Map<string, { value: number; days: number }>>()
  for (const row of previousFlow) {
    if (!flowPreviousByAccount.has(row.socialAccountId)) flowPreviousByAccount.set(row.socialAccountId, new Map())
    flowPreviousByAccount.get(row.socialAccountId)!.set(row.metricKey, { value: row.value, days: row.days })
  }
  const reachCurrent = new Set(currentFlow.filter(row => row.metricKey === 'REACH').map(row => row.socialAccountId))
  const reachPrevious = new Set(previousFlow.filter(row => row.metricKey === 'REACH').map(row => row.socialAccountId))

  return accounts.map(account => {
    const current: Partial<Record<CanonicalMetricKey, number | null>> = {}
    const previous: Partial<Record<CanonicalMetricKey, number | null>> = {}
    const dayCoverage: Partial<Record<CanonicalMetricKey, { current: number | null; previous: number | null }>> = {}
    const currentRows = flowCurrentByAccount.get(account.id)
    const previousRows = flowPreviousByAccount.get(account.id)
    const keys = new Set([...(currentRows?.keys() ?? []), ...(previousRows?.keys() ?? [])])
    for (const metricKey of keys) {
      const def = getMetricDefinition(metricKey)
      if (!def) continue
      if (def.periodPolicy !== 'SUM') continue
      const cur = currentRows?.get(metricKey)
      const prev = previousRows?.get(metricKey)
      if (cur) current[def.key] = cur.value
      if (prev) previous[def.key] = prev.value
      dayCoverage[def.key] = { current: cur?.days ?? null, previous: prev?.days ?? null }
    }

    const currentSnapshot = latestCurrent.get(account.id)
    const previousSnapshot = latestPrevious.get(account.id)
    const previousBaseline = baselinePrevious.get(account.id)
    current.FOLLOWERS = currentSnapshot ? currentSnapshot.value : null
    previous.FOLLOWERS = previousSnapshot ? previousSnapshot.value : null
    current.FOLLOWER_GAINS ??= null
    previous.FOLLOWER_GAINS ??= null
    current.FOLLOWER_LOSSES ??= null
    previous.FOLLOWER_LOSSES ??= null

    // Net growth requires a snapshot captured during the period and a baseline
    // before period start. Missing either side yields null, never 0.
    const currentSnapshotInside = currentSnapshot && currentSnapshot.snapshotDate >= period.from && currentSnapshot.snapshotDate <= period.to
    const currentBaseline = latestPrevious.get(account.id)
    current.NET_FOLLOWER_GROWTH = currentSnapshotInside && currentBaseline
      ? currentSnapshot.value - currentBaseline.value
      : null
    const previousSnapshotInside = previousSnapshot && previousSnapshot.snapshotDate >= period.previous.from && previousSnapshot.snapshotDate <= period.previous.to
    previous.NET_FOLLOWER_GROWTH = previousSnapshotInside && previousBaseline
      ? previousSnapshot.value - previousBaseline.value
      : null

    current.PUBLISHING_ACTIVITY = publishingCurrent.get(account.id) ?? 0
    previous.PUBLISHING_ACTIVITY = publishingPrevious.get(account.id) ?? 0

    return {
      accountId: account.id,
      platform: account.platform,
      brandId: account.brandId,
      current,
      previous,
      dayCoverage,
      reachCurrent: reachCurrent.has(account.id),
      reachPrevious: reachPrevious.has(account.id),
    }
  })
}

function seriesFor(
  key: CanonicalMetricKey,
  points: AnalyticsSeriesPoint[],
  aggregation: AnalyticsMetricSeries['aggregation'],
  caveat: string | null,
): AnalyticsMetricSeries {
  const definition = METRIC_DEFINITIONS[key]
  return {
    metricKey: key,
    label: definition.label,
    unit: definition.unit,
    aggregation,
    caveat,
    points,
  }
}

function toSummaryMetrics(summaries: MetricSummary[]): AnalyticsComparisonRow['metrics'] {
  const out: AnalyticsComparisonRow['metrics'] = {}
  for (const summary of summaries) {
    out[summary.metricKey] = {
      label: summary.label,
      unit: summary.unit,
      value: summary.value,
      delta: summary.delta,
      deltaPct: summary.deltaPct,
      comparable: summary.comparable,
      comparisonReason: summary.comparisonReason,
      coverage: summary.coverage,
    }
  }
  return out
}

function buildComparisonRow(
  id: string,
  label: string,
  subtitle: string | null,
  accounts: AccountMetricValues[],
  period: AnalyticsPeriodInfo,
  freshness: {
    accountsWithData: number
    accountsTotal: number
    lastSuccessAt: string | null
    blockedAccounts: number
  },
  extra: { platform?: string; brandId?: string; accountId?: string } = {},
): AnalyticsComparisonRow {
  const summaries = summarizeMetrics(accounts, {
    periodDays: period.days,
    previousPeriodDays: period.previous.days,
    metricKeys: COMPARISON_METRIC_KEYS,
  })
  return {
    id,
    label,
    subtitle,
    ...(extra.platform ? { platform: extra.platform } : {}),
    ...(extra.brandId ? { brandId: extra.brandId } : {}),
    ...(extra.accountId ? { accountId: extra.accountId } : {}),
    accountCount: accounts.length,
    metrics: toSummaryMetrics(summaries),
    freshness,
  }
}

async function buildPublishingSection(input: {
  scope: AccountScope
  period: AnalyticsPeriodInfo
}): Promise<AnalyticsPublishingSummary> {
  const { scope, period } = input
  const ownerId = scope.ownerId
  const accountIds = scope.accountIds
  const allOwned = scope.allOwned
  const fromDate = dateAtUtcMidnight(period.from)
  const toEnd = new Date(dateAtUtcMidnight(period.to).getTime() + DAY_MS)
  const scopedTargetFilter = allOwned
    ? { socialAccount: { userId: ownerId } }
    : (accountIds.length > 0 ? { socialAccountId: { in: accountIds } } : null)
  const accountFilter = scopedTargetFilter ?? { socialAccount: { userId: ownerId } }
  const postHasTarget = scopedTargetFilter ? { some: scopedTargetFilter } : undefined

  const [
    totalPosts,
    publishedInPeriod,
    scheduledNow,
    failedTargets,
    successTargets,
    recentPosts,
    platformBreakdown,
    chartRows,
  ] = await Promise.all([
    prisma.post.count({
      where: {
        userId: ownerId,
        ...(postHasTarget ? { targets: postHasTarget } : {}),
      },
    }),
    prisma.post.count({
      where: {
        userId: ownerId,
        status: { in: ['PUBLISHED', 'PARTIAL'] },
        publishedAt: { gte: fromDate, lt: toEnd },
        ...(postHasTarget ? { targets: postHasTarget } : {}),
      },
    }),
    prisma.post.count({
      where: {
        userId: ownerId,
        status: 'SCHEDULED',
        ...(postHasTarget ? { targets: postHasTarget } : {}),
      },
    }),
    prisma.postTarget.count({
      where: {
        status: 'FAILED',
        ...accountFilter,
        post: { userId: ownerId, createdAt: { gte: fromDate, lt: toEnd } },
      },
    }),
    prisma.postTarget.count({
      where: {
        status: 'SUCCESS',
        ...accountFilter,
        post: { userId: ownerId },
        publishedAt: { gte: fromDate, lt: toEnd },
      },
    }),
    prisma.post.findMany({
      where: {
        userId: ownerId,
        status: { in: ['PUBLISHED', 'PARTIAL', 'FAILED'] },
        ...(postHasTarget ? { targets: postHasTarget } : {}),
      },
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      take: 5,
      include: {
        targets: {
          include: { socialAccount: { select: { platform: true, name: true } } },
        },
      },
    }),
    prisma.postTarget.groupBy({
      by: ['socialAccountId'],
      where: {
        status: 'SUCCESS',
        ...accountFilter,
        post: { userId: ownerId },
        publishedAt: { gte: fromDate, lt: toEnd },
      },
      _count: { _all: true },
    }),
    (() => {
      if (!allOwned && accountIds.length === 0) return Promise.resolve([])
      const accountCondition = allOwned
        ? Prisma.sql`EXISTS (SELECT 1 FROM "SocialAccount" a WHERE a.id = t."socialAccountId" AND a."userId" = ${ownerId})`
        : Prisma.sql`t."socialAccountId" IN (${Prisma.join(accountIds)})`
      return prisma.$queryRaw<Array<{ date: string; count: number | bigint }>>(Prisma.sql`
        SELECT to_char(t."publishedAt", 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
        FROM "PostTarget" t
        JOIN "Post" p ON p.id = t."postId"
        WHERE p."userId" = ${ownerId}
          AND ${accountCondition}
          AND t.status = 'SUCCESS'
          AND t."publishedAt" >= ${fromDate}
          AND t."publishedAt" < ${toEnd}
        GROUP BY 1
        ORDER BY 1 ASC
      `).then(rows => rows.map(row => ({ date: String(row.date), count: Number(row.count) })))
    })(),
  ])

  const accountIdsForBreakdown = platformBreakdown.map((row: { socialAccountId: string }) => row.socialAccountId)
  const accounts = accountIdsForBreakdown.length > 0
    ? await prisma.socialAccount.findMany({
        where: { id: { in: accountIdsForBreakdown } },
        select: { id: true, platform: true, name: true },
      })
    : []
  const accountById = new Map(accounts.map(account => [account.id, account]))
  const platformStats: AnalyticsPublishingSummary['platformStats'] = {}
  for (const row of platformBreakdown as Array<{ socialAccountId: string; _count: { _all: number } }>) {
    const account = accountById.get(row.socialAccountId)
    if (!account) continue
    if (!platformStats[account.platform]) platformStats[account.platform] = []
    platformStats[account.platform].push({
      platform: account.platform,
      name: account.name,
      count: row._count._all,
    })
  }

  const totalDestinations = successTargets + failedTargets
  const successRate = totalDestinations > 0
    ? Math.round((successTargets / totalDestinations) * 100)
    : 100

  const chartData = chartRows.map(row => ({
    day: formatDayLabel(row.date),
    count: Number(row.count),
  }))

  return {
    summary: {
      totalPosts,
      publishedInPeriod,
      scheduledNow,
      successTargets,
      failedTargets,
      totalDestinations,
      successRate,
    },
    platformStats,
    recentPosts: recentPosts.map(post => ({
      id: post.id,
      text: post.text.substring(0, 100),
      status: post.status,
      publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
      destinations: post.targets.length,
      successCount: post.targets.filter(target => target.status === 'SUCCESS').length,
    })),
    chartData,
  }
}

function buildChangeDiagnostics(input: {
  accountValues: AccountMetricValues[]
  accounts: AccountRow[]
  kpis: ReturnType<typeof summarizeMetrics>
  brandByAccount: Map<string, BrandGroup>
}): AnalyticsChangeDiagnostic[] {
  const { accountValues, accounts, kpis, brandByAccount } = input
  const accountById = new Map(accounts.map(account => [account.id, account]))
  const out: AnalyticsChangeDiagnostic[] = []
  for (const metricKey of ['IMPRESSIONS', 'ENGAGEMENTS', 'PUBLISHING_ACTIVITY'] as const) {
    const summary = kpis.find(item => item.metricKey === metricKey)
    if (!summary) continue
    const rows = accountValues.map(values => {
      const account = accountById.get(values.accountId)
      const current = values.current[metricKey]
      const previous = values.previous[metricKey]
      const cur = typeof current === 'number' && Number.isFinite(current) ? current : null
      const prev = typeof previous === 'number' && Number.isFinite(previous) ? previous : null
      const delta = cur !== null && prev !== null ? cur - prev : null
      const deltaPct = delta !== null && prev !== null && prev !== 0 ? delta / Math.abs(prev) : null
      const brand = brandByAccount.get(values.accountId) ?? null
      const coverage = values.dayCoverage?.[metricKey]
      return {
        accountId: values.accountId,
        accountName: account?.name ?? values.accountId,
        platform: values.platform,
        brandId: brand?.id ?? null,
        brandName: brand?.name ?? null,
        current: cur,
        previous: prev,
        delta,
        deltaPct,
        currentDays: coverage?.current ?? null,
        previousDays: coverage?.previous ?? null,
      }
    })
    const withDelta = rows.filter(row => row.delta !== null)
    const topDecliners = withDelta
      .filter(row => (row.delta as number) < 0)
      .sort((a, b) => (a.delta as number) - (b.delta as number))
      .slice(0, 5)
    const topGrowers = withDelta
      .filter(row => (row.delta as number) > 0)
      .sort((a, b) => (b.delta as number) - (a.delta as number))
      .slice(0, 5)
    const notes: string[] = []
    notes.push(
      `${summary.label}: ${summary.value === null ? 'no current total' : summary.value.toLocaleString('en-US')} current vs ${summary.previous === null ? 'no previous total' : summary.previous.toLocaleString('en-US')} previous across ${summary.coverage.accountsWithData}/${summary.coverage.accountsTotal} accounts with current data and ${summary.previousCoverage.accountsWithData}/${summary.previousCoverage.accountsTotal} with previous data.`,
    )
    if (summary.delta !== null) {
      const sign = summary.delta > 0 ? '+' : ''
      const pct = summary.deltaPct === null ? '' : ` (${sign}${(summary.deltaPct * 100).toFixed(1)}%)`
      notes.push(`Period change: ${sign}${summary.delta.toLocaleString('en-US')}${pct}; comparable=${summary.comparable ? 'yes' : 'no'}${summary.comparisonReason ? ` (${summary.comparisonReason})` : ''}.`)
    } else if (summary.comparisonReason) {
      notes.push(`Period delta unavailable/withheld: ${summary.comparisonReason}.`)
    }
    if (metricKey !== 'PUBLISHING_ACTIVITY') {
      const coverageMismatch = rows.filter(row => (
        row.currentDays !== null && row.previousDays !== null && row.currentDays !== row.previousDays
      ))
      if (coverageMismatch.length > 0) {
        notes.push(`${coverageMismatch.length} account${coverageMismatch.length === 1 ? '' : 's'} have different reporting-day coverage between periods; comparisons with mismatched day coverage are withheld at scope level.`)
      }
    }
    if (topDecliners.length > 0) {
      const top = topDecliners[0]
      notes.push(`Largest account-level decrease: ${top.accountName} (${top.platform}) ${top.previous?.toLocaleString('en-US')} → ${top.current?.toLocaleString('en-US')} (${(top.delta as number).toLocaleString('en-US')}). Descriptive association only, not causal.`)
    }
    if (metricKey === 'PUBLISHING_ACTIVITY') {
      notes.push('Postify publishing history is complete for selected connected accounts; 0 is a real count when no successful destination publish occurred.')
    }
    out.push({
      metricKey,
      label: summary.label,
      current: summary.value,
      previous: summary.previous,
      delta: summary.delta,
      deltaPct: summary.deltaPct,
      comparable: summary.comparable,
      comparisonReason: summary.comparisonReason,
      accountsWithDataCurrent: summary.coverage.accountsWithData,
      accountsWithDataPrevious: summary.previousCoverage.accountsWithData,
      accountsTotal: summary.coverage.accountsTotal,
      topDecliners,
      topGrowers,
      notes,
    })
  }
  return out
}

export interface BuildDashboardInput {
  owner: { id: string; email?: string | null; name?: string | null }
  filters?: DashboardFilters
  /** Internal/allowlisted callers can restrict the resolved account set. */
  allowedAccountIds?: string[]
  /** Keep options strictly inside the selected brand scope (OpenClaw API). */
  restrictOptionsToScope?: boolean
  now?: Date
  env?: Record<string, string | undefined>
}

export async function buildDashboardData(input: BuildDashboardInput): Promise<AnalyticsDashboardResponse> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const filters = input.filters ?? {}
  const period = resolvePeriod(filters, now)
  const pagination = resolvePagination(filters)
  const allowedAccountSet = input.allowedAccountIds ? new Set(input.allowedAccountIds) : null

  const [brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: input.owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: input.owner.id },
      select: {
        id: true,
        userId: true,
        platform: true,
        accountType: true,
        externalId: true,
        name: true,
        handle: true,
        avatarUrl: true,
        pageId: true,
        accessToken: true,
        refreshToken: true,
        pageToken: true,
        tokenExpiry: true,
        scopes: true,
        isActive: true,
        brandId: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
  ])
  const accounts: AccountRow[] = accountRows.map(account => ({
    ...account,
    platform: String(account.platform),
    accountType: String(account.accountType),
  }))
  const internalBrands = parseInternalBrands(env)
  const brandGroups: BrandGroup[] = resolveBrandGroups({
    ownerId: input.owner.id,
    ownerEmail: input.owner.email,
    brands: brandRows,
    accounts: accounts.map(account => ({
      id: account.id,
      userId: account.userId,
      platform: account.platform,
      accountType: account.accountType,
      name: account.name,
      handle: account.handle,
      externalId: account.externalId,
      brandId: account.brandId,
    })),
    internalBrands,
  })
  const brandByAccount = new Map<string, BrandGroup>()
  for (const group of brandGroups) {
    for (const accountId of group.accountIds) brandByAccount.set(accountId, group)
  }

  const brandFilter = filters.brandId?.trim() || null
  const platformFilter = filters.platform?.trim().toUpperCase() || null
  const accountFilter = filters.accountId?.trim() || null
  let selectedBrand: BrandGroup | null = null
  if (brandFilter) {
    selectedBrand = brandGroups.find(group => group.id === brandFilter || group.key === brandFilter) ?? null
    if (!selectedBrand && allowedAccountSet) {
      // Internal brand callers are scoped by the explicit POSTIFY_INTERNAL_BRANDS
      // allowlist, not by optional DB brand assignments.
      selectedBrand = {
        id: brandFilter,
        key: brandFilter,
        name: brandFilter,
        source: 'openclaw',
        ownerId: input.owner.id,
        accountIds: [...allowedAccountSet],
      }
    }
    if (!selectedBrand) throw new AnalyticsQueryError('Brand not found.', 'brand_not_found', 404)
    if (allowedAccountSet) {
      // Never inherit sibling/unallowlisted accounts from a persisted or
      // OpenClaw group: the allowlist is the strict source of truth.
      selectedBrand = {
        ...selectedBrand,
        accountIds: [...allowedAccountSet],
      }
    }
  }
  if (accountFilter) {
    const owned = accounts.find(account => account.id === accountFilter)
    if (!owned) throw new AnalyticsQueryError('Account not found.', 'account_not_found', 404)
    if (allowedAccountSet && !allowedAccountSet.has(owned.id)) {
      throw new AnalyticsQueryError('Account is not authorized for the selected brand.', 'account_brand_mismatch', 404)
    }
    if (selectedBrand && !selectedBrand.accountIds.includes(owned.id)) {
      throw new AnalyticsQueryError('Account does not belong to the selected brand.', 'account_brand_mismatch', 404)
    }
    if (platformFilter && owned.platform.toUpperCase() !== platformFilter) {
      throw new AnalyticsQueryError('Account does not match the selected platform.', 'account_platform_mismatch', 404)
    }
  }

  const selectedAccounts = accounts.filter(account => {
    if (allowedAccountSet) {
      if (!allowedAccountSet.has(account.id)) return false
    } else if (selectedBrand && !selectedBrand.accountIds.includes(account.id)) {
      return false
    }
    if (platformFilter && account.platform.toUpperCase() !== platformFilter) return false
    if (accountFilter && account.id !== accountFilter) return false
    return true
  })
  const selectedIds = selectedAccounts.map(account => account.id)
  const scope: AccountScope = {
    ownerId: input.owner.id,
    accountIds: selectedIds,
    // Use the already-resolved explicit account id list even for the all-owner
    // scope: Postgres plans IN(<ids>) more predictably than repeated owner
    // subqueries on the large MetricDailyAggregate/ContentMetricSnapshot tables.
    allOwned: false,
  }
  const selectedBrandForAccount = (accountId: string): BrandGroup | null => brandByAccount.get(accountId) ?? null

  const contentOffset = (pagination.contentPage - 1) * pagination.contentPageSize
  const profile = env.ANALYTICS_PROFILE === 'true'
  const queryTimings: Record<string, number> = {}
  const timed = <T,>(name: string, promise: Promise<T>): Promise<T> => {
    if (!profile) return promise
    const start = performance.now()
    return promise.then(value => {
      queryTimings[name] = Math.round(performance.now() - start)
      return value
    })
  }
  const [
    currentFlow, previousFlow,
    latestCurrent, latestPrevious, baselinePrevious,
    publishingCurrent, publishingPrevious,
    flowDaily, followerSeries, publishingDaily, topContentResult, rawStates, latestRuns, publishing,
    inventoryRows,
  ] = await Promise.all([
    timed('currentFlow', queryFlowTotals(scope, period.from, period.to)),
    timed('previousFlow', queryFlowTotals(scope, period.previous.from, period.previous.to)),
    timed('latestCurrent', queryLatestFollowerSnapshots(scope, period.to)),
    timed('latestPrevious', queryLatestFollowerSnapshots(scope, period.previous.to)),
    timed('baselinePrevious', queryLatestFollowerSnapshots(scope, period.previous.from, true)),
    timed('publishingCurrent', queryPublishingCounts(scope, period.from, period.to)),
    timed('publishingPrevious', queryPublishingCounts(scope, period.previous.from, period.previous.to)),
    timed('flowDaily', queryFlowDailySeries(scope, period.from, period.to)),
    timed('followerSeries', queryFollowerSeries(scope, period.from, period.to)),
    timed('publishingDaily', queryPublishingDaily(scope, period.from, period.to)),
    timed('topContent', queryTopContent(scope, period, pagination.contentPageSize, contentOffset)),
    timed('syncStates', querySyncStates(scope)),
    timed('latestRuns', queryLatestRuns(scope)),
    timed('publishingSection', buildPublishingSection({ scope, period })),
    timed('inventory', prisma.accountInventory.findMany({
      where: allowedAccountSet
        ? { ownerId: input.owner.id, postifyAccountId: { in: selectedIds } }
        : { ownerId: input.owner.id },
      select: {
        id: true, brandId: true, platform: true, accountType: true,
        postifyAccountId: true, isArchived: true,
      },
    })),
  ])
  if (profile) {
    console.log(`[AnalyticsProfile] ${JSON.stringify({ total: Object.values(queryTimings).reduce((sum, value) => Math.max(sum, value), 0), timings: queryTimings })}`)
  }

  const accountValues = buildAccountMetricValues({
    accounts: selectedAccounts,
    currentFlow,
    previousFlow,
    latestCurrent, latestPrevious, baselinePrevious,
    publishingCurrent,
    publishingPrevious,
    period,
  })
  const valuesByAccount = new Map(accountValues.map(values => [values.accountId, values]))
  const kpis = summarizeMetrics(accountValues, {
    periodDays: period.days,
    previousPeriodDays: period.previous.days,
    metricKeys: KPI_METRIC_KEYS,
  })
  const changeDiagnostics = buildChangeDiagnostics({
    accountValues, accounts: selectedAccounts, kpis, brandByAccount,
  })
  const states = rawStates.map(state => ({
    socialAccountId: state.socialAccountId,
    enabled: state.enabled,
    syncFrequencyMinutes: state.syncFrequencyMinutes,
    lastAttemptAt: state.lastAttemptAt ? new Date(state.lastAttemptAt) : null,
    lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt) : null,
    lastErrorCode: state.lastErrorCode,
    lastErrorMessage: state.lastErrorMessage,
    lastErrorAt: state.lastErrorAt ? new Date(state.lastErrorAt) : null,
  }))
  const topContentRows = topContentResult.rows

  const series: Record<string, AnalyticsMetricSeries> = {}
  const dailyByMetric = new Map<string, AnalyticsSeriesPoint[]>()
  for (const row of flowDaily) {
    if (!dailyByMetric.has(row.metricKey)) dailyByMetric.set(row.metricKey, [])
    dailyByMetric.get(row.metricKey)!.push({ date: row.date, value: row.value })
  }
  for (const key of KPI_METRIC_KEYS) {
    if (key === 'FOLLOWERS') {
      series[key] = seriesFor(
        key,
        followerSeries,
        'snapshot_sum_not_deduplicated',
        'Sum of account follower snapshots across selected accounts; not deduplicated people.',
      )
      continue
    }
    if (key === 'PUBLISHING_ACTIVITY') {
      series[key] = seriesFor(key, publishingDaily.map(row => ({ date: row.date, value: row.count })), 'sum_across_accounts', null)
      continue
    }
    if (key === 'REACH') {
      series[key] = seriesFor(
        key,
        dailyByMetric.get(key) ?? [],
        'daily_sum_not_unique',
        'Daily reach summed across selected accounts for display only; overlaps possible and not unique people. Never a period total.',
      )
      continue
    }
    if (key === 'ENGAGEMENT_RATE' || key === 'NET_FOLLOWER_GROWTH' || key === 'WEBSITE_SESSIONS' || key === 'WEBSITE_CONVERSIONS') {
      series[key] = seriesFor(key, [], 'sum_across_accounts', null)
      continue
    }
    series[key] = seriesFor(key, dailyByMetric.get(key) ?? [], 'sum_across_accounts', null)
  }

  const capabilityByAccount = new Map<string, ReturnType<typeof evaluateAccountCapability>>()
  for (const account of selectedAccounts) {
    capabilityByAccount.set(account.id, evaluateAccountCapability({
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
    }, env))
  }

  const optionsAccounts: AnalyticsAccountOption[] = []
  const optionGroups = input.restrictOptionsToScope
    ? (selectedBrand ? [selectedBrand] : [])
    : brandGroups
  const optionsBrands: AnalyticsBrandOption[] = optionGroups.map(group => ({
    id: group.id,
    key: group.key,
    name: group.name,
    source: group.source,
    accountCount: input.restrictOptionsToScope ? selectedAccounts.length : group.accountIds.length,
  }))
  const optionsPlatforms = Array.from(new Set(
    (input.restrictOptionsToScope ? selectedAccounts : accounts).map(account => account.platform),
  )).sort()

  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const scopeAccountsAll = (group: BrandGroup | null) => selectedAccounts.filter(account => !group || group.accountIds.includes(account.id))
  const selectedIdSet = new Set(selectedIds)
  const visibleBrandGroups = selectedBrand
    ? [selectedBrand]
    : brandGroups.filter(group => group.accountIds.some(id => selectedIdSet.has(id)))
  const effectiveBrandsPage = selectedBrand ? 1 : pagination.brandsPage
  const brandStart = (effectiveBrandsPage - 1) * pagination.brandsPageSize
  const brandGroupsPage = visibleBrandGroups.slice(brandStart, brandStart + pagination.brandsPageSize)
  const brandRowsOut: AnalyticsComparisonRow[] = brandGroupsPage
    .map(group => {
      const groupAccounts = scopeAccountsAll(group)
      const metricsAccounts = groupAccounts
        .map(account => valuesByAccount.get(account.id))
        .filter((value): value is AccountMetricValues => Boolean(value))
      const lastSuccess = groupAccounts
        .map(account => stateByAccount.get(account.id)?.lastSuccessAt ?? null)
        .filter((value): value is Date => Boolean(value))
        .sort((a, b) => b.getTime() - a.getTime())[0]
      const blocked = groupAccounts.filter(account => {
        const evaluation = capabilityByAccount.get(account.id)
        return !evaluation?.available
      }).length
      const accountsWithData = metricsAccounts.filter(hasAnyProviderMetric).length
      return buildComparisonRow(
        group.id,
        group.name,
        group.source === 'openclaw' ? 'OpenClaw brand allowlist' : (group.source === 'default' ? 'Unassigned accounts' : 'Brand'),
        metricsAccounts,
        period,
        {
          accountsWithData,
          accountsTotal: groupAccounts.length,
          lastSuccessAt: lastSuccess ? lastSuccess.toISOString() : null,
          blockedAccounts: blocked,
        },
        { brandId: group.id },
      )
    })

  const platformNames = Array.from(new Set(selectedAccounts.map(account => account.platform))).sort()
  const platformRowsOut: AnalyticsComparisonRow[] = platformNames.map(platform => {
    const platformAccounts = selectedAccounts.filter(account => account.platform === platform)
    const metricsAccounts = platformAccounts
      .map(account => valuesByAccount.get(account.id))
      .filter((value): value is AccountMetricValues => Boolean(value))
    const lastSuccess = platformAccounts
      .map(account => stateByAccount.get(account.id)?.lastSuccessAt ?? null)
      .filter((value): value is Date => Boolean(value))
      .sort((a, b) => b.getTime() - a.getTime())[0]
    const blocked = platformAccounts.filter(account => !capabilityByAccount.get(account.id)?.available).length
    const accountsWithData = metricsAccounts.filter(hasAnyProviderMetric).length
    return buildComparisonRow(
      platform,
      platform,
      `${platformAccounts.length} account${platformAccounts.length === 1 ? '' : 's'}`,
      metricsAccounts,
      period,
      {
        accountsWithData,
        accountsTotal: platformAccounts.length,
        lastSuccessAt: lastSuccess ? lastSuccess.toISOString() : null,
        blockedAccounts: blocked,
      },
      { platform },
    )
  })

  const includeAccounts = filters.includeAccounts === '1' || filters.includeAccounts === 'true' || filters.accountsPage !== undefined
  const accountsTotal = selectedAccounts.length
  const accountsStart = (pagination.accountsPage - 1) * pagination.accountsPageSize
  const accountsPageAccounts = includeAccounts
    ? selectedAccounts.slice(accountsStart, accountsStart + pagination.accountsPageSize)
    : []
  const accountRowsOut: AnalyticsComparisonRow[] = accountsPageAccounts.map(account => {
    const values = valuesByAccount.get(account.id)
    const evaluation = capabilityByAccount.get(account.id)
    const state = stateByAccount.get(account.id)
    const group = selectedBrandForAccount(account.id)
    return buildComparisonRow(
      account.id,
      account.name,
      `${group?.name ?? 'Unclassified'} · ${account.platform}${account.handle ? ` · @${account.handle.replace(/^@/, '')}` : ''}`,
      values ? [values] : [],
      period,
      {
        accountsWithData: values && hasAnyProviderMetric(values) ? 1 : 0,
        accountsTotal: 1,
        lastSuccessAt: state?.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
        blockedAccounts: evaluation && !evaluation.available ? 1 : 0,
      },
      { accountId: account.id, platform: account.platform, ...(group?.id ? { brandId: group.id } : {}) },
    )
  })

  const topContent = (() => {
    const byContent = new Map<string, {
      base: TopContentRawRow
      metrics: Partial<Record<CanonicalMetricKey, number>>
      lastSnapshotDate: string | null
    }>()
    for (const row of topContentRows) {
      const def = getMetricDefinition(row.metricKey)
      const value = Number(row.value)
      if (!def || !Number.isFinite(value)) continue
      let entry = byContent.get(row.id)
      if (!entry) {
        entry = { base: row, metrics: {}, lastSnapshotDate: null }
        byContent.set(row.id, entry)
      }
      entry.metrics[def.key] = value
      const snapshotDate = dbDateToIso(row.snapshotDate)
      if (snapshotDate && (!entry.lastSnapshotDate || snapshotDate > entry.lastSnapshotDate)) entry.lastSnapshotDate = snapshotDate
    }
    return Array.from(byContent.values())
      .map(entry => {
        const account = selectedAccounts.find(item => item.id === entry.base.socialAccountId)
        const group = selectedBrandForAccount(entry.base.socialAccountId)
        return {
          id: entry.base.id,
          accountId: entry.base.socialAccountId,
          accountName: account?.name ?? entry.base.socialAccountId,
          platform: account?.platform ?? 'UNKNOWN',
          brandId: group?.id ?? null,
          brandName: group?.name ?? null,
          providerContentId: entry.base.providerContentId,
          providerUrl: entry.base.providerUrl,
          caption: entry.base.caption,
          mediaType: entry.base.mediaType,
          publishedAt: timestampToIso(entry.base.publishedAt),
          source: entry.base.source,
          metrics: entry.metrics,
          lastSnapshotDate: entry.lastSnapshotDate,
        } satisfies AnalyticsTopContentRow
      })
  })()

  const freshnessAccountsAll: AnalyticsFreshnessAccount[] = selectedAccounts.map(account => {
    const evaluation = capabilityByAccount.get(account.id)!
    const state = stateByAccount.get(account.id)
    const run = latestRuns.get(account.id)
    const lastSuccessAt = state?.lastSuccessAt ?? null
    const lastAttemptAt = state?.lastAttemptAt ?? null
    const staleAfterHours = staleThresholdHours(evaluation.providerKey, state?.syncFrequencyMinutes, env)
    let freshnessState: AnalyticsFreshnessAccount['state']
    if (!evaluation.available) freshnessState = 'blocked'
    else if (state && !state.enabled) freshnessState = 'disabled'
    else if (!lastSuccessAt) freshnessState = 'never_synced'
    else if (state?.lastErrorAt && lastSuccessAt && state.lastErrorAt > lastSuccessAt) freshnessState = 'error'
    else if (now.getTime() - lastSuccessAt.getTime() > staleAfterHours * 3600_000) freshnessState = 'stale'
    else freshnessState = 'ok'
    return {
      accountId: account.id,
      accountName: account.name,
      platform: account.platform,
      accountType: account.accountType,
      brandId: brandByAccount.get(account.id)?.id ?? null,
      brandName: brandByAccount.get(account.id)?.name ?? null,
      capabilityStatus: evaluation.status,
      capabilityCode: evaluation.code,
      capabilityReason: evaluation.reason,
      missingScopes: evaluation.missingScopes,
      collectorStatus: evaluation.capability?.collector.status ?? null,
      lastAttemptAt: lastAttemptAt ? lastAttemptAt.toISOString() : null,
      lastSuccessAt: lastSuccessAt ? lastSuccessAt.toISOString() : null,
      lastErrorCode: state?.lastErrorCode ?? null,
      lastErrorMessage: state?.lastErrorMessage ?? null,
      lastErrorAt: state?.lastErrorAt ? state.lastErrorAt.toISOString() : null,
      latestRunStatus: run?.status ?? null,
      latestRunAt: timestampToIso(run?.startedAt),
      latestRunErrorMessage: run?.errorMessage ?? null,
      syncEnabled: state?.enabled ?? true,
      staleAfterHours,
      state: freshnessState,
    }
  })
  const freshnessTotal = freshnessAccountsAll.length
  const freshnessStart = (pagination.freshnessPage - 1) * pagination.freshnessPageSize
  const freshnessAccounts = freshnessAccountsAll.slice(freshnessStart, freshnessStart + pagination.freshnessPageSize)
  const blockedReasonsMap = new Map<string, number>()
  for (const item of freshnessAccountsAll) {
    if (!item.capabilityCode || item.capabilityCode === 'available') continue
    blockedReasonsMap.set(item.capabilityCode, (blockedReasonsMap.get(item.capabilityCode) ?? 0) + 1)
  }
  const stateCounts = freshnessAccountsAll.reduce<Record<string, number>>((acc, item) => {
    acc[item.state] = (acc[item.state] ?? 0) + 1
    return acc
  }, {})
  const sortedLastSuccess = freshnessAccountsAll
    .map(item => item.lastSuccessAt)
    .filter((value): value is string => Boolean(value))
    .sort()
  const lastSuccessOverall = sortedLastSuccess.length > 0 ? sortedLastSuccess[sortedLastSuccess.length - 1] : null
  const freshness = {
    summary: {
      accountsTotal: freshnessAccountsAll.length,
      accountsAvailable: freshnessAccountsAll.filter(item => item.capabilityStatus === 'available').length,
      accountsBlocked: freshnessAccountsAll.filter(item => !['available'].includes(item.capabilityStatus)).length,
      accountsNeverSynced: stateCounts.never_synced ?? 0,
      accountsStale: stateCounts.stale ?? 0,
      accountsError: stateCounts.error ?? 0,
      accountsWithData: accountValues.filter(hasAnyProviderMetric).length,
      lastSuccessAt: lastSuccessOverall,
      blockedReasons: Array.from(blockedReasonsMap.entries())
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count),
    },
    accounts: freshnessAccounts,
    truncated: freshnessStart + freshnessAccounts.length < freshnessTotal,
  }

  // Lightweight account coverage summary built from the accounts, states,
  // runs and inventory rows already loaded for this dashboard request.
  const linkedInventoryByAccount = new Map<string, (typeof inventoryRows)[number]>()
  for (const record of inventoryRows) {
    if (record.postifyAccountId && !record.isArchived) linkedInventoryByAccount.set(record.postifyAccountId, record)
  }
  const permissionStatuses = new Set([
    'missing_scope', 'missing_credentials', 'missing_configuration',
    'missing_identifier', 'token_expired', 'approval_required', 'collector_planned',
  ])
  let registeredAccountsTotal = 0
  let inventoryRecordsTotal = 0
  let connectedAccountsTotal = 0
  let publishingConnected = 0
  let analyticsActive = 0
  let requiresPermissions = 0
  let staleAnalytics = 0
  let partialMetricCoverage = 0
  let unsupportedAccounts = 0
  let policyPausedAccounts = 0
  let connectedAccountsWithoutInventory = 0
  for (const account of selectedAccounts) {
    const evaluation = capabilityByAccount.get(account.id)
    const state = stateByAccount.get(account.id)
    const run = latestRuns.get(account.id)
    const values = valuesByAccount.get(account.id)
    const inventory = linkedInventoryByAccount.get(account.id)
    const providerKey = evaluation?.providerKey ?? null
    const capability = evaluation?.capability ?? null
    const policyPaused = providerKey === 'FACEBOOK_PAGE' || providerKey === 'TWITTER'
    const unsupported = !providerKey || !capability
    const hasData = Boolean(state?.lastSuccessAt) || (values ? hasAnyProviderMetric(values) : false)
    const metricKeys = values
      ? Object.entries(values.current)
          .filter(([key, value]) => key !== 'PUBLISHING_ACTIVITY' && typeof value === 'number' && Number.isFinite(value))
          .map(([key]) => key)
      : []
    if (values?.reachCurrent && !metricKeys.includes('REACH')) metricKeys.push('REACH')
    const expected = providerKey ? (EXPECTED_METRIC_KEYS[providerKey] ?? []) : []
    const missingMetricKeys = expected.filter(key => !metricKeys.includes(key))
    const requiresPermission = Boolean(
      evaluation && !evaluation.available && !policyPaused && !unsupported &&
      permissionStatuses.has(evaluation.status),
    )
    const active = Boolean(evaluation?.available && (state?.lastSuccessAt || hasData))
    const staleAfterHours = staleThresholdHours(providerKey, state?.syncFrequencyMinutes, env)
    const lastSuccess = state?.lastSuccessAt ?? null
    const stale = Boolean(
      evaluation?.available && lastSuccess &&
      now.getTime() - lastSuccess.getTime() > staleAfterHours * 3600_000,
    )
    const partial = Boolean(
      evaluation?.available && hasData &&
      (run?.status === 'PARTIAL' || missingMetricKeys.length > 0),
    )
    registeredAccountsTotal++
    connectedAccountsTotal++
    if (inventory) inventoryRecordsTotal++
    else connectedAccountsWithoutInventory++
    if (account.isActive) publishingConnected++
    if (active) analyticsActive++
    if (requiresPermission) requiresPermissions++
    if (stale) staleAnalytics++
    if (partial) partialMetricCoverage++
    if (unsupported) unsupportedAccounts++
    if (policyPaused) policyPausedAccounts++
  }
  if (!allowedAccountSet) {
    for (const record of inventoryRows) {
      if (record.isArchived || record.postifyAccountId) continue
      const recordPlatform = String(record.platform).toUpperCase()
      if (platformFilter && recordPlatform !== platformFilter) continue
      if (selectedBrand && record.brandId !== selectedBrand.id) continue
      const providerKey = providerKeyForAccount({ platform: recordPlatform, accountType: String(record.accountType) })
      registeredAccountsTotal++
      inventoryRecordsTotal++
      if (!providerKey) unsupportedAccounts++
      if (providerKey === 'FACEBOOK_PAGE' || providerKey === 'TWITTER') policyPausedAccounts++
    }
  }
  const coverageNotes = [
    'Connected accounts are included automatically. Unconnected accounts appear only after being added to the account inventory.',
  ]
  if (connectedAccountsWithoutInventory > 0) {
    coverageNotes.push(`${connectedAccountsWithoutInventory} connected account${connectedAccountsWithoutInventory === 1 ? ' is' : 's are'} not yet linked to an inventory record.`)
  } else if (connectedAccountsTotal > 0) {
    coverageNotes.push('Every connected account is registered in the inventory.')
  }
  const accountCoverage = {
    brandsTotal: allowedAccountSet
      ? (selectedBrand ? 1 : 0)
      : selectedBrand
        ? 1
        : brandGroups.filter(group => group.source !== 'default').length,
    inventoryRecordsTotal,
    registeredAccountsTotal,
    connectedAccountsTotal,
    publishingConnected,
    analyticsActive,
    requiresPermissions,
    awaitingConnection: registeredAccountsTotal - connectedAccountsTotal,
    staleAnalytics,
    partialMetricCoverage,
    unsupportedAccounts,
    policyPausedAccounts,
    connectedAccountsWithoutInventory,
    inventoryIncomplete: connectedAccountsWithoutInventory > 0,
    notes: coverageNotes,
  }

  const dataOrigin: 'fixture' | 'production' = env.ANALYTICS_FIXTURE_MODE === 'true' ||
    brandGroups.some(group => group.key.startsWith('fixture')) ||
    accounts.some(account => account.name.startsWith('[fixture]'))
    ? 'fixture'
    : 'production'

  return {
    dataOrigin,
    generatedAt: now.toISOString(),
    period,
    filters: { brandId: selectedBrand?.id ?? null, platform: platformFilter, accountId: accountFilter },
    pagination: {
      brands: {
        page: effectiveBrandsPage,
        pageSize: pagination.brandsPageSize,
        total: visibleBrandGroups.length,
        hasMore: brandStart + brandGroupsPage.length < visibleBrandGroups.length,
      },
      freshness: {
        page: pagination.freshnessPage,
        pageSize: pagination.freshnessPageSize,
        total: freshnessTotal,
        hasMore: freshnessStart + freshnessAccounts.length < freshnessTotal,
      },
      topContent: {
        page: pagination.contentPage,
        pageSize: pagination.contentPageSize,
        total: null,
        hasMore: topContentResult.hasMore,
      },
      accounts: {
        page: pagination.accountsPage,
        pageSize: pagination.accountsPageSize,
        total: includeAccounts ? accountsTotal : 0,
        hasMore: includeAccounts && accountsStart + accountRowsOut.length < accountsTotal,
      },
    },
    options: {
      brands: optionsBrands,
      platforms: optionsPlatforms,
      accounts: optionsAccounts,
    },
    scope: {
      brandId: selectedBrand?.id ?? null,
      brandName: selectedBrand?.name ?? null,
      platform: platformFilter,
      accountId: accountFilter,
      accountName: accountFilter ? (selectedAccounts.find(account => account.id === accountFilter)?.name ?? null) : null,
      accountCount: selectedAccounts.length,
    },
    kpis,
    series,
    brands: brandRowsOut,
    platforms: platformRowsOut,
    accounts: accountRowsOut,
    changeDiagnostics,
    topContent,
    freshness,
    accountCoverage,
    capabilities: providerSummaryMatrix(),
    publishing,
    summary: publishing.summary,
    platformStats: publishing.platformStats,
    recentPosts: publishing.recentPosts,
    chartData: publishing.chartData,
  }
}

export function parseDashboardFilters(searchParams: URLSearchParams): DashboardFilters {
  const optional = (name: string) => {
    const value = searchParams.get(name)
    return value ? { [name]: value } : {}
  }
  return {
    ...optional('from'),
    ...optional('to'),
    ...optional('brandId'),
    ...optional('platform'),
    ...optional('accountId'),
    ...optional('brandsPage'),
    ...optional('brandsPageSize'),
    ...optional('freshnessPage'),
    ...optional('freshnessPageSize'),
    ...optional('contentPage'),
    ...optional('contentPageSize'),
    ...optional('includeAccounts'),
    ...optional('accountsPage'),
    ...optional('accountsPageSize'),
  } as DashboardFilters
}
