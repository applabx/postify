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
import type {
  AnalyticsAccountOption,
  AnalyticsBrandOption,
  AnalyticsComparisonRow,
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
import { evaluateAccountCapability, providerSummaryMatrix } from './providers'

const MAX_RANGE_DAYS = 730
const TOP_CONTENT_LIMIT = 10
const MAX_FRESHNESS_ACCOUNTS = 100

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

async function queryFlowTotals(accountIds: string[], from: string, to: string): Promise<Array<{ socialAccountId: string; metricKey: string; value: number }>> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ socialAccountId: string; metricKey: string; value: number | string }>>(Prisma.sql`
    SELECT "socialAccountId", "metricKey", SUM(value)::float8 AS value
    FROM "MetricDailyAggregate"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
      AND "metricDate" >= ${dateAtUtcMidnight(from)}
      AND "metricDate" <= ${dateAtUtcMidnight(to)}
      AND "metricKey" <> 'REACH'
      AND "metricKey" <> 'ENGAGEMENT_RATE'
    GROUP BY "socialAccountId", "metricKey"
  `)
  return rows.map(row => ({ ...row, value: Number(row.value) })).filter(row => Number.isFinite(row.value))
}

async function queryReachCoverage(accountIds: string[], from: string, to: string): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set()
  const rows = await prisma.$queryRaw<Array<{ socialAccountId: string }>>(Prisma.sql`
    SELECT DISTINCT "socialAccountId"
    FROM "MetricDailyAggregate"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
      AND "metricDate" >= ${dateAtUtcMidnight(from)}
      AND "metricDate" <= ${dateAtUtcMidnight(to)}
      AND "metricKey" = 'REACH'
  `)
  return new Set(rows.map(row => row.socialAccountId))
}

interface FollowerSnapshotRow {
  socialAccountId: string
  value: number
  snapshotDate: string
}

