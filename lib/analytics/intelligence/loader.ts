import { Prisma } from '@prisma/client'
import { prisma } from '../../prisma'
import { parseInternalBrands, resolveBrandGroups, type BrandGroup } from '../brands'
import { DAY_MS, addDaysIso, dateAtUtcMidnight, daysInclusive, isValidIsoDate, isoDate, todayUtc } from '../dates'
import { isCanonicalMetricKey, type CanonicalMetricKey } from '../metrics'
import { staleThresholdHours } from '../portfolio'
import { evaluateAccountCapability } from '../providers'
import type { IntelligenceConfig } from './config'
import type {
  BrandMeta,
  DailyMetricRow,
  FlowTotalRow,
  FollowerGrowthSnapshot,
  FollowerSeriesRow,
  PublishingDailyRow,
} from './analysis'
import type {
  AccountRecord,
  ContentRecord,
  IntelligenceFilters,
  IntelligencePeriod,
} from './types'

export class IntelligenceQueryError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'IntelligenceQueryError'
    this.code = code
    this.status = status
  }
}

const MAX_RANGE_DAYS = 730

function parseDateFilters(filters: IntelligenceFilters, now: Date): IntelligencePeriod {
  const to = filters.to?.trim() || addDaysIso(todayUtc(now), -1)
  const from = filters.from?.trim() || addDaysIso(to, -29)
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    throw new IntelligenceQueryError('Date filters must be valid YYYY-MM-DD dates.', 'invalid_date', 400)
  }
  if (from > to) throw new IntelligenceQueryError('Start date must be on or before end date.', 'invalid_date_range', 400)
  const days = daysInclusive(from, to)
  if (days > MAX_RANGE_DAYS) {
    throw new IntelligenceQueryError(`Date range cannot exceed ${MAX_RANGE_DAYS} days.`, 'date_range_too_large', 400)
  }
  const previousTo = addDaysIso(from, -1)
  const previousFrom = addDaysIso(previousTo, -(days - 1))
  return { from, to, days, previous: { from: previousFrom, to: previousTo, days }, timezone: 'UTC' }
}

function timestampToIso(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value === 'string' && value) {
    const time = Date.parse(value)
    return Number.isFinite(time) ? new Date(time).toISOString() : null
  }
  return null
}

