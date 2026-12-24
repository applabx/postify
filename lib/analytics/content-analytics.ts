import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { getSharedRedis } from '../redis'
import { parseInternalBrands, resolveBrandGroups, type BrandGroup } from './brands'
import { readAnalyticsCacheVersion } from './cache'
import { DAY_MS, dateAtUtcMidnight, isoDate, isValidIsoDate, todayUtc } from './dates'
import { getMetricDefinition, type CanonicalMetricKey } from './metrics'
import { prisma } from '../prisma'

export class ContentAnalyticsError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'ContentAnalyticsError'
    this.code = code
    this.status = status
  }
}

export const CONTENT_SORT_OPTIONS = [
  'published_desc', 'published_asc',
  'engagements_desc', 'engagements_asc',
  'impressions_desc', 'impressions_asc',
  'likes_desc', 'likes_asc',
  'comments_desc', 'comments_asc',
  'shares_desc', 'shares_asc',
  'link_clicks_desc', 'link_clicks_asc',
  'reach_desc', 'reach_asc',
  'engagement_rate_desc', 'engagement_rate_asc',
] as const
export type ContentSortOption = typeof CONTENT_SORT_OPTIONS[number]
export type ContentCoverageFilter = 'all' | 'with_metrics' | 'without_metrics'

export interface ContentAnalyticsFilters {
  from: string | null
  to: string | null
  brandId: string | null
  platform: string | null
  accountId: string | null
  q: string
  format: string | null
  coverage: ContentCoverageFilter
  sort: ContentSortOption
  page: number
  pageSize: number
}

export interface ContentAnalyticsRow {
  id: string
  accountId: string
  accountName: string
  platform: string
  brandId: string | null
  brandName: string | null
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: string | null
  source: string
  origin: 'POSTIFY' | 'HISTORICAL' | 'PROVIDER'
  metrics: Partial<Record<CanonicalMetricKey, number>>
  metricSnapshotDate: string | null
  metricCount: number
  hasMetrics: boolean
}

type RawContentRow = Record<string, unknown> & {
  id: string
  accountId: string
  accountName: string
  platform: string
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: Date | string | null
  source: string
  metricSnapshotDate: Date | string | null
  totalCount?: number | bigint
  withMetricsCount?: number | bigint
  withoutMetricsCount?: number | bigint
  postifyCount?: number | bigint
  earliestPublishedAt?: Date | string | null
  latestPublishedAt?: Date | string | null
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value === 'string' && value) {
    const t = Date.parse(value)
    if (Number.isFinite(t)) return new Date(t).toISOString()
  }
  return null
}