async function queryLatestFollowerSnapshots(accountIds: string[], endDate: string, before = false): Promise<Map<string, FollowerSnapshotRow>> {
  const out = new Map<string, FollowerSnapshotRow>()
  if (accountIds.length === 0) return out
  const end = dateAtUtcMidnight(endDate)
  const rows = await prisma.$queryRaw<Array<{ socialAccountId: string; value: number | string; snapshotDate: unknown }>>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountId")
      "socialAccountId", value, "snapshotDate"
    FROM "AccountMetricSnapshot"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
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

async function queryPublishingCounts(ownerId: string, accountIds: string[], from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (accountIds.length === 0) return out
  const endExclusive = new Date(dateAtUtcMidnight(to).getTime() + DAY_MS)
  const rows = await prisma.postTarget.groupBy({
    by: ['socialAccountId'],
    where: {
      socialAccountId: { in: accountIds },
      status: 'SUCCESS',
      publishedAt: { gte: dateAtUtcMidnight(from), lt: endExclusive },
      post: { userId: ownerId },
    },
    _count: { _all: true },
  })
  for (const row of rows) out.set(row.socialAccountId, row._count._all)
  return out
}

async function queryPublishingDaily(ownerId: string, accountIds: string[], from: string, to: string): Promise<Array<{ date: string; count: number }>> {
  if (accountIds.length === 0) return []
  const endExclusive = new Date(dateAtUtcMidnight(to).getTime() + DAY_MS)
  const rows = await prisma.$queryRaw<Array<{ date: string; count: number | bigint }>>(Prisma.sql`
    SELECT to_char(t."publishedAt", 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
    FROM "PostTarget" t
    JOIN "Post" p ON p.id = t."postId"
    WHERE p."userId" = ${ownerId}
      AND t."socialAccountId" IN (${Prisma.join(accountIds)})
      AND t.status = 'SUCCESS'
      AND t."publishedAt" >= ${dateAtUtcMidnight(from)}
      AND t."publishedAt" < ${endExclusive}
    GROUP BY 1
    ORDER BY 1 ASC
  `)
  return rows.map(row => ({ date: String(row.date), count: Number(row.count) }))
}

async function queryFlowDailySeries(accountIds: string[], from: string, to: string): Promise<Array<{ date: string; metricKey: string; value: number }>> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ date: string; metricKey: string; value: number | string }>>(Prisma.sql`
    SELECT to_char("metricDate", 'YYYY-MM-DD') AS date, "metricKey", SUM(value)::float8 AS value
    FROM "MetricDailyAggregate"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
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

async function queryFollowerSeries(accountIds: string[], from: string, to: string): Promise<AnalyticsSeriesPoint[]> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ date: string; value: number | string }>>(Prisma.sql`
    WITH ranked AS (
      SELECT s."socialAccountId", s."snapshotDate", s.value,
             ROW_NUMBER() OVER (
               PARTITION BY s."socialAccountId", s."snapshotDate"
               ORDER BY s."capturedAt" DESC, s.id DESC
             ) AS rn
      FROM "AccountMetricSnapshot" s
      WHERE s."socialAccountId" IN (${Prisma.join(accountIds)})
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

async function queryTopContent(accountIds: string[], period: AnalyticsPeriodInfo): Promise<TopContentRawRow[]> {
  if (accountIds.length === 0) return []
  const fromDate = dateAtUtcMidnight(period.from)
  const toDate = dateAtUtcMidnight(period.to)
  const toEndExclusive = new Date(toDate.getTime() + DAY_MS)
  return prisma.$queryRaw<TopContentRawRow[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (s."contentId", s."metricKey")
        s."contentId", s."metricKey", s.value, s."snapshotDate"
      FROM "ContentMetricSnapshot" s
      JOIN "AnalyticsContent" c ON c.id = s."contentId"
      WHERE c."socialAccountId" IN (${Prisma.join(accountIds)})
        AND s."snapshotDate" <= ${toDate}
      ORDER BY s."contentId", s."metricKey", s."snapshotDate" DESC, s."capturedAt" DESC
    ),
    active_content AS (
      SELECT c.id
      FROM "AnalyticsContent" c
      WHERE c."socialAccountId" IN (${Prisma.join(accountIds)})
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
        COALESCE(MAX(CASE WHEN l."metricKey" = 'ENGAGEMENTS' THEN l.value END),
          COALESCE(MAX(CASE WHEN l."metricKey" = 'LIKES' THEN l.value END), 0) +
          COALESCE(MAX(CASE WHEN l."metricKey" = 'COMMENTS' THEN l.value END), 0) +
          COALESCE(MAX(CASE WHEN l."metricKey" = 'SHARES' THEN l.value END), 0) +
          COALESCE(MAX(CASE WHEN l."metricKey" = 'SAVES' THEN l.value END), 0)
        ) AS score,
        MAX(ac."publishedAt") AS published_at
      FROM active_content c
      JOIN "AnalyticsContent" ac ON ac.id = c.id
      JOIN latest l ON l."contentId" = c.id
      GROUP BY c.id
      ORDER BY score DESC, published_at DESC NULLS LAST, c.id ASC
      LIMIT ${TOP_CONTENT_LIMIT}
    )
    SELECT c.id, c."socialAccountId", c."providerContentId", c."providerUrl", c."caption",
           c."mediaType", c."publishedAt", c.source, l."metricKey", l.value, l."snapshotDate"
    FROM scored s
    JOIN "AnalyticsContent" c ON c.id = s.id
    JOIN latest l ON l."contentId" = c.id
    ORDER BY s.score DESC, c."publishedAt" DESC NULLS LAST, c.id ASC
  `)
}

interface LatestRunRow {
  socialAccountId: string
  status: string
  startedAt: unknown
  completedAt: unknown
  errorCode: string | null
  errorMessage: string | null
}

async function queryLatestRuns(accountIds: string[]): Promise<Map<string, LatestRunRow>> {
  const out = new Map<string, LatestRunRow>()
  if (accountIds.length === 0) return out
  const rows = await prisma.$queryRaw<LatestRunRow[]>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountId")
      "socialAccountId", status, "startedAt", "completedAt", "errorCode", "errorMessage"
    FROM "AnalyticsSyncRun"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
    ORDER BY "socialAccountId", "startedAt" DESC, id DESC
  `)
  for (const row of rows) out.set(row.socialAccountId, row)
  return out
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
  currentFlow: Array<{ socialAccountId: string; metricKey: string; value: number }>
  previousFlow: Array<{ socialAccountId: string; metricKey: string; value: number }>
  reachCurrent: Set<string>
  reachPrevious: Set<string>
  latestCurrent: Map<string, FollowerSnapshotRow>
  latestPrevious: Map<string, FollowerSnapshotRow>
  baselinePrevious: Map<string, FollowerSnapshotRow>
  publishingCurrent: Map<string, number>
  publishingPrevious: Map<string, number>
  period: AnalyticsPeriodInfo
}): AccountMetricValues[] {
  const {
    accounts, currentFlow, previousFlow, reachCurrent, reachPrevious,
    latestCurrent, latestPrevious, baselinePrevious, publishingCurrent, publishingPrevious, period,
  } = input
  const flowCurrentByAccount = new Map<string, Map<string, number>>()
  for (const row of currentFlow) {
    if (!flowCurrentByAccount.has(row.socialAccountId)) flowCurrentByAccount.set(row.socialAccountId, new Map())
    flowCurrentByAccount.get(row.socialAccountId)!.set(row.metricKey, row.value)
  }
  const flowPreviousByAccount = new Map<string, Map<string, number>>()
  for (const row of previousFlow) {
    if (!flowPreviousByAccount.has(row.socialAccountId)) flowPreviousByAccount.set(row.socialAccountId, new Map())
    flowPreviousByAccount.get(row.socialAccountId)!.set(row.metricKey, row.value)
  }

  return accounts.map(account => {
    const current: Partial<Record<CanonicalMetricKey, number | null>> = {}
    const previous: Partial<Record<CanonicalMetricKey, number | null>> = {}
    const fillFlow = (target: Partial<Record<CanonicalMetricKey, number | null>>, source: Map<string, number> | undefined) => {
      if (!source) return
      for (const [metricKey, value] of source.entries()) {
        const def = getMetricDefinition(metricKey)
        if (!def) continue
        if (def.periodPolicy !== 'SUM') continue
        target[def.key] = value
      }
    }
    fillFlow(current, flowCurrentByAccount.get(account.id))
    fillFlow(previous, flowPreviousByAccount.get(account.id))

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
  extra: { platform?: string; brandId?: string } = {},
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
    accountCount: accounts.length,
    metrics: toSummaryMetrics(summaries),
    freshness,
  }
}

async function buildPublishingSection(input: {
  ownerId: string
  accountIds: string[]
  period: AnalyticsPeriodInfo
}): Promise<AnalyticsPublishingSummary> {
  const { ownerId, accountIds, period } = input
  const fromDate = dateAtUtcMidnight(period.from)
  const toEnd = new Date(dateAtUtcMidnight(period.to).getTime() + DAY_MS)
  const scopeFilter = accountIds.length > 0 ? { socialAccountId: { in: accountIds } } : null
  const accountFilter = scopeFilter ?? { socialAccount: { userId: ownerId } }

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
        ...(accountIds.length > 0 ? { targets: { some: { socialAccountId: { in: accountIds } } } } : {}),
      },
    }),
    prisma.post.count({
      where: {
        userId: ownerId,
        status: { in: ['PUBLISHED', 'PARTIAL'] },
        publishedAt: { gte: fromDate, lt: toEnd },
        ...(accountIds.length > 0 ? { targets: { some: { socialAccountId: { in: accountIds } } } } : {}),
      },
    }),
    prisma.post.count({
      where: {
        userId: ownerId,
        status: 'SCHEDULED',
        ...(accountIds.length > 0 ? { targets: { some: { socialAccountId: { in: accountIds } } } } : {}),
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
        ...(accountIds.length > 0 ? { targets: { some: { socialAccountId: { in: accountIds } } } } : {}),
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
      if (accountIds.length === 0) return Promise.resolve([])
      return prisma.$queryRaw<Array<{ date: string; count: number | bigint }>>(Prisma.sql`
        SELECT to_char(t."publishedAt", 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
        FROM "PostTarget" t
        JOIN "Post" p ON p.id = t."postId"
        WHERE p."userId" = ${ownerId}
          AND t."socialAccountId" IN (${Prisma.join(accountIds)})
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

export interface BuildDashboardInput {
  owner: { id: string; email?: string | null; name?: string | null }
  filters?: DashboardFilters
  now?: Date
  env?: Record<string, string | undefined>
}

export async function buildDashboardData(input: BuildDashboardInput): Promise<AnalyticsDashboardResponse> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const filters = input.filters ?? {}
  const period = resolvePeriod(filters, now)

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
    if (!selectedBrand) throw new AnalyticsQueryError('Brand not found.', 'brand_not_found', 404)
  }
  if (accountFilter) {
    const owned = accounts.find(account => account.id === accountFilter)
    if (!owned) throw new AnalyticsQueryError('Account not found.', 'account_not_found', 404)
    if (selectedBrand && !selectedBrand.accountIds.includes(owned.id)) {
      throw new AnalyticsQueryError('Account does not belong to the selected brand.', 'account_brand_mismatch', 404)
    }
    if (platformFilter && owned.platform.toUpperCase() !== platformFilter) {
      throw new AnalyticsQueryError('Account does not match the selected platform.', 'account_platform_mismatch', 404)
    }
  }

  const selectedAccounts = accounts.filter(account => {
    if (selectedBrand && !selectedBrand.accountIds.includes(account.id)) return false
    if (platformFilter && account.platform.toUpperCase() !== platformFilter) return false
    if (accountFilter && account.id !== accountFilter) return false
    return true
  })
  const selectedIds = selectedAccounts.map(account => account.id)
  const selectedBrandForAccount = (accountId: string): BrandGroup | null => brandByAccount.get(accountId) ?? null

  const [
    currentFlow, previousFlow,
    reachCurrent, reachPrevious,
    latestCurrent, latestPrevious, baselinePrevious,
    publishingCurrent, publishingPrevious,
  ] = await Promise.all([
    queryFlowTotals(selectedIds, period.from, period.to),
    queryFlowTotals(selectedIds, period.previous.from, period.previous.to),
    queryReachCoverage(selectedIds, period.from, period.to),
    queryReachCoverage(selectedIds, period.previous.from, period.previous.to),
    queryLatestFollowerSnapshots(selectedIds, period.to),
    queryLatestFollowerSnapshots(selectedIds, period.previous.to),
    queryLatestFollowerSnapshots(selectedIds, period.previous.from, true),
    queryPublishingCounts(input.owner.id, selectedIds, period.from, period.to),
    queryPublishingCounts(input.owner.id, selectedIds, period.previous.from, period.previous.to),
  ])

  const accountValues = buildAccountMetricValues({
    accounts: selectedAccounts,
    currentFlow,
    previousFlow,
    reachCurrent,
    reachPrevious,
    latestCurrent,
    latestPrevious,
    baselinePrevious,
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

  const [flowDaily, followerSeries, publishingDaily, topContentRows, states, latestRuns, publishing] = await Promise.all([
    queryFlowDailySeries(selectedIds, period.from, period.to),
    queryFollowerSeries(selectedIds, period.from, period.to),
    queryPublishingDaily(input.owner.id, selectedIds, period.from, period.to),
    queryTopContent(selectedIds, period),
    selectedIds.length > 0
      ? prisma.analyticsSyncState.findMany({
          where: { socialAccountId: { in: selectedIds } },
          select: {
            socialAccountId: true,
            enabled: true,
            syncFrequencyMinutes: true,
            lastAttemptAt: true,
            lastSuccessAt: true,
            lastErrorCode: true,
            lastErrorMessage: true,
            lastErrorAt: true,
          },
        })
      : Promise.resolve([]),
    queryLatestRuns(selectedIds),
    buildPublishingSection({
      ownerId: input.owner.id,
      accountIds: selectedIds,
      period,
    }),
  ])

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
  const optionsAccounts: AnalyticsAccountOption[] = accounts.map(account => {
    const evaluation = evaluateAccountCapability({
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
    }, env)
    capabilityByAccount.set(account.id, evaluation)
    return {
      id: account.id,
      name: account.name,
      platform: account.platform,
      accountType: account.accountType,
      handle: account.handle,
      brandId: brandByAccount.get(account.id)?.id ?? null,
      isActive: account.isActive,
      capabilityStatus: evaluation.status,
      capabilityReason: evaluation.reason,
    }
  })

  const optionsBrands: AnalyticsBrandOption[] = brandGroups.map(group => ({
    id: group.id,
    key: group.key,
    name: group.name,
    source: group.source,
    accountCount: group.accountIds.length,
  }))
  const optionsPlatforms = Array.from(new Set(accounts.map(account => account.platform))).sort()

  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const scopeAccountsAll = (group: BrandGroup | null) => selectedAccounts.filter(account => !group || group.accountIds.includes(account.id))
  const brandRowsOut: AnalyticsComparisonRow[] = (selectedBrand ? [selectedBrand] : brandGroups)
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
    .filter(row => (selectedBrand ? true : row.accountCount > 0))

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
      .slice(0, TOP_CONTENT_LIMIT)
  })()

  const staleHours = Number(env.ANALYTICS_STALE_HOURS) > 0 ? Number(env.ANALYTICS_STALE_HOURS) : 26
  const freshnessAccountsAll: AnalyticsFreshnessAccount[] = selectedAccounts.map(account => {
    const evaluation = capabilityByAccount.get(account.id)!
    const state = stateByAccount.get(account.id)
    const run = latestRuns.get(account.id)
    const lastSuccessAt = state?.lastSuccessAt ?? null
    const lastAttemptAt = state?.lastAttemptAt ?? null
    let freshnessState: AnalyticsFreshnessAccount['state']
    if (!evaluation.available) freshnessState = 'blocked'
    else if (state && !state.enabled) freshnessState = 'disabled'
    else if (!lastSuccessAt) freshnessState = 'never_synced'
    else if (state?.lastErrorAt && lastSuccessAt && state.lastErrorAt > lastSuccessAt) freshnessState = 'error'
    else if (now.getTime() - lastSuccessAt.getTime() > staleHours * 3600_000) freshnessState = 'stale'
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
      state: freshnessState,
    }
  })
  const freshnessAccounts = freshnessAccountsAll.slice(0, MAX_FRESHNESS_ACCOUNTS)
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
    truncated: freshnessAccountsAll.length > freshnessAccounts.length,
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
    topContent,
    freshness,
    capabilities: providerSummaryMatrix(),
    publishing,
    summary: publishing.summary,
    platformStats: publishing.platformStats,
    recentPosts: publishing.recentPosts,
    chartData: publishing.chartData,
  }
}

export function parseDashboardFilters(searchParams: URLSearchParams): DashboardFilters {
  return {
    ...(searchParams.get('from') ? { from: searchParams.get('from') ?? undefined } : {}),
    ...(searchParams.get('to') ? { to: searchParams.get('to') ?? undefined } : {}),
    ...(searchParams.get('brandId') ? { brandId: searchParams.get('brandId') ?? undefined } : {}),
    ...(searchParams.get('platform') ? { platform: searchParams.get('platform') ?? undefined } : {}),
    ...(searchParams.get('accountId') ? { accountId: searchParams.get('accountId') ?? undefined } : {}),
  }
}