function dbDateToIso(value: unknown): string | null {
  if (typeof value === 'string') {
    const date = value.slice(0, 10)
    return isValidIsoDate(date) ? date : null
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return isoDate(value)
  return null
}

function numeric(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export interface LoadedAccountOption {
  id: string
  name: string
  platform: string
  brandId: string | null
}

export interface LoadedBrandOption {
  id: string
  key: string
  name: string
  accountCount: number
}

export interface IntelligenceDataset {
  period: IntelligencePeriod
  accounts: AccountRecord[]
  allAccounts: LoadedAccountOption[]
  brands: LoadedBrandOption[]
  brandMeta: Map<string, BrandMeta>
  selectedBrand: BrandGroup | null
  selectedPlatform: string | null
  selectedAccount: AccountRecord | null
  content: ContentRecord[]
  contentWindow: {
    loaded: number
    maxContent: number
    bounded: boolean
    oldestPublishedAt: string | null
    newestPublishedAt: string | null
  }
  currentFlow: FlowTotalRow[]
  previousFlow: FlowTotalRow[]
  followers: Map<string, FollowerGrowthSnapshot>
  publishingCurrent: Map<string, number>
  publishingPrevious: Map<string, number>
  daily: DailyMetricRow[]
  followerSeries: FollowerSeriesRow[]
  publishingDaily: PublishingDailyRow[]
  dataOrigin: 'production' | 'fixture'
  queryDurationMs: number
  dailyRowsScanned: number
}

interface AccountRow { id: string; userId: string; platform: string; accountType: string; externalId: string; name: string; handle: string | null; pageId: string | null; accessToken: string; refreshToken: string | null; pageToken: string | null; tokenExpiry: Date | null; scopes: string[]; isActive: boolean; brandId: string | null }

async function loadAccountsAndScope(input: {
  owner: { id: string; email?: string | null }
  filters: IntelligenceFilters
  allowedAccountIds?: string[]
  restrictOptionsToScope?: boolean
  env: Record<string, string | undefined>
}): Promise<{
  accounts: AccountRecord[]
  allAccounts: LoadedAccountOption[]
  brands: LoadedBrandOption[]
  brandMeta: Map<string, BrandMeta>
  selectedBrand: BrandGroup | null
  selectedPlatform: string | null
  selectedAccount: AccountRecord | null
  dataOrigin: 'production' | 'fixture'
}> {
  const { owner, filters, env } = input
  const [brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: {
        id: true, key: true, name: true, ownerId: true, isActive: true,
        brandVoice: true, defaultHashtags: true, sortOrder: true,
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, pageId: true, accessToken: true, refreshToken: true,
        pageToken: true, tokenExpiry: true, scopes: true, isActive: true, brandId: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }) as Promise<AccountRow[]>,
  ])
  const groups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRows,
    accounts: accountRows,
    internalBrands: parseInternalBrands(env),
  })
  const allowedSet = input.allowedAccountIds ? new Set(input.allowedAccountIds) : null
  const brandByAccount = new Map<string, BrandGroup>()
  for (const group of groups) {
    for (const accountId of group.accountIds) brandByAccount.set(accountId, group)
  }
  const brandFilter = filters.brandId?.trim() || null
  const platformFilter = filters.platform?.trim().toUpperCase() || null
  const accountFilter = filters.accountId?.trim() || null
  let selectedBrand: BrandGroup | null = null
  if (brandFilter) {
    selectedBrand = groups.find(group => group.id === brandFilter || group.key === brandFilter) ?? null
    if (!selectedBrand && allowedSet) {
      selectedBrand = {
        id: brandFilter,
        key: brandFilter,
        name: brandFilter,
        source: 'openclaw',
        ownerId: owner.id,
        accountIds: [...allowedSet],
      }
    }
    if (!selectedBrand) throw new IntelligenceQueryError('Brand not found.', 'brand_not_found', 404)
    if (allowedSet) selectedBrand = { ...selectedBrand, accountIds: selectedBrand.accountIds.filter(id => allowedSet.has(id)) }
  }
  if (accountFilter) {
    const owned = accountRows.find(account => account.id === accountFilter)
    if (!owned) throw new IntelligenceQueryError('Account not found.', 'account_not_found', 404)
    if (allowedSet && !allowedSet.has(owned.id)) {
      throw new IntelligenceQueryError('Account is not authorized for the selected brand.', 'account_brand_mismatch', 404)
    }
    if (selectedBrand && !selectedBrand.accountIds.includes(owned.id)) {
      throw new IntelligenceQueryError('Account does not belong to the selected brand.', 'account_brand_mismatch', 404)
    }
    if (platformFilter && owned.platform.toUpperCase() !== platformFilter) {
      throw new IntelligenceQueryError('Account does not match the selected platform.', 'account_platform_mismatch', 404)
    }
  }
  const scopedAccounts = accountRows.filter(account => {
    if (allowedSet && !allowedSet.has(account.id)) return false
    else if (!allowedSet && selectedBrand && !selectedBrand.accountIds.includes(account.id)) return false
    if (platformFilter && account.platform.toUpperCase() !== platformFilter) return false
    if (accountFilter && account.id !== accountFilter) return false
    return true
  })
  const ids = scopedAccounts.map(account => account.id)
  const states = ids.length > 0
    ? await prisma.analyticsSyncState.findMany({
        where: { socialAccountId: { in: ids } },
        select: {
          socialAccountId: true, enabled: true, syncFrequencyMinutes: true,
          lastAttemptAt: true, lastSuccessAt: true, lastErrorCode: true, lastErrorAt: true,
        },
      })
    : []
  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const now = Date.now()
  const accounts: AccountRecord[] = scopedAccounts.map(account => {
    const capability = evaluateAccountCapability(account, env)
    const state = stateByAccount.get(account.id)
    const brand = brandByAccount.get(account.id) ?? null
    const staleAfterHours = staleThresholdHours(capability.providerKey, state?.syncFrequencyMinutes, env)
    const lastSuccessAt = timestampToIso(state?.lastSuccessAt)
    const isStale = Boolean(lastSuccessAt && now - Date.parse(lastSuccessAt) > staleAfterHours * 3_600_000)
    return {
      id: account.id,
      name: account.name,
      platform: account.platform,
      accountType: account.accountType,
      handle: account.handle,
      brandId: brand?.id ?? null,
      brandKey: brand?.key ?? null,
      brandName: brand?.name ?? null,
      isActive: account.isActive,
      capabilityStatus: capability.status,
      capabilityCode: capability.code,
      capabilityReason: capability.reason,
      missingScopes: capability.missingScopes,
      syncEnabled: state?.enabled ?? true,
      lastAttemptAt: timestampToIso(state?.lastAttemptAt),
      lastSuccessAt,
      lastErrorCode: state?.lastErrorCode ?? null,
      lastErrorAt: timestampToIso(state?.lastErrorAt),
      isStale,
      staleAfterHours,
    }
  })

  const brandMeta = new Map<string, BrandMeta>()
  for (const brand of brandRows) {
    brandMeta.set(brand.id, {
      id: brand.id,
      key: brand.key,
      name: brand.name,
      defaultHashtags: brand.defaultHashtags,
      brandVoice: brand.brandVoice,
    })
    brandMeta.set(brand.key, {
      id: brand.id,
      key: brand.key,
      name: brand.name,
      defaultHashtags: brand.defaultHashtags,
      brandVoice: brand.brandVoice,
    })
  }
  for (const group of groups) {
    if (!brandMeta.has(group.id)) {
      brandMeta.set(group.id, { id: group.id, key: group.key, name: group.name })
    }
    if (!brandMeta.has(group.key)) {
      brandMeta.set(group.key, { id: group.id, key: group.key, name: group.name })
    }
  }

  const optionAccounts = accountRows.filter(account => !allowedSet || allowedSet.has(account.id))
  const allAccounts: LoadedAccountOption[] = optionAccounts.map(account => {
    const brand = brandByAccount.get(account.id)
    return {
      id: account.id,
      name: account.name,
      platform: account.platform,
      brandId: brand?.id ?? null,
    }
  })
  const scopedGroupAccountIds = new Set(scopedAccounts.map(account => account.id))
  const optionAccountIds = new Set(optionAccounts.map(account => account.id))
  const brandOptions: LoadedBrandOption[] = groups
    .map(group => ({
      id: group.id,
      key: group.key,
      name: group.name,
      accountCount: group.accountIds.filter(id => (input.restrictOptionsToScope ? scopedGroupAccountIds : optionAccountIds).has(id)).length,
    }))
    .filter(group => !input.restrictOptionsToScope || group.accountCount > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
  if (selectedBrand && !brandOptions.some(option => option.id === selectedBrand!.id)) {
    brandOptions.push({
      id: selectedBrand.id,
      key: selectedBrand.key,
      name: selectedBrand.name,
      accountCount: selectedBrand.accountIds.filter(id => optionAccountIds.has(id)).length,
    })
  }
  const dataOrigin: 'production' | 'fixture' = env.ANALYTICS_FIXTURE_MODE === 'true'
    || groups.some(group => group.key.startsWith('fixture'))
    || accountRows.some(account => account.name.startsWith('[fixture]'))
    ? 'fixture'
    : 'production'

  return {
    accounts,
    allAccounts,
    brands: brandOptions,
    brandMeta,
    selectedBrand,
    selectedPlatform: platformFilter,
    selectedAccount: accounts.find(account => account.id === accountFilter) ?? null,
    dataOrigin,
  }
}