function isoDateOrNull(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return isoDate(value)
  if (typeof value === 'string' && value.length >= 10 && isValidIsoDate(value.slice(0, 10))) return value.slice(0, 10)
  return null
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function intOrZero(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.floor(n) : 0
}

function parsePositiveInt(value: string | null | undefined, fallback: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(max, Math.floor(parsed))
}

export function parseContentFilters(params: URLSearchParams): ContentAnalyticsFilters {
  const from = params.get('from')?.trim() || null
  const to = params.get('to')?.trim() || null
  if (from && !isValidIsoDate(from)) throw new ContentAnalyticsError('from must be YYYY-MM-DD.', 'invalid_date', 400)
  if (to && !isValidIsoDate(to)) throw new ContentAnalyticsError('to must be YYYY-MM-DD.', 'invalid_date', 400)
  if (from && to && from > to) throw new ContentAnalyticsError('from must be on or before to.', 'invalid_date_range', 400)
  const coverageRaw = (params.get('coverage') || 'all').trim().toLowerCase()
  const coverage: ContentCoverageFilter = ['all', 'with_metrics', 'without_metrics'].includes(coverageRaw)
    ? coverageRaw as ContentCoverageFilter
    : 'all'
  const sortRaw = (params.get('sort') || 'published_desc').trim().toLowerCase()
  const sort = (CONTENT_SORT_OPTIONS as readonly string[]).includes(sortRaw)
    ? sortRaw as ContentSortOption
    : 'published_desc'
  return {
    from,
    to,
    brandId: params.get('brandId')?.trim() || null,
    platform: params.get('platform')?.trim().toUpperCase() || null,
    accountId: params.get('accountId')?.trim() || null,
    q: (params.get('q') || '').trim().slice(0, 200),
    format: params.get('format')?.trim().toLowerCase() || null,
    coverage,
    sort,
    page: parsePositiveInt(params.get('page'), 1, 1_000_000),
    pageSize: parsePositiveInt(params.get('pageSize'), 25, 100),
  }
}

interface ContentScope {
  ownerId: string
  accounts: Array<{
    id: string; name: string; platform: string; handle: string | null; brandId: string | null
  }>
  selectedAccounts: Array<{
    id: string; name: string; platform: string; handle: string | null; brandId: string | null
  }>
  brandByAccount: Map<string, BrandGroup>
  groups: BrandGroup[]
  selectedBrand: BrandGroup | null
}

async function resolveContentScope(owner: { id: string; email?: string | null }, filters: ContentAnalyticsFilters): Promise<ContentScope> {
  const [brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, brandId: true,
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
  const brandByAccount = new Map<string, BrandGroup>()
  for (const group of groups) {
    for (const accountId of group.accountIds) brandByAccount.set(accountId, group)
  }
  let selectedBrand: BrandGroup | null = null
  if (filters.brandId) {
    selectedBrand = groups.find(group => group.id === filters.brandId || group.key === filters.brandId) ?? null
    if (!selectedBrand) throw new ContentAnalyticsError('Brand not found.', 'brand_not_found', 404)
  }
  if (filters.accountId) {
    const owned = accounts.find(account => account.id === filters.accountId)
    if (!owned) throw new ContentAnalyticsError('Account not found.', 'account_not_found', 404)
    if (selectedBrand && !selectedBrand.accountIds.includes(owned.id)) {
      throw new ContentAnalyticsError('Account does not belong to the selected brand.', 'account_brand_mismatch', 404)
    }
    if (filters.platform && owned.platform.toUpperCase() !== filters.platform) {
      throw new ContentAnalyticsError('Account does not match the selected platform.', 'account_platform_mismatch', 404)
    }
  }
  const selectedAccounts = accounts.filter(account => {
    if (selectedBrand && !selectedBrand.accountIds.includes(account.id)) return false
    if (filters.platform && account.platform.toUpperCase() !== filters.platform) return false
    if (filters.accountId && account.id !== filters.accountId) return false
    return true
  })
  return { ownerId: owner.id, accounts, selectedAccounts, brandByAccount, groups, selectedBrand }
}

function baseContentWhere(scope: ContentScope, filters: ContentAnalyticsFilters): Prisma.Sql {
  if (scope.selectedAccounts.length === 0) return Prisma.sql`FALSE`
  const conditions: Prisma.Sql[] = [
    Prisma.sql`c."socialAccountId" IN (${Prisma.join(scope.selectedAccounts.map(account => account.id))})`,
  ]
  if (filters.from) {
    conditions.push(Prisma.sql`c."publishedAt" >= ${dateAtUtcMidnight(filters.from)}`)
  }
  if (filters.to) {
    const end = new Date(dateAtUtcMidnight(filters.to).getTime() + DAY_MS)
    conditions.push(Prisma.sql`c."publishedAt" < ${end}`)
  }
  if (filters.format) {
    conditions.push(Prisma.sql`lower(coalesce(c."mediaType", 'unknown')) = ${filters.format}`)
  }
  if (filters.q) {
    const q = filters.q.toLowerCase()
    conditions.push(Prisma.sql`(
      position(${q} in lower(coalesce(c.caption, ''))) > 0
      OR position(${q} in lower(coalesce(c."providerUrl", ''))) > 0
      OR position(${q} in lower(c."providerContentId")) > 0
    )`)
  }
  return Prisma.join(conditions, ' AND ')
}

function cteBody(where: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`filtered AS (
      SELECT c.id, c."socialAccountId", c."providerContentId", c."providerUrl",
             c.caption, c."mediaType", c."publishedAt", c.source
      FROM "AnalyticsContent" c
      WHERE ${where}
    ),
    metrics AS (
      SELECT DISTINCT ON (s."contentId", s."metricKey", s."providerMetric")
        s."contentId", s."metricKey", s."providerMetric", s.value, s."snapshotDate"
      FROM "ContentMetricSnapshot" s
      JOIN filtered f ON f.id = s."contentId"
      ORDER BY s."contentId", s."metricKey", s."providerMetric", s."snapshotDate" DESC, s."capturedAt" DESC, s.id DESC
    ),
    agg AS (
      SELECT "contentId",
        SUM(CASE WHEN "metricKey" = 'ENGAGEMENTS' THEN value END)::float8 AS engagements,
        SUM(CASE WHEN "metricKey" = 'IMPRESSIONS' THEN value END)::float8 AS impressions,
        SUM(CASE WHEN "metricKey" = 'LIKES' THEN value END)::float8 AS likes,
        SUM(CASE WHEN "metricKey" = 'COMMENTS' THEN value END)::float8 AS comments,
        SUM(CASE WHEN "metricKey" = 'SHARES' THEN value END)::float8 AS shares,
        SUM(CASE WHEN "metricKey" = 'SAVES' THEN value END)::float8 AS saves,
        SUM(CASE WHEN "metricKey" = 'LINK_CLICKS' THEN value END)::float8 AS link_clicks,
        SUM(CASE WHEN "metricKey" = 'REACH' THEN value END)::float8 AS reach,
        MAX(CASE WHEN "metricKey" = 'ENGAGEMENT_RATE' THEN value END)::float8 AS engagement_rate,
        COUNT(*)::int AS metric_count,
        MAX("snapshotDate") AS metric_snapshot_date
      FROM metrics
      GROUP BY "contentId"
    )`
}

function coverageWhere(coverage: ContentCoverageFilter): Prisma.Sql {
  if (coverage === 'with_metrics') return Prisma.sql`coalesce(agg.metric_count, 0) > 0`
  if (coverage === 'without_metrics') return Prisma.sql`coalesce(agg.metric_count, 0) = 0`
  return Prisma.sql`TRUE`
}

const SORT_SQL: Record<ContentSortOption, Prisma.Sql> = {
  published_desc: Prisma.sql`c."publishedAt" DESC NULLS LAST, c.id ASC`,
  published_asc: Prisma.sql`c."publishedAt" ASC NULLS LAST, c.id ASC`,
  engagements_desc: Prisma.sql`CASE WHEN agg.engagements IS NULL THEN 1 ELSE 0 END, agg.engagements DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  engagements_asc: Prisma.sql`CASE WHEN agg.engagements IS NULL THEN 1 ELSE 0 END, agg.engagements ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  impressions_desc: Prisma.sql`CASE WHEN agg.impressions IS NULL THEN 1 ELSE 0 END, agg.impressions DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  impressions_asc: Prisma.sql`CASE WHEN agg.impressions IS NULL THEN 1 ELSE 0 END, agg.impressions ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  likes_desc: Prisma.sql`CASE WHEN agg.likes IS NULL THEN 1 ELSE 0 END, agg.likes DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  likes_asc: Prisma.sql`CASE WHEN agg.likes IS NULL THEN 1 ELSE 0 END, agg.likes ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  comments_desc: Prisma.sql`CASE WHEN agg.comments IS NULL THEN 1 ELSE 0 END, agg.comments DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  comments_asc: Prisma.sql`CASE WHEN agg.comments IS NULL THEN 1 ELSE 0 END, agg.comments ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  shares_desc: Prisma.sql`CASE WHEN agg.shares IS NULL THEN 1 ELSE 0 END, agg.shares DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  shares_asc: Prisma.sql`CASE WHEN agg.shares IS NULL THEN 1 ELSE 0 END, agg.shares ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  link_clicks_desc: Prisma.sql`CASE WHEN agg.link_clicks IS NULL THEN 1 ELSE 0 END, agg.link_clicks DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  link_clicks_asc: Prisma.sql`CASE WHEN agg.link_clicks IS NULL THEN 1 ELSE 0 END, agg.link_clicks ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  reach_desc: Prisma.sql`CASE WHEN agg.reach IS NULL THEN 1 ELSE 0 END, agg.reach DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  reach_asc: Prisma.sql`CASE WHEN agg.reach IS NULL THEN 1 ELSE 0 END, agg.reach ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  engagement_rate_desc: Prisma.sql`CASE WHEN agg.engagement_rate IS NULL THEN 1 ELSE 0 END, agg.engagement_rate DESC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
  engagement_rate_asc: Prisma.sql`CASE WHEN agg.engagement_rate IS NULL THEN 1 ELSE 0 END, agg.engagement_rate ASC, c."publishedAt" DESC NULLS LAST, c.id ASC`,
}

export interface ContentAnalyticsSummary {
  total: number
  withMetrics: number
  withoutMetrics: number
  coveragePercent: number | null
  postifyCount: number
  historicalCount: number
  earliestPublishedAt: string | null
  latestPublishedAt: string | null
  lifetimeNote: string
}

export interface ContentAnalyticsAnalysis {
  caveats: string[]
  publishingFrequency: {
    totalWithPublishedAt: number
    averagePerWeek: number | null
    weeks: Array<{ week: string; count: number }>
    truncated: boolean
  }
  byFormat: Array<{
    format: string; count: number; withMetrics: number
    averageEngagements: number | null; averageImpressions: number | null
  }>
  byDayOfWeek: Array<{
    day: number; label: string; count: number; withMetrics: number
    averageEngagements: number | null; averageImpressions: number | null
  }>
  byTimeOfDay: Array<{
    hourStart: number; label: string; count: number; withMetrics: number
    averageEngagements: number | null; averageImpressions: number | null
  }>
  engagementDistribution: Array<{ bucket: string; count: number }>
  contentAge: Array<{
    bucket: string; count: number; withMetrics: number
    averageEngagements: number | null; averageImpressions: number | null
  }>
  repeatedUrls: Array<{
    url: string; count: number; withMetrics: number
    totalEngagements: number | null; averageEngagements: number | null
    totalImpressions: number | null; latestPublishedAt: string | null
  }>
}

export interface ContentAnalyticsResponse {
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  filters: ContentAnalyticsFilters
  scope: { accountCount: number; brandId: string | null; brandName: string | null; platform: string | null; accountId: string | null }
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean }
  summary: ContentAnalyticsSummary
  items: ContentAnalyticsRow[]
  facets: { formats: string[]; sortOptions: readonly string[] }
  analysis: ContentAnalyticsAnalysis
}

const EMPTY_ANALYSIS: ContentAnalyticsAnalysis = {
  caveats: [
    'Descriptive associations only; these views do not establish causality.',
    'Missing metrics are excluded from averages and are never treated as zero or underperformance.',
    'Lifetime content snapshots are not age-adjusted; comparisons across publication dates need caution.',
    'Provider definitions and metric availability differ by platform; post metrics are not interchangeable with account-level daily metrics.',
  ],
  publishingFrequency: { totalWithPublishedAt: 0, averagePerWeek: null, weeks: [], truncated: false },
  byFormat: [],
  byDayOfWeek: [],
  byTimeOfDay: [],
  engagementDistribution: [],
  contentAge: [],
  repeatedUrls: [],
}

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ENGAGEMENT_BUCKETS = ['0', '1-9', '10-49', '50-199', '200-499', '500+']
const AGE_BUCKETS = ['0-6 days', '7-29 days', '30-89 days', '90-179 days', '180-364 days', '365+ days']

async function buildAnalysis(baseWhere: Prisma.Sql, now: Date): Promise<ContentAnalyticsAnalysis> {
  const cte = cteBody(baseWhere)
  const nowDate = todayUtc(now)
  const [weeksRows, formatRows, dowRows, hourRows, distRows, ageRows, urlRows] = await Promise.all([
    prisma.$queryRaw<Array<{ week: string; count: number | bigint }>>(Prisma.sql`
      WITH ${cte}
      SELECT to_char(date_trunc('week', c."publishedAt"), 'YYYY-MM-DD') AS week, COUNT(*)::int AS count
      FROM filtered c
      WHERE c."publishedAt" IS NOT NULL
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte}
      SELECT lower(coalesce(c."mediaType", 'unknown')) AS format,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        AVG(agg.engagements) FILTER (WHERE agg.engagements IS NOT NULL)::float8 AS avg_engagements,
        AVG(agg.impressions) FILTER (WHERE agg.impressions IS NOT NULL)::float8 AS avg_impressions
      FROM filtered c
      LEFT JOIN agg ON agg."contentId" = c.id
      GROUP BY 1
      ORDER BY count DESC, format ASC
    `),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte}
      SELECT EXTRACT(DOW FROM c."publishedAt")::int AS day,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        AVG(agg.engagements) FILTER (WHERE agg.engagements IS NOT NULL)::float8 AS avg_engagements,
        AVG(agg.impressions) FILTER (WHERE agg.impressions IS NOT NULL)::float8 AS avg_impressions
      FROM filtered c
      LEFT JOIN agg ON agg."contentId" = c.id
      WHERE c."publishedAt" IS NOT NULL
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte}
      SELECT (floor(EXTRACT(HOUR FROM c."publishedAt") / 4) * 4)::int AS hour_start,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        AVG(agg.engagements) FILTER (WHERE agg.engagements IS NOT NULL)::float8 AS avg_engagements,
        AVG(agg.impressions) FILTER (WHERE agg.impressions IS NOT NULL)::float8 AS avg_impressions
      FROM filtered c
      LEFT JOIN agg ON agg."contentId" = c.id
      WHERE c."publishedAt" IS NOT NULL
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    prisma.$queryRaw<Array<{ bucket: string; count: number | bigint }>>(Prisma.sql`
      WITH ${cte}
      SELECT CASE
          WHEN agg.engagements = 0 THEN '0'
          WHEN agg.engagements < 10 THEN '1-9'
          WHEN agg.engagements < 50 THEN '10-49'
          WHEN agg.engagements < 200 THEN '50-199'
          WHEN agg.engagements < 500 THEN '200-499'
          ELSE '500+'
        END AS bucket,
        COUNT(*)::int AS count
      FROM filtered c
      JOIN agg ON agg."contentId" = c.id
      WHERE agg.engagements IS NOT NULL
      GROUP BY 1
    `),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte}
      SELECT CASE
          WHEN c."publishedAt" IS NULL THEN 'Unknown date'
          WHEN ${nowDate}::date - c."publishedAt"::date < 7 THEN '0-6 days'
          WHEN ${nowDate}::date - c."publishedAt"::date < 30 THEN '7-29 days'
          WHEN ${nowDate}::date - c."publishedAt"::date < 90 THEN '30-89 days'
          WHEN ${nowDate}::date - c."publishedAt"::date < 180 THEN '90-179 days'
          WHEN ${nowDate}::date - c."publishedAt"::date < 365 THEN '180-364 days'
          ELSE '365+ days'
        END AS bucket,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        AVG(agg.engagements) FILTER (WHERE agg.engagements IS NOT NULL)::float8 AS avg_engagements,
        AVG(agg.impressions) FILTER (WHERE agg.impressions IS NOT NULL)::float8 AS avg_impressions
      FROM filtered c
      LEFT JOIN agg ON agg."contentId" = c.id
      WHERE c."publishedAt" IS NOT NULL
      GROUP BY 1
    `),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte},
      links AS (
        SELECT c.id, c."publishedAt",
          lower(replace(regexp_replace(substring(c.caption from 'https?://[^[:space:]<>"]+'), '[).,;]+$', ''), chr(92), '')) AS url
        FROM filtered c
        WHERE c.caption ~* 'https?://'
      )
      SELECT l.url,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        SUM(CASE WHEN agg.engagements IS NOT NULL THEN agg.engagements ELSE 0 END)::float8 AS total_engagements,
        AVG(agg.engagements) FILTER (WHERE agg.engagements IS NOT NULL)::float8 AS avg_engagements,
        SUM(CASE WHEN agg.impressions IS NOT NULL THEN agg.impressions ELSE 0 END)::float8 AS total_impressions,
        MAX(l."publishedAt") AS latest_published_at
      FROM links l
      LEFT JOIN agg ON agg."contentId" = l.id
      WHERE l.url IS NOT NULL AND l.url <> ''
      GROUP BY l.url
      HAVING COUNT(*) >= 2
      ORDER BY count DESC, total_engagements DESC NULLS LAST
      LIMIT 15
    `),
  ])

  const allWeeks = weeksRows.map(row => ({ week: String(row.week), count: intOrZero(row.count) }))
  const totalWithPublishedAt = allWeeks.reduce((sum, row) => sum + row.count, 0)
  let averagePerWeek: number | null = null
  if (allWeeks.length > 0 && totalWithPublishedAt > 0) {
    const first = new Date(`${allWeeks[0].week}T00:00:00Z`).getTime()
    const last = new Date(`${allWeeks[allWeeks.length - 1].week}T00:00:00Z`).getTime()
    const spanWeeks = Math.max(1, Math.floor((last - first) / (7 * DAY_MS)) + 1)
    averagePerWeek = totalWithPublishedAt / spanWeeks
  }
  const weeksTruncated = allWeeks.length > 104
  const weeks = weeksTruncated ? allWeeks.slice(-104) : allWeeks

  const distMap = new Map(distRows.map(row => [String(row.bucket), intOrZero(row.count)]))
  const engagementDistribution = ENGAGEMENT_BUCKETS.map(bucket => ({ bucket, count: distMap.get(bucket) ?? 0 }))

  const ageMap = new Map(ageRows.map(row => [String(row.bucket), row]))
  const contentAge = AGE_BUCKETS.map(bucket => {
    const row = ageMap.get(bucket)
    return {
      bucket,
      count: intOrZero(row?.count),
      withMetrics: intOrZero(row?.with_metrics),
      averageEngagements: numOrNull(row?.avg_engagements),
      averageImpressions: numOrNull(row?.avg_impressions),
    }
  })

  const dowMap = new Map(dowRows.map(row => [intOrZero(row.day), row]))
  const byDayOfWeek = DAY_LABELS.map((label, day) => {
    const row = dowMap.get(day)
    return {
      day, label,
      count: intOrZero(row?.count),
      withMetrics: intOrZero(row?.with_metrics),
      averageEngagements: numOrNull(row?.avg_engagements),
      averageImpressions: numOrNull(row?.avg_impressions),
    }
  })

  const hourMap = new Map(hourRows.map(row => [intOrZero(row.hour_start), row]))
  const byTimeOfDay = [0, 4, 8, 12, 16, 20].map(hourStart => {
    const row = hourMap.get(hourStart)
    const end = hourStart + 4
    return {
      hourStart,
      label: `${String(hourStart).padStart(2, '0')}:00–${String(end === 24 ? 23 : end).padStart(2, '0')}:${end === 24 ? '59' : '59'} UTC`,
      count: intOrZero(row?.count),
      withMetrics: intOrZero(row?.with_metrics),
      averageEngagements: numOrNull(row?.avg_engagements),
      averageImpressions: numOrNull(row?.avg_impressions),
    }
  })

  return {
    caveats: EMPTY_ANALYSIS.caveats,
    publishingFrequency: {
      totalWithPublishedAt,
      averagePerWeek,
      weeks,
      truncated: weeksTruncated,
    },
    byFormat: formatRows.map(row => ({
      format: String(row.format ?? 'unknown'),
      count: intOrZero(row.count),
      withMetrics: intOrZero(row.with_metrics),
      averageEngagements: numOrNull(row.avg_engagements),
      averageImpressions: numOrNull(row.avg_impressions),
    })),
    byDayOfWeek,
    byTimeOfDay,
    engagementDistribution,
    contentAge,
    repeatedUrls: urlRows.map(row => ({
      url: String(row.url),
      count: intOrZero(row.count),
      withMetrics: intOrZero(row.with_metrics),
      totalEngagements: numOrNull(row.total_engagements),
      averageEngagements: numOrNull(row.avg_engagements),
      totalImpressions: numOrNull(row.total_impressions),
      latestPublishedAt: isoOrNull(row.latest_published_at),
    })),
  }
}

async function queryFormats(scope: ContentScope): Promise<string[]> {
  if (scope.selectedAccounts.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ format: string }>>(Prisma.sql`
    SELECT DISTINCT lower(coalesce("mediaType", 'unknown')) AS format
    FROM "AnalyticsContent"
    WHERE "socialAccountId" IN (${Prisma.join(scope.selectedAccounts.map(account => account.id))})
    ORDER BY 1 ASC
  `)
  return rows.map(row => String(row.format)).filter(Boolean)
}

const localContentCache = new Map<string, { expiresAt: number; data: ContentAnalyticsResponse }>()
const CONTENT_CACHE_PREFIX = 'postify:analytics:content:v1'

function hashKey(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

export async function buildContentAnalytics(
  owner: { id: string; email?: string | null },
  filters: ContentAnalyticsFilters,
  options: { now?: Date } = {},
): Promise<ContentAnalyticsResponse> {
  const now = options.now ?? new Date()
  const scope = await resolveContentScope(owner, filters)
  const where = baseContentWhere(scope, filters)
  const cte = cteBody(where)
  const covWhere = coverageWhere(filters.coverage)
  const offset = (filters.page - 1) * filters.pageSize
  const order = SORT_SQL[filters.sort] ?? SORT_SQL.published_desc

  const [rows, formats, analysis] = await Promise.all([
    prisma.$queryRaw<RawContentRow[]>(Prisma.sql`
      WITH ${cte}
      SELECT c.id,
        c."socialAccountId" AS "accountId",
        a.name AS "accountName",
        a.platform::text AS platform,
        c."providerContentId",
        c."providerUrl",
        c.caption,
        c."mediaType",
        c."publishedAt",
        c.source,
        agg.engagements, agg.impressions, agg.likes, agg.comments, agg.shares,
        agg.saves, agg.link_clicks, agg.reach, agg.engagement_rate,
        agg.metric_count, agg.metric_snapshot_date AS "metricSnapshotDate",
        COUNT(*) OVER()::int AS "totalCount",
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0) OVER()::int AS "withMetricsCount",
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) = 0) OVER()::int AS "withoutMetricsCount",
        COUNT(*) FILTER (WHERE c.source = 'POSTIFY') OVER()::int AS "postifyCount",
        MIN(c."publishedAt") OVER() AS "earliestPublishedAt",
        MAX(c."publishedAt") OVER() AS "latestPublishedAt"
      FROM filtered c
      JOIN "SocialAccount" a ON a.id = c."socialAccountId"
      LEFT JOIN agg ON agg."contentId" = c.id
      WHERE ${covWhere}
      ORDER BY ${order}
      LIMIT ${filters.pageSize + 1} OFFSET ${offset}
    `),
    queryFormats(scope),
    buildAnalysis(where, now),
  ])

  const hasMore = rows.length > filters.pageSize
  const pageRows = hasMore ? rows.slice(0, filters.pageSize) : rows
  let total = intOrZero(pageRows[0]?.totalCount)
  let withMetrics = intOrZero(pageRows[0]?.withMetricsCount)
  let withoutMetrics = intOrZero(pageRows[0]?.withoutMetricsCount)
  let postifyCount = intOrZero(pageRows[0]?.postifyCount)
  let earliestPublishedAt = isoOrNull(pageRows[0]?.earliestPublishedAt)
  let latestPublishedAt = isoOrNull(pageRows[0]?.latestPublishedAt)
  if (pageRows.length === 0) {
    const fallback = await prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      WITH ${cte}
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) > 0)::int AS with_metrics,
        COUNT(*) FILTER (WHERE coalesce(agg.metric_count, 0) = 0)::int AS without_metrics,
        COUNT(*) FILTER (WHERE c.source = 'POSTIFY')::int AS postify_count,
        MIN(c."publishedAt") AS earliest,
        MAX(c."publishedAt") AS latest
      FROM filtered c
      LEFT JOIN agg ON agg."contentId" = c.id
      WHERE ${covWhere}
    `)
    total = intOrZero(fallback[0]?.total)
    withMetrics = intOrZero(fallback[0]?.with_metrics)
    withoutMetrics = intOrZero(fallback[0]?.without_metrics)
    postifyCount = intOrZero(fallback[0]?.postify_count)
    earliestPublishedAt = isoOrNull(fallback[0]?.earliest)
    latestPublishedAt = isoOrNull(fallback[0]?.latest)
  }

  const items: ContentAnalyticsRow[] = pageRows.map(row => {
    const metrics: Partial<Record<CanonicalMetricKey, number>> = {}
    const metricMap: Array<[string, CanonicalMetricKey]> = [
      ['engagements', 'ENGAGEMENTS'],
      ['impressions', 'IMPRESSIONS'],
      ['likes', 'LIKES'],
      ['comments', 'COMMENTS'],
      ['shares', 'SHARES'],
      ['saves', 'SAVES'],
      ['link_clicks', 'LINK_CLICKS'],
      ['reach', 'REACH'],
      ['engagement_rate', 'ENGAGEMENT_RATE'],
    ]
    for (const [field, key] of metricMap) {
      const value = numOrNull(row[field])
      if (value !== null && getMetricDefinition(key)) metrics[key] = value
    }
    const account = scope.selectedAccounts.find(a => a.id === row.accountId)
    const brand = scope.brandByAccount.get(row.accountId) ?? null
    const metricCount = intOrZero(row.metric_count)
    const source = String(row.source || 'HISTORICAL')
    return {
      id: row.id,
      accountId: row.accountId,
      accountName: account?.name ?? String(row.accountName),
      platform: String(row.platform),
      brandId: brand?.id ?? null,
      brandName: brand?.name ?? null,
      providerContentId: row.providerContentId,
      providerUrl: row.providerUrl,
      caption: row.caption,
      mediaType: row.mediaType,
      publishedAt: isoOrNull(row.publishedAt),
      source,
      origin: source === 'POSTIFY' ? 'POSTIFY' : source === 'PROVIDER' ? 'PROVIDER' : 'HISTORICAL',
      metrics,
      metricSnapshotDate: isoDateOrNull(row.metricSnapshotDate),
      metricCount,
      hasMetrics: metricCount > 0,
    }
  })

  const dataOrigin: 'production' | 'fixture' = scope.accounts.some(account => account.name.startsWith('[fixture]')) ? 'fixture' : 'production'
  const summary: ContentAnalyticsSummary = {
    total,
    withMetrics,
    withoutMetrics,
    coveragePercent: total > 0 ? Math.round((withMetrics / total) * 1000) / 10 : null,
    postifyCount,
    historicalCount: Math.max(0, total - postifyCount),
    earliestPublishedAt,
    latestPublishedAt,
    lifetimeNote: 'Content metrics are latest provider lifetime snapshots at the snapshot date, not reconstructed daily history.',
  }

  return {
    generatedAt: now.toISOString(),
    dataOrigin,
    filters,
    scope: {
      accountCount: scope.selectedAccounts.length,
      brandId: scope.selectedBrand?.id ?? null,
      brandName: scope.selectedBrand?.name ?? null,
      platform: filters.platform,
      accountId: filters.accountId,
    },
    pagination: { page: filters.page, pageSize: filters.pageSize, total, hasMore },
    summary,
    items,
    facets: { formats, sortOptions: CONTENT_SORT_OPTIONS },
    analysis,
  }
}