interface RawContentRow {
  id: string
  accountId: string
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: unknown
  source: string
  postTargetId: string | null
  metricKey: string | null
  value: number | string | null
  snapshotDate: unknown
}

async function loadContent(input: {
  accountIds: string[]
  accounts: AccountRecord[]
  period: IntelligencePeriod
  maxContent: number
}): Promise<{ content: ContentRecord[]; scanned: number; bounded: boolean; oldest: string | null; newest: string | null }> {
  if (input.accountIds.length === 0) return { content: [], scanned: 0, bounded: false, oldest: null, newest: null }
  const toDate = dateAtUtcMidnight(input.period.to)
  const toEnd = new Date(toDate.getTime() + DAY_MS)
  const rows = await prisma.$queryRaw<RawContentRow[]>(Prisma.sql`
    WITH selected AS (
      SELECT c.id, c."socialAccountId", c."providerContentId", c."providerUrl", c.caption,
             c."mediaType", c."publishedAt", c.source, c."postTargetId"
      FROM "AnalyticsContent" c
      WHERE c."socialAccountId" IN (${Prisma.join(input.accountIds)})
        AND (c."publishedAt" IS NULL OR c."publishedAt" < ${toEnd})
      ORDER BY c."publishedAt" DESC NULLS LAST, c.id ASC
      LIMIT ${input.maxContent + 1}
    ),
    latest AS (
      SELECT DISTINCT ON (s."contentId", s."metricKey", s."providerMetric")
        s."contentId", s."metricKey", s."providerMetric", s.value, s."snapshotDate"
      FROM "ContentMetricSnapshot" s
      JOIN selected c ON c.id = s."contentId"
      WHERE s."snapshotDate" <= ${toDate}
      ORDER BY s."contentId", s."metricKey", s."providerMetric", s."snapshotDate" DESC, s."capturedAt" DESC, s.id DESC
    ),
    agg AS (
      SELECT "contentId", "metricKey",
        CASE WHEN "metricKey" = 'ENGAGEMENT_RATE' THEN MAX(value) ELSE SUM(value) END::float8 AS value,
        MAX("snapshotDate") AS "snapshotDate"
      FROM latest
      GROUP BY "contentId", "metricKey"
    )
    SELECT c.id, c."socialAccountId" AS "accountId", c."providerContentId", c."providerUrl",
           c.caption, c."mediaType", c."publishedAt", c.source, c."postTargetId",
           a."metricKey", a.value, a."snapshotDate"
    FROM selected c
    LEFT JOIN agg a ON a."contentId" = c.id
    ORDER BY c."publishedAt" DESC NULLS LAST, c.id ASC, a."metricKey" ASC
  `)
  const accountById = new Map(input.accounts.map(account => [account.id, account]))
  const grouped = new Map<string, {
    base: Omit<RawContentRow, 'metricKey' | 'value' | 'snapshotDate'>
    metrics: Partial<Record<CanonicalMetricKey, number>>
    snapshotDate: string | null
  }>()
  let scanned = 0
  for (const row of rows) {
    let entry = grouped.get(row.id)
    if (!entry) {
      entry = {
        base: {
          id: row.id,
          accountId: row.accountId,
          providerContentId: row.providerContentId,
          providerUrl: row.providerUrl,
          caption: row.caption,
          mediaType: row.mediaType,
          publishedAt: row.publishedAt,
          source: row.source,
          postTargetId: row.postTargetId,
        },
        metrics: {},
        snapshotDate: null,
      }
      grouped.set(row.id, entry)
      scanned++
    }
    if (row.metricKey && isCanonicalMetricKey(row.metricKey)) {
      const value = numeric(row.value)
      if (value !== null) entry.metrics[row.metricKey] = value
    }
    const snap = dbDateToIso(row.snapshotDate)
    if (snap && (!entry.snapshotDate || snap > entry.snapshotDate)) entry.snapshotDate = snap
  }
  const bounded = grouped.size > input.maxContent
  const entries = [...grouped.values()].slice(0, input.maxContent)
  const postTargetIds = entries.map(entry => entry.base.postTargetId).filter((id): id is string => Boolean(id))
  const targets = postTargetIds.length > 0
    ? await prisma.postTarget.findMany({
        where: { id: { in: postTargetIds } },
        select: {
          id: true, postId: true, status: true, externalUrl: true,
          post: { select: { status: true } },
        },
      })
    : []
  const targetById = new Map(targets.map(target => [target.id, target]))
  const content: ContentRecord[] = entries.map(entry => {
    const account = accountById.get(entry.base.accountId)
    const target = entry.base.postTargetId ? targetById.get(entry.base.postTargetId) : undefined
    return {
      id: entry.base.id,
      accountId: entry.base.accountId,
      accountName: account?.name ?? entry.base.accountId,
      platform: account?.platform ?? 'UNKNOWN',
      accountType: account?.accountType ?? 'PAGE',
      brandId: account?.brandId ?? null,
      brandKey: account?.brandKey ?? null,
      brandName: account?.brandName ?? null,
      providerContentId: entry.base.providerContentId,
      providerUrl: entry.base.providerUrl,
      caption: entry.base.caption,
      mediaType: entry.base.mediaType,
      publishedAt: timestampToIso(entry.base.publishedAt),
      source: entry.base.source,
      postTargetId: entry.base.postTargetId,
      postId: target?.postId ?? null,
      postStatus: target?.post.status ?? target?.status ?? null,
      postUrl: target?.externalUrl ?? null,
      metrics: entry.metrics,
      metricCount: Object.keys(entry.metrics).length,
      snapshotDate: entry.snapshotDate,
    }
  })
  const publishedDates = content.map(item => item.publishedAt).filter((value): value is string => Boolean(value)).sort()
  return {
    content,
    scanned,
    bounded,
    oldest: publishedDates[0] ?? null,
    newest: publishedDates[publishedDates.length - 1] ?? null,
  }
}

async function queryFlowTotals(accountIds: string[], from: string, to: string): Promise<FlowTotalRow[]> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ accountId: string; metricKey: string; value: number | string; days: number | string }>>(Prisma.sql`
    WITH per_day AS (
      SELECT "socialAccountId", "metricKey", "metricDate", SUM(value)::float8 AS value
      FROM "MetricDailyAggregate"
      WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
        AND "metricDate" >= ${dateAtUtcMidnight(from)}
        AND "metricDate" <= ${dateAtUtcMidnight(to)}
        AND "metricKey" <> 'ENGAGEMENT_RATE'
      GROUP BY "socialAccountId", "metricKey", "metricDate"
    )
    SELECT "socialAccountId" AS "accountId", "metricKey", SUM(value)::float8 AS value, COUNT(*)::int AS days
    FROM per_day
    GROUP BY "socialAccountId", "metricKey"
  `)
  return rows
    .map(row => ({ accountId: row.accountId, metricKey: row.metricKey, value: Number(row.value), days: Number(row.days) }))
    .filter(row => Number.isFinite(row.value) && Number.isFinite(row.days))
}

async function queryDailyMetricRows(accountIds: string[], from: string, to: string): Promise<DailyMetricRow[]> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ accountId: string; metricKey: string; date: string; value: number | string }>>(Prisma.sql`
    SELECT "socialAccountId" AS "accountId", "metricKey",
           to_char("metricDate", 'YYYY-MM-DD') AS date,
           SUM(value)::float8 AS value
    FROM "MetricDailyAggregate"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
      AND "metricDate" >= ${dateAtUtcMidnight(from)}
      AND "metricDate" <= ${dateAtUtcMidnight(to)}
      AND "metricKey" <> 'ENGAGEMENT_RATE'
    GROUP BY 1, 2, 3
    ORDER BY 3 ASC, 1 ASC, 2 ASC
    LIMIT 50000
  `)
  return rows
    .map(row => ({ accountId: row.accountId, metricKey: row.metricKey, date: String(row.date), value: Number(row.value) }))
    .filter(row => isValidIsoDate(row.date) && Number.isFinite(row.value))
}