export async function getContentAnalyticsCached(
  owner: { id: string; email?: string | null },
  filters: ContentAnalyticsFilters,
  options: { env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<{ data: ContentAnalyticsResponse; cacheStatus: 'HIT' | 'MISS' | 'BYPASS'; cacheSource: 'memory' | 'redis' | null }> {
  const env = options.env ?? process.env
  if (env.ANALYTICS_CACHE_DISABLED === 'true') {
    return { data: await buildContentAnalytics(owner, filters, options), cacheStatus: 'BYPASS', cacheSource: null }
  }
  const version = await readAnalyticsCacheVersion(owner.id)
  const keyHash = hashKey({ ownerId: owner.id, version, filters })
  const localKey = `${owner.id}:${version}:${keyHash}`
  const nowMs = Date.now()
  const local = localContentCache.get(localKey)
  if (local && local.expiresAt > nowMs) {
    return { data: local.data, cacheStatus: 'HIT', cacheSource: 'memory' }
  }
  const redisKey = `${CONTENT_CACHE_PREFIX}:${owner.id}:${version}:${keyHash}`
  const redis = await getSharedRedis()
  if (redis) {
    try {
      const cached = await redis.get(redisKey)
      if (cached) {
        const data = JSON.parse(cached) as ContentAnalyticsResponse
        localContentCache.set(localKey, { expiresAt: nowMs + 10_000, data })
        return { data, cacheStatus: 'HIT', cacheSource: 'redis' }
      }
    } catch { /* fall through */ }
  }
  const data = await buildContentAnalytics(owner, filters, options)
  localContentCache.set(localKey, { expiresAt: nowMs + 60_000, data })
  if (localContentCache.size > 100) {
    for (const [key, entry] of localContentCache) {
      if (entry.expiresAt <= nowMs) localContentCache.delete(key)
    }
    while (localContentCache.size > 100) {
      const first = localContentCache.keys().next().value
      if (first === undefined) break
      localContentCache.delete(first)
    }
  }
  if (redis) {
    try { await redis.set(redisKey, JSON.stringify(data), 'EX', 60) } catch { /* best effort */ }
  }
  return { data, cacheStatus: 'MISS', cacheSource: null }
}

export interface ContentDetailMetric {
  metricKey: string
  metricLabel: string
  providerMetric: string
  value: number
  unit: string
  snapshotDate: string | null
  capturedAt: string | null
  source: string
  isEstimated: boolean
  periodStart: string | null
  periodEnd: string | null
}

export interface ContentDetailResponse {
  item: ContentAnalyticsRow & {
    metadata: unknown
    firstSeenAt: string | null
    lastSyncedAt: string | null
    metricSnapshots: ContentDetailMetric[]
  }
  notes: string[]
}

export async function getContentDetailForOwner(owner: { id: string; email?: string | null }, contentId: string): Promise<ContentDetailResponse> {
  const content = await prisma.analyticsContent.findFirst({
    where: { id: contentId, socialAccount: { userId: owner.id } },
    include: { socialAccount: { select: { id: true, name: true, platform: true, brandId: true } } },
  })
  if (!content) throw new ContentAnalyticsError('Content not found.', 'content_not_found', 404)
  const [brandRows, snapshots] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
    }),
    prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT DISTINCT ON (s."metricKey", s."providerMetric")
        s."metricKey", s."providerMetric", s.value, s.unit, s."snapshotDate", s."capturedAt",
        s.source, s."isEstimated", s."periodStart", s."periodEnd"
      FROM "ContentMetricSnapshot" s
      WHERE s."contentId" = ${content.id}
      ORDER BY s."metricKey", s."providerMetric", s."snapshotDate" DESC, s."capturedAt" DESC, s.id DESC
    `),
  ])
  const groups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRows,
    accounts: [{
      id: content.socialAccount.id,
      userId: owner.id,
      platform: String(content.socialAccount.platform),
      accountType: 'PAGE',
      name: content.socialAccount.name,
      brandId: content.socialAccount.brandId,
    }],
    internalBrands: parseInternalBrands(),
  })
  const brand = groups.find(group => group.accountIds.includes(content.socialAccount.id)) ?? null
  const metricSnapshots: ContentDetailMetric[] = snapshots.map(row => {
    const def = getMetricDefinition(String(row.metricKey))
    return {
      metricKey: String(row.metricKey),
      metricLabel: def?.label ?? String(row.metricKey),
      providerMetric: String(row.providerMetric),
      value: numOrNull(row.value) ?? 0,
      unit: String(row.unit ?? 'count'),
      snapshotDate: isoDateOrNull(row.snapshotDate),
      capturedAt: isoOrNull(row.capturedAt),
      source: String(row.source ?? 'PROVIDER'),
      isEstimated: Boolean(row.isEstimated),
      periodStart: isoOrNull(row.periodStart),
      periodEnd: isoOrNull(row.periodEnd),
    }
  })
  const metrics: Partial<Record<CanonicalMetricKey, number>> = {}
  let metricSnapshotDate: string | null = null
  for (const snapshot of metricSnapshots) {
    const key = snapshot.metricKey as CanonicalMetricKey
    if (!getMetricDefinition(key)) continue
    const existing = metrics[key]
    if (snapshot.metricKey === 'ENGAGEMENT_RATE') metrics[key] = existing === undefined ? snapshot.value : Math.max(existing, snapshot.value)
    else metrics[key] = (existing ?? 0) + snapshot.value
    if (snapshot.snapshotDate && (!metricSnapshotDate || snapshot.snapshotDate > metricSnapshotDate)) metricSnapshotDate = snapshot.snapshotDate
  }
  const source = content.source
  return {
    item: {
      id: content.id,
      accountId: content.socialAccount.id,
      accountName: content.socialAccount.name,
      platform: String(content.socialAccount.platform),
      brandId: brand?.id ?? null,
      brandName: brand?.name ?? null,
      providerContentId: content.providerContentId,
      providerUrl: content.providerUrl,
      caption: content.caption,
      mediaType: content.mediaType,
      publishedAt: content.publishedAt ? content.publishedAt.toISOString() : null,
      source,
      origin: source === 'POSTIFY' ? 'POSTIFY' : source === 'PROVIDER' ? 'PROVIDER' : 'HISTORICAL',
      metrics,
      metricSnapshotDate,
      metricCount: metricSnapshots.length,
      hasMetrics: metricSnapshots.length > 0,
      metadata: content.metadata ?? null,
      firstSeenAt: content.firstSeenAt.toISOString(),
      lastSyncedAt: content.lastSyncedAt.toISOString(),
      metricSnapshots,
    },
    notes: [
      source === 'POSTIFY'
        ? 'Publication origin: Postify (linked PostTarget); provider content identity preserved.'
        : 'Publication origin: native/historical provider content discovered outside Postify.',
      'Metrics are latest provider lifetime snapshots at the snapshot date; historical daily series are not reconstructed for individual posts.',
      'Missing metric snapshots remain absent, never zero.',
    ],
  }
}