async function queryLatestFollowers(accountIds: string[], endDate: string, before: boolean): Promise<Map<string, { value: number; snapshotDate: string }>> {
  const out = new Map<string, { value: number; snapshotDate: string }>()
  if (accountIds.length === 0) return out
  const rows = await prisma.$queryRaw<Array<{ accountId: string; value: number | string; snapshotDate: unknown }>>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountId")
      "socialAccountId" AS "accountId", value, "snapshotDate"
    FROM "AccountMetricSnapshot"
    WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
      AND "metricKey" = 'FOLLOWERS'
      AND "snapshotDate" ${before ? Prisma.sql`<` : Prisma.sql`<=`} ${dateAtUtcMidnight(endDate)}
    ORDER BY "socialAccountId", "snapshotDate" DESC, "capturedAt" DESC, id DESC
  `)
  for (const row of rows) {
    const date = dbDateToIso(row.snapshotDate)
    const value = numeric(row.value)
    if (!date || value === null) continue
    out.set(row.accountId, { value, snapshotDate: date })
  }
  return out
}

async function queryFollowerSeries(accountIds: string[], from: string, to: string): Promise<FollowerSeriesRow[]> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ accountId: string; date: string; value: number | string }>>(Prisma.sql`
    WITH ranked AS (
      SELECT "socialAccountId", "snapshotDate", value,
             ROW_NUMBER() OVER (
               PARTITION BY "socialAccountId", "snapshotDate"
               ORDER BY "capturedAt" DESC, id DESC
             ) AS rn
      FROM "AccountMetricSnapshot"
      WHERE "socialAccountId" IN (${Prisma.join(accountIds)})
        AND "metricKey" = 'FOLLOWERS'
        AND "snapshotDate" >= ${dateAtUtcMidnight(from)}
        AND "snapshotDate" <= ${dateAtUtcMidnight(to)}
    )
    SELECT "socialAccountId" AS "accountId", to_char("snapshotDate", 'YYYY-MM-DD') AS date, value::float8 AS value
    FROM ranked
    WHERE rn = 1
    ORDER BY 1 ASC, 2 ASC
    LIMIT 20000
  `)
  return rows
    .map(row => ({ accountId: row.accountId, date: String(row.date), value: Number(row.value) }))
    .filter(row => isValidIsoDate(row.date) && Number.isFinite(row.value))
}

async function queryPublishingCounts(ownerId: string, accountIds: string[], from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (accountIds.length === 0) return out
  const rows = await prisma.postTarget.groupBy({
    by: ['socialAccountId'],
    where: {
      socialAccountId: { in: accountIds },
      status: 'SUCCESS',
      publishedAt: { gte: dateAtUtcMidnight(from), lt: new Date(dateAtUtcMidnight(to).getTime() + DAY_MS) },
      post: { userId: ownerId },
    },
    _count: { _all: true },
  })
  for (const row of rows) out.set(row.socialAccountId, row._count._all)
  return out
}

async function queryPublishingDaily(ownerId: string, accountIds: string[], from: string, to: string): Promise<PublishingDailyRow[]> {
  if (accountIds.length === 0) return []
  const rows = await prisma.$queryRaw<Array<{ accountId: string; date: string; count: number | bigint }>>(Prisma.sql`
    SELECT t."socialAccountId" AS "accountId",
           to_char(t."publishedAt", 'YYYY-MM-DD') AS date,
           COUNT(*)::int AS count
    FROM "PostTarget" t
    JOIN "Post" p ON p.id = t."postId"
    WHERE p."userId" = ${ownerId}
      AND t."socialAccountId" IN (${Prisma.join(accountIds)})
      AND t.status = 'SUCCESS'
      AND t."publishedAt" >= ${dateAtUtcMidnight(from)}
      AND t."publishedAt" < ${new Date(dateAtUtcMidnight(to).getTime() + DAY_MS)}
    GROUP BY 1, 2
    ORDER BY 2 ASC, 1 ASC
  `)
  return rows
    .map(row => ({ accountId: row.accountId, date: String(row.date), count: Number(row.count) }))
    .filter(row => isValidIsoDate(row.date) && Number.isFinite(row.count))
}

export interface LoadIntelligenceDatasetInput {
  owner: { id: string; email?: string | null; name?: string | null }
  filters: IntelligenceFilters
  config: IntelligenceConfig
  allowedAccountIds?: string[]
  restrictOptionsToScope?: boolean
  now?: Date
  env?: Record<string, string | undefined>
}

/**
 * Loads a bounded, owner-scoped intelligence dataset. Never loads unbounded
 * content history, tokens are never returned, and missing metrics remain
 * absent/null rather than zero.
 */
export async function loadIntelligenceDataset(input: LoadIntelligenceDatasetInput): Promise<IntelligenceDataset> {
  const startedAt = performance.now()
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const period = parseDateFilters(input.filters, now)
  const scope = await loadAccountsAndScope({
    owner: input.owner,
    filters: input.filters,
    allowedAccountIds: input.allowedAccountIds,
    restrictOptionsToScope: input.restrictOptionsToScope,
    env,
  })
  const accountIds = scope.accounts.map(account => account.id)
  const yesterday = addDaysIso(todayUtc(now), -1)
  const asOf = period.to < yesterday ? period.to : yesterday
  const anomalyWindowDays = input.config.anomalyBaselineDays + input.config.anomalyRecentDays
  const anomalyCandidate = addDaysIso(asOf, -(anomalyWindowDays - 1))
  const anomalyStart = anomalyCandidate < period.previous.from ? anomalyCandidate : period.previous.from
  const dailyFrom = anomalyStart < period.previous.from ? anomalyStart : period.previous.from
  const [
    contentResult,
    currentFlow,
    previousFlow,
    daily,
    followerCurrent,
    followerPrevious,
    followerBaselinePrevious,
    followerSeries,
    publishingCurrent,
    publishingPrevious,
    publishingDaily,
  ] = await Promise.all([
    loadContent({
      accountIds,
      accounts: scope.accounts,
      period,
      maxContent: input.config.maxContent,
    }),
    queryFlowTotals(accountIds, period.from, period.to),
    queryFlowTotals(accountIds, period.previous.from, period.previous.to),
    queryDailyMetricRows(accountIds, dailyFrom, period.to),
    queryLatestFollowers(accountIds, period.to, false),
    queryLatestFollowers(accountIds, period.previous.to, false),
    queryLatestFollowers(accountIds, period.previous.from, true),
    queryFollowerSeries(accountIds, anomalyStart, period.to),
    queryPublishingCounts(input.owner.id, accountIds, period.from, period.to),
    queryPublishingCounts(input.owner.id, accountIds, period.previous.from, period.previous.to),
    queryPublishingDaily(input.owner.id, accountIds, anomalyStart, period.to),
  ])

  const followers = new Map<string, FollowerGrowthSnapshot>()
  for (const account of scope.accounts) {
    const current = followerCurrent.get(account.id)?.value ?? null
    const baseline = followerPrevious.get(account.id)?.value ?? null
    const priorBaseline = followerBaselinePrevious.get(account.id)?.value ?? null
    followers.set(account.id, { current, baseline, priorBaseline })
  }

  return {
    period,
    accounts: scope.accounts,
    allAccounts: scope.allAccounts,
    brands: scope.brands,
    brandMeta: scope.brandMeta,
    selectedBrand: scope.selectedBrand,
    selectedPlatform: scope.selectedPlatform,
    selectedAccount: scope.selectedAccount,
    content: contentResult.content,
    contentWindow: {
      loaded: contentResult.content.length,
      maxContent: input.config.maxContent,
      bounded: contentResult.bounded,
      oldestPublishedAt: contentResult.oldest,
      newestPublishedAt: contentResult.newest,
    },
    currentFlow,
    previousFlow,
    followers,
    publishingCurrent,
    publishingPrevious,
    daily,
    followerSeries,
    publishingDaily,
    dataOrigin: scope.dataOrigin,
    queryDurationMs: Math.round(performance.now() - startedAt),
    dailyRowsScanned: daily.length,
  }
}

export { DAY_MS }
