import { createHash } from 'node:crypto'
import { prisma } from '../prisma'
import { getSharedRedis } from '../redis'
import { loadBrandGroupsForOwner, type BrandGroup } from './brands'
import { readAnalyticsCacheVersion } from './cache'
import { addDaysIso, dateAtUtcMidnight, daysInclusive, isValidIsoDate, isoDate, todayUtc } from './dates'
import { getGa4AuthStatus, type Ga4AuthStatus } from './ga4/auth'
import { runGa4Report } from './ga4/client'
import { deriveAverageEngagementTime } from './ga4/schema'
import { listWebsitesForOwner, websiteBrandMatch, type WebsitePublicRecord } from './websites'
import {
  SOCIAL_PLATFORM_LABELS,
  classifyTrafficSource,
  resolveTrafficAttributionIdentifier,
  type AttributionIdentifier,
  type AttributionType,
  type SocialPlatformKey,
  type TrafficSourceClassification,
} from './attribution'

type Env = Record<string, string | undefined>

export class TrafficAnalyticsError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'TrafficAnalyticsError'
    this.code = code
    this.status = status
  }
}

export interface TrafficFilters {
  from: string | null
  to: string | null
  brandId: string | null
  websiteId: string | null
  platform: string | null
}

export function parseTrafficFilters(params: URLSearchParams): TrafficFilters {
  return {
    from: params.get('from')?.trim() || null,
    to: params.get('to')?.trim() || null,
    brandId: params.get('brandId')?.trim() || null,
    websiteId: params.get('websiteId')?.trim() || null,
    platform: params.get('platform')?.trim().toUpperCase() || null,
  }
}

export interface TrafficPeriodInfo {
  from: string
  to: string
  days: number
  previous: { from: string; to: string; days: number }
  timezoneNote: string
}

export interface TrafficKpi {
  key: string
  label: string
  value: number | null
  unit: 'count' | 'ratio' | 'currency'
  previous: number | null
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
  coverage: { websitesWithData: number; websitesTotal: number }
  currency: string | null
  reason: string | null
  note: string
  caveat: string | null
}

export interface TrafficRevenueSummary {
  currency: string | null
  value: number | null
  byCurrency: Array<{ currency: string; value: number }>
  reason: string | null
}

export interface TrafficWebsiteRow {
  id: string
  name: string
  domain: string
  canonicalHostname: string
  brandId: string | null
  brandKey: string
  brandName: string
  ga4PropertyId: string | null
  connectionStatus: string
  reportingTimezone: string
  reportingCurrency: string
  lastSuccessfulSyncAt: string | null
  freshnessState: 'ok' | 'stale' | 'never_synced' | 'blocked' | 'error'
  blockers: Array<{ code: string; message: string }>
  metrics: {
    sessions: number | null
    engagedSessions: number | null
    engagementRate: number | null
    pageViews: number | null
    keyEvents: number | null
    socialSessions: number | null
    socialEngagedSessions: number | null
    configuredConversionCount: number | null
    revenue: TrafficRevenueSummary
    activeUsers: null
    latestDailyActiveUsers: number | null
  }
  previous: {
    sessions: number | null
    engagedSessions: number | null
    engagementRate: number | null
    socialSessions: number | null
    revenue: TrafficRevenueSummary
    comparable: boolean
    comparisonReason: string | null
  }
  configuredConversions: Array<{
    eventName: string
    objectiveLabel: string | null
    eventCount: number | null
    convertingSessions: null
    uniqueConvertingUsers: null
    availabilityNote: string
  }>
  hasData: boolean
  dataNote: string | null
}

export interface TrafficPlatformRow {
  platform: SocialPlatformKey
  label: string
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  pageViews: number | null
  keyEvents: number | null
  revenue: TrafficRevenueSummary
  exactUtmSessions: number | null
  inferredSessions: number | null
  paidSessions: number | null
  organicSessions: number | null
  shareOfSocialSessions: number | null
  websiteCount: number
  previousSessions: number | null
  deltaSessions: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
}

export interface TrafficCampaignRow {
  campaign: string | null
  label: string
  platform: SocialPlatformKey | null
  platformLabel: string | null
  isSocial: boolean
  attributionTypes: AttributionType[]
  exactUtmSessions: number | null
  inferredSessions: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  keyEvents: number | null
  revenue: TrafficRevenueSummary
  websiteCount: number
}

export interface TrafficLandingPageRow {
  landingPage: string
  sessions: number | null
  socialSessions: number | null
  engagedSessions: number | null
  keyEvents: number | null
  revenue: TrafficRevenueSummary
  topPlatform: SocialPlatformKey | null
  topPlatformLabel: string | null
  websiteCount: number
}

export interface TrafficContentAttributionRow {
  utmContent: string
  campaign: string | null
  platform: SocialPlatformKey | null
  platformLabel: string | null
  attributionType: AttributionType
  sessions: number
  engagedSessions: number | null
  engagementRate: number | null
  keyEvents: number | null
  accountId: string | null
  accountName: string | null
  contentRef: string | null
  postId: string | null
  postTargetId: string | null
  articleId: string | null
  originalUrl: string | null
  matchType: AttributionIdentifier['matchType']
  note: string
}

export interface TrafficAnalysisFinding {
  id: string
  title: string
  finding: string
  detail: string
  caveat: string
  comparable: boolean
}

export interface TrafficFreshness {
  websitesTotal: number
  websitesWithData: number
  websitesNeverSynced: number
  websitesStale: number
  websitesBlocked: number
  latestSuccessAt: string | null
  staleAfterHours: number
  thresholdedRows: number
  thresholded: boolean
  includesToday: boolean
  incompletePeriod: boolean
  notes: string[]
}

export interface TrafficAnalyticsResponse {
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  period: TrafficPeriodInfo
  filters: {
    brandId: string | null
    websiteId: string | null
    platform: string | null
  }
  scope: {
    mode: 'all_traffic' | 'platform_attribution'
    brandId: string | null
    brandName: string | null
    websiteId: string | null
    websiteName: string | null
    platform: string | null
    platformLabel: string | null
    websiteCount: number
    websitesWithDataCurrent: number
    websitesWithDataPrevious: number
    currencies: string[]
  }
  connection: {
    configured: boolean
    mode: Ga4AuthStatus['mode']
    credentialSource: string | null
    blockers: Array<{ code: string; message: string }>
    ownerAction: string
    quotaNotes: string[]
    websitesTotal: number
    websitesConnected: number
    websitesNeedsAuthorization: number
    websitesNeedsValidation: number
    websitesUnconfigured: number
  }
  options: {
    brands: Array<{ id: string; key: string; name: string; websiteCount: number; source: string }>
    websites: Array<{
      id: string
      name: string
      domain: string
      canonicalHostname: string
      brandKey: string
      brandName: string
      ga4PropertyId: string | null
      connectionStatus: string
      reportingTimezone: string
      reportingCurrency: string
    }>
    platforms: Array<{ key: SocialPlatformKey; label: string }>
    conversionEvents: Array<{ websiteId: string; eventName: string; objectiveLabel: string | null }>
  }
  summary: {
    kpis: TrafficKpi[]
    attributionCoverage: {
      totalSessions: number | null
      socialSessions: number | null
      exactUtmSessions: number | null
      inferredSessions: number | null
      paidSessions: number | null
      organicSessions: number | null
      unattributedSessions: number | null
      attributionPercent: number | null
      note: string
    }
    configuredConversions: Array<{
      websiteId: string
      websiteName: string
      brandName: string
      eventName: string
      objectiveLabel: string | null
      eventCount: number | null
      previousEventCount: number | null
      comparable: boolean
      comparisonReason: string | null
      convertingSessions: null
      uniqueConvertingUsers: null
      availabilityNote: string
    }>
    revenue: TrafficRevenueSummary
    conversionRate: {
      value: number | null
      previous: number | null
      delta: number | null
      comparable: boolean
      comparisonReason: string | null
      reason: string | null
      note: string
    }
  }
  series: {
    dates: string[]
    sessions: Array<number | null>
    engagedSessions: Array<number | null>
    socialSessions: Array<number | null>
    keyEvents: Array<number | null>
    previousSessions: Array<number | null>
  }
  websites: TrafficWebsiteRow[]
  platforms: TrafficPlatformRow[]
  campaigns: TrafficCampaignRow[]
  landingPages: TrafficLandingPageRow[]
  devices: Array<{ deviceCategory: string; sessions: number | null; engagedSessions: number | null; keyEvents: number | null; share: number | null }>
  countries: Array<{ country: string; sessions: number | null; engagedSessions: number | null; keyEvents: number | null; share: number | null }>
  contentAttribution: {
    supported: boolean
    rows: TrafficContentAttributionRow[]
    totalUtmContentSessions: number | null
    trackedSessions: number | null
    unmatchedUtmContentCount: number
    unmatchedSessions: number | null
    coveragePercent: number | null
    note: string
  }
  analysis: TrafficAnalysisFinding[]
  freshness: TrafficFreshness
  caveats: string[]
}

interface RawMetricRow {
  websiteId: string
  reportType: string
  metricDate: Date
  sessionSource: string
  sessionMedium: string
  sessionCampaign: string
  sessionDefaultChannelGroup: string
  landingPage: string
  deviceCategory: string
  country: string
  utmContent: string
  eventName: string
  metricKey: string
  value: number
  currency: string | null
  isThresholded: boolean
}

interface ScopedRow extends RawMetricRow {
  date: string
  websiteCurrency: string
  classification: TrafficSourceClassification | null
}

function resolvePeriod(filters: TrafficFilters, now: Date): TrafficPeriodInfo {
  const to = filters.to?.trim() || todayUtc(now)
  const from = filters.from?.trim() || addDaysIso(to, -29)
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    throw new TrafficAnalyticsError('Date filters must be valid YYYY-MM-DD dates.', 'invalid_date', 400)
  }
  if (from > to) throw new TrafficAnalyticsError('Start date must be on or before end date.', 'invalid_date_range', 400)
  const days = daysInclusive(from, to)
  if (days > 730) throw new TrafficAnalyticsError('Date range cannot exceed 730 days.', 'date_range_too_large', 400)
  const previousTo = addDaysIso(from, -1)
  const previousFrom = addDaysIso(previousTo, -(days - 1))
  return {
    from,
    to,
    days,
    previous: { from: previousFrom, to: previousTo, days },
    timezoneNote: 'GA4 metric dates are calendar dates in each property reporting timezone; portfolio periods are selected in UTC dates.',
  }
}

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

function sumValues(rows: Array<{ value: number }>): number | null {
  if (rows.length === 0) return null
  let total = 0
  let seen = false
  for (const row of rows) {
    if (!Number.isFinite(row.value)) continue
    total += row.value
    seen = true
  }
  return seen ? total : null
}

function sumMetric(rows: RawMetricRow[], metricKey: string): number | null {
  return sumValues(rows.filter(row => row.metricKey === metricKey))
}

function deriveRate(rows: RawMetricRow[]): number | null {
  const sessions = sumMetric(rows, 'SESSIONS')
  const engaged = sumMetric(rows, 'ENGAGED_SESSIONS')
  if (sessions === null || engaged === null || sessions <= 0) return null
  return engaged / sessions
}

function revenueSummary(rows: RawMetricRow[], fallbackCurrencyByWebsite: Map<string, string>): TrafficRevenueSummary {
  const revenueRows = rows.filter(row => row.metricKey === 'TOTAL_REVENUE')
  if (revenueRows.length === 0) {
    return { currency: null, value: null, byCurrency: [], reason: 'no_revenue_rows' }
  }
  const byCurrency = new Map<string, number>()
  for (const row of revenueRows) {
    if (!Number.isFinite(row.value)) continue
    const currency = (row.currency || fallbackCurrencyByWebsite.get(row.websiteId) || 'USD').toUpperCase()
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + row.value)
  }
  if (byCurrency.size === 0) {
    return { currency: null, value: null, byCurrency: [], reason: 'no_revenue_rows' }
  }
  const list = [...byCurrency.entries()].map(([currency, value]) => ({ currency, value }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
  if (list.length > 1) {
    return {
      currency: null,
      value: null,
      byCurrency: list,
      reason: 'mixed_currency',
    }
  }
  return { currency: list[0].currency, value: list[0].value, byCurrency: list, reason: null }
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) if (!b.has(item)) return false
  return true
}

interface ComparisonInput {
  current: number | null
  previous: number | null
  currentWebsites: Set<string>
  previousWebsites: Set<string>
  currentReason?: string | null
  previousReason?: string | null
  currencyMismatch?: boolean
}

interface ComparisonResult {
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
}

function compareValues(input: ComparisonInput): ComparisonResult {
  if (input.current === null) {
    return { delta: null, deltaPct: null, comparable: false, comparisonReason: input.currentReason || 'no_current_data' }
  }
  if (input.currencyMismatch) {
    return { delta: null, deltaPct: null, comparable: false, comparisonReason: 'currency_mismatch' }
  }
  if (input.previous === null) {
    return { delta: null, deltaPct: null, comparable: false, comparisonReason: input.previousReason || 'missing_previous_period' }
  }
  if (input.currentWebsites.size === 0 || input.previousWebsites.size === 0) {
    return { delta: null, deltaPct: null, comparable: false, comparisonReason: 'missing_coverage' }
  }
  if (!sameSet(input.currentWebsites, input.previousWebsites)) {
    return { delta: null, deltaPct: null, comparable: false, comparisonReason: 'coverage_mismatch' }
  }
  const delta = input.current - input.previous
  const deltaPct = input.previous !== 0 ? delta / Math.abs(input.previous) : null
  return { delta, deltaPct, comparable: true, comparisonReason: null }
}

function buildKpi(input: {
  key: string
  label: string
  value: number | null
  unit: TrafficKpi['unit']
  previous: number | null
  currentWebsites: Set<string>
  previousWebsites: Set<string>
  websitesTotal: number
  reason: string | null
  note: string
  caveat: string | null
  currency?: string | null
  currencyMismatch?: boolean
  previousReason?: string | null
}): TrafficKpi {
  const comparison = compareValues({
    current: input.value,
    previous: input.previous,
    currentWebsites: input.currentWebsites,
    previousWebsites: input.previousWebsites,
    currentReason: input.reason,
    previousReason: input.previousReason,
    currencyMismatch: input.currencyMismatch,
  })
  return {
    key: input.key,
    label: input.label,
    value: input.value,
    unit: input.unit,
    previous: input.previous,
    delta: comparison.delta,
    deltaPct: comparison.deltaPct,
    comparable: comparison.comparable,
    comparisonReason: comparison.comparisonReason,
    coverage: { websitesWithData: input.currentWebsites.size, websitesTotal: input.websitesTotal },
    currency: input.currency ?? null,
    reason: input.reason,
    note: input.note,
    caveat: input.caveat,
  }
}

function classifyRow(row: RawMetricRow): TrafficSourceClassification {
  return classifyTrafficSource({
    source: row.sessionSource,
    medium: row.sessionMedium,
    campaign: row.sessionCampaign,
    channelGroup: row.sessionDefaultChannelGroup,
    utmContent: row.utmContent,
  })
}

function withClassification(row: RawMetricRow, websiteCurrencyByWebsite: Map<string, string>): ScopedRow {
  const date = isoDate(row.metricDate)
  return {
    ...row,
    date,
    websiteCurrency: websiteCurrencyByWebsite.get(row.websiteId) ?? 'USD',
    classification: ['traffic_source', 'campaign', 'landing_page', 'content'].includes(row.reportType)
      ? classifyRow(row)
      : null,
  }
}

interface LiveAggregate {
  activeUsers: number | null
  newUsers: number | null
  averageEngagementTime: number | null
  averageSessionDuration: number | null
  sessionKeyEventRate: number | null
  userEngagementDuration: number | null
}

async function fetchLiveTrafficAggregate(input: {
  ownerId: string
  website: WebsitePublicRecord
  from: string
  to: string
  env: Env
  fetchImpl?: typeof fetch
}): Promise<LiveAggregate | null> {
  if (input.env.ANALYTICS_FIXTURE_MODE === 'true' || input.env.GA4_DISABLE_LIVE_AGGREGATE === 'true') return null
  if (!input.website.ga4PropertyId) return null
  const auth = await getGa4AuthStatus(input.ownerId, input.env)
  if (!auth.configured) return null
  try {
    const result = await runGa4Report(
      input.ownerId,
      input.website.ga4PropertyId,
      {
        dateRanges: [{ startDate: input.from, endDate: input.to }],
        metrics: [
          { name: 'activeUsers' },
          { name: 'newUsers' },
          { name: 'userEngagementDuration' },
          { name: 'averageSessionDuration' },
          { name: 'sessionKeyEventRate' },
        ],
        limit: '1',
        keepEmptyRows: false,
      },
      input.env,
      { fetchImpl: input.fetchImpl },
    )
    const headers = (result.raw.metricHeaders ?? []).map(header => header.name ?? '')
    const values = result.raw.rows?.[0]?.metricValues ?? []
    const byName = new Map<string, number>()
    headers.forEach((name, index) => {
      const raw = values[index]?.value
      if (raw === undefined || raw === null || raw === '') return
      const numeric = Number(raw)
      if (Number.isFinite(numeric)) byName.set(name, numeric)
    })
    const activeUsers = byName.get('activeUsers') ?? null
    const newUsers = byName.get('newUsers') ?? null
    const userEngagementDuration = byName.get('userEngagementDuration') ?? null
    const averageSessionDuration = byName.get('averageSessionDuration') ?? null
    const sessionKeyEventRate = byName.get('sessionKeyEventRate') ?? null
    return {
      activeUsers,
      newUsers,
      averageEngagementTime: deriveAverageEngagementTime({ userEngagementDuration, activeUsers }),
      averageSessionDuration,
      sessionKeyEventRate,
      userEngagementDuration,
    }
  } catch {
    return null
  }
}

export interface BuildTrafficInput {
  owner: { id: string; email?: string | null; name?: string | null }
  filters?: TrafficFilters
  now?: Date
  env?: Env
  fetchImpl?: typeof fetch
  /** Test/DI hook for non-additive live range metrics. */
  liveAggregate?: (input: { website: WebsitePublicRecord; from: string; to: string }) => Promise<LiveAggregate | null>
}

export async function buildTrafficAnalytics(input: BuildTrafficInput): Promise<TrafficAnalyticsResponse> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const filters = input.filters ?? { from: null, to: null, brandId: null, websiteId: null, platform: null }
  const period = resolvePeriod(filters, now)
  const platformFilter = filters.platform?.trim().toUpperCase() || null
  if (platformFilter && !(platformFilter in SOCIAL_PLATFORM_LABELS)) {
    throw new TrafficAnalyticsError('Unsupported social platform filter.', 'invalid_platform', 400)
  }
  const [websiteResult, brandGroups, accounts] = await Promise.all([
    listWebsitesForOwner(input.owner, env),
    loadBrandGroupsForOwner(input.owner, env),
    prisma.socialAccount.findMany({
      where: { userId: input.owner.id },
      select: { id: true, name: true, platform: true, brandId: true },
      orderBy: [{ name: 'asc' }],
    }),
  ])
  const groups = brandGroups.brands
  let selectedBrand: BrandGroup | null = null
  if (filters.brandId) {
    selectedBrand = groups.find(group => group.id === filters.brandId || group.key === filters.brandId) ?? null
    if (!selectedBrand) throw new TrafficAnalyticsError('Brand not found.', 'brand_not_found', 404)
  }
  const allWebsites = websiteResult.websites
  let selectedWebsites = allWebsites.filter(site => websiteBrandMatch(site, selectedBrand))
  if (filters.websiteId) {
    const website = allWebsites.find(site => site.id === filters.websiteId)
    if (!website) throw new TrafficAnalyticsError('Website not found.', 'website_not_found', 404)
    if (selectedBrand && !websiteBrandMatch(website, selectedBrand)) {
      throw new TrafficAnalyticsError('Website does not belong to the selected brand.', 'website_brand_mismatch', 404)
    }
    selectedWebsites = selectedWebsites.filter(site => site.id === filters.websiteId)
  }
  const selectedWebsiteIds = new Set(selectedWebsites.map(site => site.id))
  const websiteById = new Map(allWebsites.map(site => [site.id, site]))
  const currencyByWebsite = new Map(allWebsites.map(site => [site.id, site.reportingCurrency]))
  const brandNameByKey = new Map<string, string>()
  for (const group of groups) brandNameByKey.set(group.key, group.name)
  for (const site of allWebsites) brandNameByKey.set(site.brandKey, site.brandName)

  // Accounts allowed for content/account attribution in the selected brand scope.
  const scopedAccountIds = selectedBrand ? new Set(selectedBrand.accountIds) : new Set(accounts.map(account => account.id))
  const scopedAccounts = accounts.filter(account => scopedAccountIds.has(account.id))

  const rawRows: RawMetricRow[] = selectedWebsiteIds.size === 0
    ? []
    : await prisma.ga4DailyMetric.findMany({
        where: {
          websiteId: { in: [...selectedWebsiteIds] },
          metricDate: {
            gte: dateAtUtcMidnight(period.previous.from),
            lte: dateAtUtcMidnight(period.to),
          },
        },
        select: {
          websiteId: true,
          reportType: true,
          metricDate: true,
          sessionSource: true,
          sessionMedium: true,
          sessionCampaign: true,
          sessionDefaultChannelGroup: true,
          landingPage: true,
          deviceCategory: true,
          country: true,
          utmContent: true,
          eventName: true,
          metricKey: true,
          value: true,
          currency: true,
          isThresholded: true,
        },
      })
  const allScopedRows: ScopedRow[] = rawRows.map(row => withClassification(row, currencyByWebsite))
  const currentRows = allScopedRows.filter(row => row.date >= period.from && row.date <= period.to)
  const previousRows = allScopedRows.filter(row => row.date >= period.previous.from && row.date <= period.previous.to)

  const currentDateRows = currentRows.filter(row => row.reportType === 'date_totals')
  const previousDateRows = previousRows.filter(row => row.reportType === 'date_totals')
  const currentTrafficRows = currentRows.filter(row => row.reportType === 'traffic_source')
  const previousTrafficRows = previousRows.filter(row => row.reportType === 'traffic_source')
  const currentWebsiteSet = new Set(currentDateRows.map(row => row.websiteId))
  const previousWebsiteSet = new Set(previousDateRows.map(row => row.websiteId))
  const websitesTotal = selectedWebsites.length
  const hasAnyData = currentDateRows.length > 0 || previousDateRows.length > 0

  // Non-additive range metrics: only fetch when scope is exactly one GA4
  // property and GA4 is authorized. Never sum active users across days/properties.
  const liveWebsites = selectedWebsites.filter(site => site.ga4PropertyId)
  let liveCurrent: LiveAggregate | null = null
  let livePrevious: LiveAggregate | null = null
  let liveReason: string | null = null
  if (websitesTotal === 0) liveReason = 'no_websites_configured'
  else if (liveWebsites.length !== 1 || selectedWebsites.length !== 1) liveReason = 'non_additive_multiple_properties'
  else if (!websiteResult.auth.configured) liveReason = 'ga4_not_authorized'
  else if (platformFilter) liveReason = 'platform_attribution_unavailable'
  else {
    const liveWebsite = selectedWebsites[0]
    const fetchAggregate = input.liveAggregate
      ? ({ from, to }: { from: string; to: string }) => input.liveAggregate!({ website: liveWebsite, from, to })
      : ({ from, to }: { from: string; to: string }) => fetchLiveTrafficAggregate({
          ownerId: input.owner.id,
          website: liveWebsite,
          from,
          to,
          env,
          fetchImpl: input.fetchImpl,
        })
    const [cur, prev] = await Promise.all([
      fetchAggregate({ from: period.from, to: period.to }).catch(() => null),
      fetchAggregate({ from: period.previous.from, to: period.previous.to }).catch(() => null),
    ])
    liveCurrent = cur
    livePrevious = prev
    if (!cur) liveReason = 'live_ga4_aggregate_unavailable'
  }

  // ---- Platform filter scope -------------------------------------------------
  const platformFilteredCurrent = platformFilter
    ? currentTrafficRows.filter(row => row.classification?.platform === platformFilter)
    : []
  const platformFilteredPrevious = platformFilter
    ? previousTrafficRows.filter(row => row.classification?.platform === platformFilter)
    : []
  const platformFilteredCurrentWebsiteSet = new Set(platformFilteredCurrent.map(row => row.websiteId))
  const platformFilteredPreviousWebsiteSet = new Set(platformFilteredPrevious.map(row => row.websiteId))

  // ---- Website comparison rows ----------------------------------------------
  const websiteRows: TrafficWebsiteRow[] = selectedWebsites.map(site => {
    const curAll = currentRows.filter(row => row.websiteId === site.id)
    const prevAll = previousRows.filter(row => row.websiteId === site.id)
    const curDate = curAll.filter(row => row.reportType === 'date_totals')
    const prevDate = prevAll.filter(row => row.reportType === 'date_totals')
    const curTraffic = curAll.filter(row => row.reportType === 'traffic_source')
    const prevTraffic = prevAll.filter(row => row.reportType === 'traffic_source')
    const curSocial = curTraffic.filter(row => row.classification?.isSocial)
    const prevSocial = prevTraffic.filter(row => row.classification?.isSocial)
    const hasData = curDate.length > 0 || curTraffic.length > 0
    const hasPrev = prevDate.length > 0 || prevTraffic.length > 0
    const currentSet = hasData ? new Set([site.id]) : new Set<string>()
    const previousSet = hasPrev ? new Set([site.id]) : new Set<string>()
    const curEngagementRate = deriveRate(curDate.length > 0 ? curDate : curTraffic)
    const prevEngagementRate = deriveRate(prevDate.length > 0 ? prevDate : prevTraffic)
    const curConfiguredEvents = site.conversionEvents.filter(event => event.isEnabled)
    const curConvRows = curAll.filter(row => row.reportType === 'conversion_events' && row.metricKey === 'KEY_EVENTS')
    const configuredConversionCount = curConfiguredEvents.length === 0 || !hasData
      ? null
      : curConfiguredEvents.reduce((sum, event) => {
          const value = sumValues(curConvRows.filter(row => row.eventName === event.eventName))
          return sum + (value ?? 0)
        }, 0)
    const curRevenue = revenueSummary(curDate, currencyByWebsite)
    const prevRevenue = revenueSummary(prevDate, currencyByWebsite)
    const revenueCurrencyMismatch = curRevenue.currency !== null && prevRevenue.currency !== null && curRevenue.currency !== prevRevenue.currency
    const sessionsComparison = compareValues({
      current: hasData ? sumMetric(curDate, 'SESSIONS') : null,
      previous: hasPrev ? sumMetric(prevDate, 'SESSIONS') : null,
      currentWebsites: currentSet,
      previousWebsites: previousSet,
      currentReason: hasData ? null : 'no_data',
    })
    const latestActiveRows = curDate.filter(row => row.metricKey === 'ACTIVE_USERS').sort((a, b) => b.date.localeCompare(a.date))
    const latestDailyActiveUsers = latestActiveRows.length > 0 ? latestActiveRows[0].value : null
    const staleHours = Number(env.GA4_STALE_HOURS) > 0 ? Math.floor(Number(env.GA4_STALE_HOURS)) : 48
    const lastSuccess = site.lastSuccessfulSyncAt
    let freshnessState: TrafficWebsiteRow['freshnessState'] = 'ok'
    if (!site.ga4PropertyId || ['needs_authorization', 'needs_validation', 'needs_hostname_confirmation', 'unconfigured'].includes(site.connectionStatus)) freshnessState = 'blocked'
    else if (site.connectionStatus === 'error') freshnessState = 'error'
    else if (!lastSuccess) freshnessState = 'never_synced'
    else if (now.getTime() - Date.parse(lastSuccess) > staleHours * 3600_000) freshnessState = 'stale'
    const configuredConversions = curConfiguredEvents.map(event => {
      const count = hasData
        ? sumValues(curConvRows.filter(row => row.eventName === event.eventName)) ?? 0
        : null
      return {
        eventName: event.eventName,
        objectiveLabel: event.objectiveLabel,
        eventCount: count,
        convertingSessions: null,
        uniqueConvertingUsers: null,
        availabilityNote: hasData
          ? 'GA4 Data API exposes key-event event counts; converting sessions and unique converting users are not available from this report and are left unavailable.'
          : 'No GA4 data synced for this website/period.',
      }
    })
    return {
      id: site.id,
      name: site.name,
      domain: site.domain,
      canonicalHostname: site.canonicalHostname,
      brandId: site.brandId,
      brandKey: site.brandKey,
      brandName: brandNameByKey.get(site.brandKey) ?? site.brandKey,
      ga4PropertyId: site.ga4PropertyId,
      connectionStatus: site.connectionStatus,
      reportingTimezone: site.reportingTimezone,
      reportingCurrency: site.reportingCurrency,
      lastSuccessfulSyncAt: lastSuccess,
      freshnessState,
      blockers: site.permissionBlockers,
      metrics: {
        sessions: hasData ? sumMetric(curDate, 'SESSIONS') : null,
        engagedSessions: hasData ? sumMetric(curDate, 'ENGAGED_SESSIONS') : null,
        engagementRate: hasData ? curEngagementRate : null,
        pageViews: hasData ? sumMetric(curDate, 'PAGE_VIEWS') : null,
        keyEvents: hasData ? sumMetric(curDate, 'KEY_EVENTS') : null,
        socialSessions: curTraffic.length > 0 ? sumValues(curSocial.filter(row => row.metricKey === 'SESSIONS')) ?? 0 : null,
        socialEngagedSessions: curTraffic.length > 0 ? sumValues(curSocial.filter(row => row.metricKey === 'ENGAGED_SESSIONS')) ?? 0 : null,
        configuredConversionCount,
        revenue: curRevenue,
        activeUsers: null,
        latestDailyActiveUsers,
      },
      previous: {
        sessions: hasPrev ? sumMetric(prevDate, 'SESSIONS') : null,
        engagedSessions: hasPrev ? sumMetric(prevDate, 'ENGAGED_SESSIONS') : null,
        engagementRate: hasPrev ? prevEngagementRate : null,
        socialSessions: prevTraffic.length > 0 ? sumValues(prevSocial.filter(row => row.metricKey === 'SESSIONS')) ?? 0 : null,
        revenue: prevRevenue,
        comparable: sessionsComparison.comparable && !revenueCurrencyMismatch,
        comparisonReason: sessionsComparison.comparable
          ? (revenueCurrencyMismatch ? 'currency_mismatch' : null)
          : sessionsComparison.comparisonReason,
      },
      configuredConversions,
      hasData,
      dataNote: hasData
        ? null
        : site.connectionStatus === 'connected'
          ? 'No GA4 metric rows stored for the selected period.'
          : 'Website is not yet connected and synchronized with GA4.',
    }
  })

  // ---- KPI computations ------------------------------------------------------
  const currentWebsiteSetForKpi = platformFilter ? platformFilteredCurrentWebsiteSet : currentWebsiteSet
  const previousWebsiteSetForKpi = platformFilter ? platformFilteredPreviousWebsiteSet : previousWebsiteSet
  const currentRowsForKpi: RawMetricRow[] = platformFilter ? platformFilteredCurrent : currentDateRows
  const previousRowsForKpi: RawMetricRow[] = platformFilter ? platformFilteredPrevious : previousDateRows
  const hasCurrentKpiData = platformFilter ? platformFilteredCurrent.length > 0 : currentDateRows.length > 0
  const hasPreviousKpiData = platformFilter ? platformFilteredPrevious.length > 0 : previousDateRows.length > 0
  const noDataReason = websitesTotal === 0
    ? 'no_websites_configured'
    : hasAnyData || platformFilter
      ? (hasCurrentKpiData ? null : platformFilter ? 'no_platform_attributed_data' : 'no_ga4_data')
      : 'no_ga4_data'

  const totalSessionsCurrent = hasCurrentKpiData ? sumMetric(currentRowsForKpi, 'SESSIONS') : null
  const totalSessionsPrevious = hasPreviousKpiData ? sumMetric(previousRowsForKpi, 'SESSIONS') : null
  const engagedCurrent = hasCurrentKpiData ? sumMetric(currentRowsForKpi, 'ENGAGED_SESSIONS') : null
  const engagedPrevious = hasPreviousKpiData ? sumMetric(previousRowsForKpi, 'ENGAGED_SESSIONS') : null
  const engagementRateCurrent = hasCurrentKpiData ? deriveRate(currentRowsForKpi) : null
  const engagementRatePrevious = hasPreviousKpiData ? deriveRate(previousRowsForKpi) : null
  const pageViewsCurrent = hasCurrentKpiData ? sumMetric(currentRowsForKpi, 'PAGE_VIEWS') : null
  const pageViewsPrevious = hasPreviousKpiData ? sumMetric(previousRowsForKpi, 'PAGE_VIEWS') : null

  const allSocialCurrentRows = currentTrafficRows.filter(row => row.classification?.isSocial)
  const allSocialPreviousRows = previousTrafficRows.filter(row => row.classification?.isSocial)
  const socialCurrentSessions = platformFilter
    ? (hasCurrentKpiData ? sumMetric(platformFilteredCurrent, 'SESSIONS') : null)
    : (currentTrafficRows.length > 0 ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS')) ?? 0 : null)
  const socialPreviousSessions = platformFilter
    ? (hasPreviousKpiData ? sumMetric(platformFilteredPrevious, 'SESSIONS') : null)
    : (previousTrafficRows.length > 0 ? sumValues(allSocialPreviousRows.filter(row => row.metricKey === 'SESSIONS')) ?? 0 : null)

  const revenueCurrent = platformFilter
    ? revenueSummary(platformFilteredCurrent, currencyByWebsite)
    : revenueSummary(currentDateRows, currencyByWebsite)
  const revenuePrevious = platformFilter
    ? revenueSummary(platformFilteredPrevious, currencyByWebsite)
    : revenueSummary(previousDateRows, currencyByWebsite)
  const revenueCurrencyMismatch = revenueCurrent.currency !== null && revenuePrevious.currency !== null && revenueCurrent.currency !== revenuePrevious.currency

  // Configured conversions across selected websites.
  const configuredEventDefs: Array<{ website: WebsitePublicRecord; eventName: string; objectiveLabel: string | null }> = []
  for (const site of selectedWebsites) {
    for (const event of site.conversionEvents.filter(item => item.isEnabled)) {
      configuredEventDefs.push({ website: site, eventName: event.eventName, objectiveLabel: event.objectiveLabel })
    }
  }
  const configuredEventCounts = configuredEventDefs.map(def => {
    const websiteHasDataCurrent = currentWebsiteSet.has(def.website.id)
    const websiteHasDataPrevious = previousWebsiteSet.has(def.website.id)
    const cur = websiteHasDataCurrent
      ? sumValues(currentRows.filter(row => row.websiteId === def.website.id && row.reportType === 'conversion_events' && row.eventName === def.eventName && row.metricKey === 'KEY_EVENTS')) ?? 0
      : null
    const prev = websiteHasDataPrevious
      ? sumValues(previousRows.filter(row => row.websiteId === def.website.id && row.reportType === 'conversion_events' && row.eventName === def.eventName && row.metricKey === 'KEY_EVENTS')) ?? 0
      : null
    const comparison = compareValues({
      current: cur,
      previous: prev,
      currentWebsites: cur !== null ? new Set([def.website.id]) : new Set(),
      previousWebsites: prev !== null ? new Set([def.website.id]) : new Set(),
      currentReason: cur === null ? (websiteHasDataCurrent ? null : 'no_data') : null,
      previousReason: prev === null ? 'missing_previous_period' : null,
    })
    return {
      ...def,
      eventCount: cur,
      previousEventCount: prev,
      comparable: comparison.comparable,
      comparisonReason: comparison.comparisonReason,
    }
  })
  const configuredConversionsTotalCurrent = platformFilter
    ? null
    : configuredEventDefs.length === 0
      ? null
      : configuredEventDefs.every(def => currentWebsiteSet.has(def.website.id))
        ? configuredEventCounts.reduce((sum, item) => sum + (item.eventCount ?? 0), 0)
        : null
  const configuredConversionsTotalPrevious = platformFilter
    ? null
    : configuredEventDefs.length === 0
      ? null
      : configuredEventDefs.every(def => previousWebsiteSet.has(def.website.id))
        ? configuredEventCounts.reduce((sum, item) => sum + (item.previousEventCount ?? 0), 0)
        : null
  const configuredConversionReason = platformFilter
    ? 'platform_attribution_unavailable'
    : configuredEventDefs.length === 0
      ? 'no_configured_conversion_events'
      : configuredConversionsTotalCurrent === null
        ? 'missing_website_coverage'
        : null

  const conversionRateValue = liveCurrent?.sessionKeyEventRate ?? null
  const conversionRatePrevious = livePrevious?.sessionKeyEventRate ?? null
  const conversionRateReason = platformFilter
    ? 'platform_attribution_unavailable'
    : liveReason
      ? liveReason
      : conversionRateValue === null
        ? 'live_ga4_aggregate_unavailable'
        : null
  const conversionRateComparison = compareValues({
    current: conversionRateValue,
    previous: conversionRatePrevious,
    currentWebsites: liveCurrent ? new Set(selectedWebsites.map(site => site.id)) : new Set(),
    previousWebsites: livePrevious ? new Set(selectedWebsites.map(site => site.id)) : new Set(),
    currentReason: conversionRateReason,
    previousReason: livePrevious ? null : conversionRateReason,
  })

  const activeUsersValue = liveCurrent?.activeUsers ?? null
  const activeUsersPrevious = livePrevious?.activeUsers ?? null
  const activeUsersReason = platformFilter
    ? 'platform_attribution_unavailable'
    : liveReason
      ? liveReason
      : activeUsersValue === null
        ? 'live_ga4_aggregate_unavailable'
        : null

  const kpis: TrafficKpi[] = [
    buildKpi({
      key: 'social_sessions',
      label: platformFilter ? `${SOCIAL_PLATFORM_LABELS[platformFilter as SocialPlatformKey]} attributed sessions` : 'Social sessions',
      value: socialCurrentSessions,
      unit: 'count',
      previous: socialPreviousSessions,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: socialCurrentSessions === null ? (noDataReason || 'attribution_report_missing') : null,
      previousReason: socialPreviousSessions === null ? 'missing_previous_period' : null,
      note: platformFilter
        ? 'Sessions attributed to the selected social platform via exact UTM or inferred social source.'
        : 'Sessions attributed to social platforms via exact UTM or inferred social referral/channel patterns.',
      caveat: 'Attributed website sessions, not provider link clicks. Attribution can be exact (UTM) or inferred (referral/channel) and is never summed as deduplicated users.',
    }),
    buildKpi({
      key: 'engaged_sessions',
      label: platformFilter ? 'Engaged attributed sessions' : 'Engaged sessions',
      value: engagedCurrent,
      unit: 'count',
      previous: engagedPrevious,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: noDataReason,
      note: platformFilter
        ? 'Engaged sessions among sessions attributed to the selected platform.'
        : 'All-traffic GA4 engaged sessions in selected websites.',
      caveat: 'GA4 engaged sessions (10+ seconds, key event, or 2+ page views); not comparable to social provider engagement metrics.',
    }),
    buildKpi({
      key: 'website_engagement_rate',
      label: 'Website engagement rate',
      value: engagementRateCurrent,
      unit: 'ratio',
      previous: engagementRatePrevious,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: engagementRateCurrent === null ? (noDataReason || 'engagement_rate_unavailable') : null,
      note: platformFilter
        ? 'Derived as engaged attributed sessions divided by attributed sessions.'
        : 'Derived as engaged sessions divided by sessions.',
      caveat: 'Derived ratio from GA4 additive components; ratio comparisons are withheld when website coverage differs between periods.',
    }),
    buildKpi({
      key: 'configured_conversions',
      label: 'Configured conversions (key-event count)',
      value: configuredConversionsTotalCurrent,
      unit: 'count',
      previous: configuredConversionsTotalPrevious,
      currentWebsites: currentWebsiteSet,
      previousWebsites: previousWebsiteSet,
      websitesTotal,
      reason: configuredConversionReason,
      previousReason: configuredConversionsTotalPrevious === null ? 'missing_previous_period' : null,
      note: 'Sum of event counts for owner-selected existing GA4 key events. Event counts can exceed sessions/users.',
      caveat: 'Event counts are not converting sessions or unique converting users. No GA4 key events are created or modified by Postify.',
    }),
    buildKpi({
      key: 'conversion_rate',
      label: 'GA4 session key event rate',
      value: conversionRateValue,
      unit: 'ratio',
      previous: conversionRatePrevious,
      currentWebsites: conversionRateComparison.comparable ? currentWebsiteSet : new Set(),
      previousWebsites: conversionRateComparison.comparable ? previousWebsiteSet : new Set(),
      websitesTotal,
      reason: conversionRateReason,
      previousReason: conversionRatePrevious === null ? 'missing_previous_period' : null,
      note: 'Exact GA4 sessionKeyEventRate from a range aggregate query for the single property in scope.',
      caveat: 'GA4 session key event rate covers all property key events, not only selected configured events; unavailable for multi-property/portfolio scopes to avoid invalid aggregation.',
    }),
    buildKpi({
      key: 'revenue',
      label: 'Revenue',
      value: revenueCurrent.value,
      unit: 'currency',
      previous: revenuePrevious.value,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: revenueCurrent.reason || noDataReason,
      previousReason: revenuePrevious.reason || 'missing_previous_period',
      currency: revenueCurrent.currency,
      currencyMismatch: revenueCurrencyMismatch,
      note: revenueCurrent.currency
        ? `GA4 total revenue in ${revenueCurrent.currency}.`
        : revenueCurrent.reason === 'mixed_currency'
          ? 'Multiple currencies are present; totals are shown per currency and never combined.'
          : 'GA4 revenue unavailable for this scope/period.',
      caveat: 'Currencies are never summed without an explicit conversion methodology. Revenue is provider-reported GA4 total revenue.',
    }),
    buildKpi({
      key: 'website_sessions',
      label: platformFilter ? 'Platform-attributed sessions' : 'Website sessions',
      value: totalSessionsCurrent,
      unit: 'count',
      previous: totalSessionsPrevious,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: platformFilter ? (totalSessionsCurrent === null ? 'no_platform_attributed_data' : null) : noDataReason,
      note: platformFilter
        ? 'Sessions attributed to the selected platform.'
        : 'All-traffic GA4 sessions across selected websites.',
      caveat: 'Additive across days and properties for sessions only; not deduplicated users.',
    }),
    buildKpi({
      key: 'active_users',
      label: 'Active users',
      value: activeUsersValue,
      unit: 'count',
      previous: activeUsersPrevious,
      currentWebsites: activeUsersValue !== null ? new Set(selectedWebsites.map(site => site.id)) : new Set(),
      previousWebsites: activeUsersPrevious !== null ? new Set(selectedWebsites.map(site => site.id)) : new Set(),
      websitesTotal,
      reason: activeUsersReason,
      previousReason: activeUsersPrevious === null ? activeUsersReason || 'missing_previous_period' : null,
      note: 'Range distinct active users from a live GA4 aggregate query (single property scope only).',
      caveat: 'Non-additive: never summed across days or GA4 properties. Daily active user values are stored but not summed; period user counts across periods may overlap.',
    }),
    buildKpi({
      key: 'page_views',
      label: 'Page views',
      value: pageViewsCurrent,
      unit: 'count',
      previous: pageViewsPrevious,
      currentWebsites: currentWebsiteSetForKpi,
      previousWebsites: previousWebsiteSetForKpi,
      websitesTotal,
      reason: pageViewsCurrent === null ? noDataReason : null,
      note: platformFilter ? 'Page views among attributed platform sessions.' : 'GA4 screenPageViews across selected websites.',
      caveat: null,
    }),
  ]

  // ---- Attribution coverage --------------------------------------------------
  const totalSessionsForCoverage = hasAnyData ? sumMetric(currentDateRows, 'SESSIONS') : null
  const socialForCoverage = currentTrafficRows.length > 0
    ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS')) ?? 0
    : null
  const exactUtmSessions = currentTrafficRows.length > 0
    ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.attributionType === 'utm_exact')) ?? 0
    : null
  const inferredSessions = currentTrafficRows.length > 0
    ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.attributionType !== 'utm_exact')) ?? 0
    : null
  const paidSessions = currentTrafficRows.length > 0
    ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.isPaid)) ?? 0
    : null
  const organicSessions = currentTrafficRows.length > 0
    ? sumValues(allSocialCurrentRows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.isOrganicSocial)) ?? 0
    : null
  const unattributedSessions = totalSessionsForCoverage !== null && socialForCoverage !== null
    ? Math.max(0, totalSessionsForCoverage - socialForCoverage)
    : null
  const attributionPercent = totalSessionsForCoverage !== null && totalSessionsForCoverage > 0 && socialForCoverage !== null
    ? socialForCoverage / totalSessionsForCoverage
    : null

  // ---- Platform comparison ---------------------------------------------------
  interface PlatformAccumulator {
    rows: ScopedRow[]
    previousRows: ScopedRow[]
    websiteIds: Set<string>
    previousWebsiteIds: Set<string>
  }
  const platformAcc = new Map<SocialPlatformKey, PlatformAccumulator>()
  const ensurePlatform = (platform: SocialPlatformKey) => {
    if (!platformAcc.has(platform)) {
      platformAcc.set(platform, { rows: [], previousRows: [], websiteIds: new Set(), previousWebsiteIds: new Set() })
    }
    return platformAcc.get(platform)!
  }
  for (const row of currentTrafficRows) {
    const platform = row.classification?.platform
    if (!platform || !row.classification?.isSocial) continue
    const acc = ensurePlatform(platform)
    acc.rows.push(row)
    acc.websiteIds.add(row.websiteId)
  }
  for (const row of previousTrafficRows) {
    const platform = row.classification?.platform
    if (!platform || !row.classification?.isSocial) continue
    const acc = ensurePlatform(platform)
    acc.previousRows.push(row)
    acc.previousWebsiteIds.add(row.websiteId)
  }
  const totalSocialSessionsForShare = socialForCoverage ?? 0
  const platformRows: TrafficPlatformRow[] = [...platformAcc.entries()].map(([platform, acc]) => {
    const sessions = sumMetric(acc.rows, 'SESSIONS')
    const engaged = sumMetric(acc.rows, 'ENGAGED_SESSIONS')
    const engagementRate = deriveRate(acc.rows)
    const previousSessions = sumMetric(acc.previousRows, 'SESSIONS')
    const comparison = compareValues({
      current: sessions,
      previous: previousSessions,
      currentWebsites: acc.websiteIds,
      previousWebsites: acc.previousWebsiteIds,
      currentReason: sessions === null ? 'no_data' : null,
    })
    const zeroIfKnown = (value: number | null) => value ?? (sessions !== null ? 0 : null)
    return {
      platform,
      label: SOCIAL_PLATFORM_LABELS[platform],
      sessions,
      engagedSessions: engaged,
      engagementRate,
      pageViews: sumMetric(acc.rows, 'PAGE_VIEWS'),
      keyEvents: sumMetric(acc.rows, 'KEY_EVENTS'),
      revenue: revenueSummary(acc.rows, currencyByWebsite),
      exactUtmSessions: zeroIfKnown(sumValues(acc.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.attributionType === 'utm_exact'))),
      inferredSessions: zeroIfKnown(sumValues(acc.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.attributionType !== 'utm_exact'))),
      paidSessions: zeroIfKnown(sumValues(acc.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.isPaid))),
      organicSessions: zeroIfKnown(sumValues(acc.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.isOrganicSocial))),
      shareOfSocialSessions: sessions !== null && totalSocialSessionsForShare > 0 ? sessions / totalSocialSessionsForShare : null,
      websiteCount: acc.websiteIds.size,
      previousSessions,
      deltaSessions: comparison.delta,
      deltaPct: comparison.deltaPct,
      comparable: comparison.comparable,
      comparisonReason: comparison.comparisonReason,
    }
  }).sort((a, b) => (b.sessions ?? -1) - (a.sessions ?? -1) || a.label.localeCompare(b.label))

  // ---- Campaign performance --------------------------------------------------
  const currentCampaignRows = currentRows.filter(row => row.reportType === 'campaign')
  const campaignMap = new Map<string, {
    campaign: string | null
    platform: SocialPlatformKey | null
    rows: ScopedRow[]
    types: Set<AttributionType>
    isSocial: boolean
    websiteIds: Set<string>
  }>()
  for (const row of currentCampaignRows) {
    const campaign = row.classification?.normalized.campaign ?? null
    const platform = row.classification?.platform ?? null
    const isSocial = row.classification?.isSocial === true
    const key = `${campaign ?? '(not set)'}|${platform ?? 'non_social'}`
    if (!campaignMap.has(key)) {
      campaignMap.set(key, { campaign, platform, rows: [], types: new Set(), isSocial, websiteIds: new Set() })
    }
    const entry = campaignMap.get(key)!
    entry.rows.push(row)
    if (row.classification) entry.types.add(row.classification.attributionType)
    if (isSocial) entry.isSocial = true
    entry.websiteIds.add(row.websiteId)
  }
  const campaignRows: TrafficCampaignRow[] = [...campaignMap.values()].map(entry => ({
    campaign: entry.campaign,
    label: entry.campaign ?? '(not set)',
    platform: entry.platform,
    platformLabel: entry.platform ? SOCIAL_PLATFORM_LABELS[entry.platform] : null,
    isSocial: entry.isSocial,
    attributionTypes: [...entry.types],
    exactUtmSessions: sumValues(entry.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification?.attributionType === 'utm_exact')),
    inferredSessions: sumValues(entry.rows.filter(row => row.metricKey === 'SESSIONS' && row.classification && row.classification.attributionType !== 'utm_exact')),
    sessions: sumMetric(entry.rows, 'SESSIONS'),
    engagedSessions: sumMetric(entry.rows, 'ENGAGED_SESSIONS'),
    engagementRate: deriveRate(entry.rows),
    keyEvents: sumMetric(entry.rows, 'KEY_EVENTS'),
    revenue: revenueSummary(entry.rows, currencyByWebsite),
    websiteCount: entry.websiteIds.size,
  })).sort((a, b) => (b.sessions ?? -1) - (a.sessions ?? -1) || a.label.localeCompare(b.label)).slice(0, 100)

  // ---- Landing pages ---------------------------------------------------------
  const currentLandingRows = currentRows.filter(row => row.reportType === 'landing_page')
  const landingMap = new Map<string, {
    rows: ScopedRow[]
    socialRows: ScopedRow[]
    platforms: Map<SocialPlatformKey, number>
    websiteIds: Set<string>
  }>()
  for (const row of currentLandingRows) {
    const landing = row.landingPage || '(not set)'
    if (!landingMap.has(landing)) {
      landingMap.set(landing, { rows: [], socialRows: [], platforms: new Map(), websiteIds: new Set() })
    }
    const entry = landingMap.get(landing)!
    entry.rows.push(row)
    entry.websiteIds.add(row.websiteId)
    if (row.classification?.isSocial) {
      entry.socialRows.push(row)
      if (row.metricKey === 'SESSIONS' && row.classification.platform) {
        entry.platforms.set(row.classification.platform, (entry.platforms.get(row.classification.platform) ?? 0) + row.value)
      }
    }
  }
  const landingRows: TrafficLandingPageRow[] = [...landingMap.entries()].map(([landingPage, entry]) => {
    const topPlatform = [...entry.platforms.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    return {
      landingPage,
      sessions: sumMetric(entry.rows, 'SESSIONS'),
      socialSessions: entry.socialRows.length > 0 ? sumValues(entry.socialRows.filter(row => row.metricKey === 'SESSIONS')) ?? 0 : 0,
      engagedSessions: sumMetric(entry.rows, 'ENGAGED_SESSIONS'),
      keyEvents: sumMetric(entry.rows, 'KEY_EVENTS'),
      revenue: revenueSummary(entry.rows, currencyByWebsite),
      topPlatform,
      topPlatformLabel: topPlatform ? SOCIAL_PLATFORM_LABELS[topPlatform] : null,
      websiteCount: entry.websiteIds.size,
    }
  }).sort((a, b) => (b.socialSessions ?? -1) - (a.socialSessions ?? -1) || (b.sessions ?? -1) - (a.sessions ?? -1) || a.landingPage.localeCompare(b.landingPage)).slice(0, 100)

  // ---- Device / country ------------------------------------------------------
  const aggregateBreakdown = (reportType: 'device' | 'country', field: 'deviceCategory' | 'country') => {
    const map = new Map<string, { rows: ScopedRow[]; websiteIds: Set<string> }>()
    for (const row of currentRows.filter(item => item.reportType === reportType)) {
      const label = row[field] || '(not set)'
      if (!map.has(label)) map.set(label, { rows: [], websiteIds: new Set() })
      map.get(label)!.rows.push(row)
      map.get(label)!.websiteIds.add(row.websiteId)
    }
    const totalSessions = sumMetric(currentRows.filter(item => item.reportType === reportType), 'SESSIONS')
    return [...map.entries()].map(([label, entry]) => {
      const sessions = sumMetric(entry.rows, 'SESSIONS')
      return {
        [field]: label,
        sessions,
        engagedSessions: sumMetric(entry.rows, 'ENGAGED_SESSIONS'),
        keyEvents: sumMetric(entry.rows, 'KEY_EVENTS'),
        share: sessions !== null && totalSessions !== null && totalSessions > 0 ? sessions / totalSessions : null,
      }
    }).sort((a, b) => (b.sessions ?? -1) - (a.sessions ?? -1) || String(a[field]).localeCompare(String(b[field]))).slice(0, 50)
  }
  const devices = aggregateBreakdown('device', 'deviceCategory') as TrafficAnalyticsResponse['devices']
  const countries = aggregateBreakdown('country', 'country') as TrafficAnalyticsResponse['countries']

  // ---- Content-level attribution --------------------------------------------
  const currentContentRows = currentRows.filter(row => row.reportType === 'content')
  const contentGroups = new Map<string, {
    rows: ScopedRow[]
    campaign: string | null
    classification: TrafficSourceClassification | null
  }>()
  for (const row of currentContentRows) {
    const utmContent = row.utmContent?.trim() || ''
    if (!utmContent) continue
    if (!contentGroups.has(utmContent)) {
      contentGroups.set(utmContent, {
        rows: [],
        campaign: row.classification?.normalized.campaign ?? null,
        classification: row.classification,
      })
    }
    const entry = contentGroups.get(utmContent)!
    entry.rows.push(row)
    if (!entry.campaign && row.classification?.normalized.campaign) entry.campaign = row.classification.normalized.campaign
  }
  const identifierCache = new Map<string, AttributionIdentifier>()
  const resolveIdentifier = async (utmContent: string): Promise<AttributionIdentifier> => {
    if (identifierCache.has(utmContent)) return identifierCache.get(utmContent)!
    const resolved = await resolveTrafficAttributionIdentifier({
      ownerId: input.owner.id,
      utmContent,
      accounts: scopedAccounts,
    })
    // Enforce brand isolation for stored links whose brand/account is outside scope.
    if (resolved.reliable && resolved.matchType === 'stored_utm_link') {
      const accountOutOfScope = resolved.accountId !== null && !scopedAccountIds.has(resolved.accountId)
      const brandOutOfScope = Boolean(selectedBrand && resolved.brandKey && resolved.brandKey !== selectedBrand.key)
      if (accountOutOfScope || brandOutOfScope) {
        const scoped: AttributionIdentifier = {
          ...resolved,
          reliable: false,
          matchType: 'unmatched',
          accountId: null,
          accountName: null,
          contentRef: null,
          postId: null,
          postTargetId: null,
          articleId: null,
          originalUrl: null,
          taggedUrl: null,
          note: 'Tracked UTM link belongs outside the selected brand scope; no cross-brand attribution shown.',
        }
        identifierCache.set(utmContent, scoped)
        return scoped
      }
    }
    identifierCache.set(utmContent, resolved)
    return resolved
  }
  const contentAttributionRows: TrafficContentAttributionRow[] = []
  let totalUtmContentSessions: number | null = null
  let trackedSessions: number | null = null
  let unmatchedUtmContentCount = 0
  let unmatchedSessions: number | null = null
  for (const [utmContent, entry] of contentGroups) {
    const sessions = sumMetric(entry.rows, 'SESSIONS') ?? 0
    totalUtmContentSessions = (totalUtmContentSessions ?? 0) + sessions
    const resolved = await resolveIdentifier(utmContent)
    if (!resolved.reliable) {
      unmatchedUtmContentCount++
      unmatchedSessions = (unmatchedSessions ?? 0) + sessions
      continue
    }
    trackedSessions = (trackedSessions ?? 0) + sessions
    const classification = entry.classification
    contentAttributionRows.push({
      utmContent,
      campaign: entry.campaign,
      platform: classification?.platform ?? null,
      platformLabel: classification?.platformLabel ?? null,
      attributionType: classification?.attributionType ?? 'unattributed',
      sessions,
      engagedSessions: sumMetric(entry.rows, 'ENGAGED_SESSIONS'),
      engagementRate: deriveRate(entry.rows),
      keyEvents: sumMetric(entry.rows, 'KEY_EVENTS'),
      accountId: resolved.accountId,
      accountName: resolved.accountName,
      contentRef: resolved.contentRef,
      postId: resolved.postId,
      postTargetId: resolved.postTargetId,
      articleId: resolved.articleId,
      originalUrl: resolved.originalUrl,
      matchType: resolved.matchType,
      note: resolved.note,
    })
  }
  contentAttributionRows.sort((a, b) => b.sessions - a.sessions || a.utmContent.localeCompare(b.utmContent))
  const contentSupported = selectedWebsites.some(site => {
    const compat = site.ga4Compatibility as { reports?: Record<string, { compatible?: boolean }> } | null
    return site.lastSuccessfulSyncAt !== null && compat?.reports?.content?.compatible !== false
  }) || currentContentRows.length > 0

  // ---- Daily series ----------------------------------------------------------
  const dates: string[] = []
  for (let date = period.from; date <= period.to; date = addDaysIso(date, 1)) dates.push(date)
  const seriesByDate = new Map<string, { sessions: number | null; engaged: number | null; social: number | null; keyEvents: number | null }>()
  for (const date of dates) seriesByDate.set(date, { sessions: null, engaged: null, social: null, keyEvents: null })
  const addSeries = (target: 'sessions' | 'engaged' | 'social' | 'keyEvents', date: string, value: number | null) => {
    if (value === null) return
    const entry = seriesByDate.get(date)
    if (!entry) return
    entry[target] = (entry[target] ?? 0) + value
  }
  for (const row of platformFilter ? platformFilteredCurrent : currentDateRows) {
    if (row.metricKey === 'SESSIONS') addSeries('sessions', row.date, row.value)
    if (row.metricKey === 'ENGAGED_SESSIONS') addSeries('engaged', row.date, row.value)
    if (row.metricKey === 'KEY_EVENTS') addSeries('keyEvents', row.date, row.value)
  }
  if (!platformFilter) {
    for (const row of allSocialCurrentRows) {
      if (row.metricKey === 'SESSIONS') addSeries('social', row.date, row.value)
    }
  }
  const previousSeriesByDate = new Map<string, number | null>()
  for (const row of platformFilter ? platformFilteredPrevious : previousDateRows) {
    if (row.metricKey !== 'SESSIONS') continue
    previousSeriesByDate.set(row.date, (previousSeriesByDate.get(row.date) ?? 0) + row.value)
  }
  const previousDates: string[] = []
  for (let date = period.previous.from; date <= period.previous.to; date = addDaysIso(date, 1)) previousDates.push(date)

  // ---- Deterministic analysis (descriptive, non-causal, no ROI) -------------
  const analysis: TrafficAnalysisFinding[] = []
  const socialPlatformRows = platformRows.filter(row => row.sessions !== null)
  if (socialPlatformRows.length > 0) {
    const topPlatform = [...socialPlatformRows].sort((a, b) => (b.engagedSessions ?? -1) - (a.engagedSessions ?? -1))[0]
    const topSessionsPlatform = [...socialPlatformRows].sort((a, b) => (b.sessions ?? -1) - (a.sessions ?? -1))[0]
    analysis.push({
      id: 'top-platform-engaged-sessions',
      title: 'Platform with the most engaged social sessions',
      finding: `${topPlatform.label} has the most engaged sessions among attributed social platforms (${topPlatform.engagedSessions ?? 'unavailable'} engaged sessions, ${topPlatform.sessions ?? 'unavailable'} sessions).`,
      detail: `${topSessionsPlatform.label} has the highest social session volume (${topSessionsPlatform.sessions ?? 'unavailable'} sessions; exact UTM ${topSessionsPlatform.exactUtmSessions ?? 'unavailable'}, inferred ${topSessionsPlatform.inferredSessions ?? 'unavailable'}).`,
      caveat: 'Descriptive source attribution only. Exact UTM and inferred referral/channel attribution are shown separately; this is not causal marketing impact.',
      comparable: socialPlatformRows.length > 0 && socialPlatformRows.every(row => row.sessions !== null),
    })
  } else {
    analysis.push({
      id: 'top-platform-engaged-sessions',
      title: 'Platform with the most engaged social sessions',
      finding: 'No attributed social platform traffic is available for this scope and period.',
      detail: 'Configured websites need synchronized GA4 traffic-source rows classified as social before platform comparisons can be calculated.',
      caveat: 'No comparison is calculated when attribution rows are unavailable.',
      comparable: false,
    })
  }

  // Brand social traffic comparison (only brands with website data in scope).
  const brandSocial = new Map<string, { label: string; sessions: number; websites: Set<string> }>()
  for (const row of allSocialCurrentRows) {
    if (row.metricKey !== 'SESSIONS') continue
    const site = websiteById.get(row.websiteId)
    if (!site) continue
    const key = site.brandKey
    if (!brandSocial.has(key)) {
      brandSocial.set(key, { label: brandNameByKey.get(key) ?? site.brandName ?? key, sessions: 0, websites: new Set() })
    }
    const entry = brandSocial.get(key)!
    entry.sessions += row.value
    entry.websites.add(row.websiteId)
  }
  if (brandSocial.size > 0) {
    const ranked = [...brandSocial.entries()].sort((a, b) => b[1].sessions - a[1].sessions)
    const total = ranked.reduce((sum, [, item]) => sum + item.sessions, 0)
    const [key, top] = ranked[0]
    analysis.push({
      id: 'top-brand-social-traffic',
      title: 'Brand generating the most social website traffic',
      finding: `${top.label} (${key}) has the most attributed social sessions (${top.sessions.toLocaleString('en-US')}${total > 0 ? `, ${((top.sessions / total) * 100).toFixed(1)}% of attributed social sessions` : ''}) across ${brandSocial.size} brand${brandSocial.size === 1 ? '' : 's'} with social website traffic.`,
      detail: 'Attributed social sessions combine exact UTM and inferred referral/channel classifications across the selected websites in scope.',
      caveat: 'Brands without connected GA4 websites or without attributed social sessions are not represented; coverage differences limit comparisons.',
      comparable: brandSocial.size > 1,
    })
  } else {
    analysis.push({
      id: 'top-brand-social-traffic',
      title: 'Brand generating the most social website traffic',
      finding: 'No brand-attributed social website sessions are available for this scope and period.',
      detail: 'Add/map a GA4 website for a verified brand and synchronize traffic-source data first.',
      caveat: 'No comparison is calculated when data is unavailable.',
      comparable: false,
    })
  }

  const campaignWithConversions = [...campaignRows]
    .filter(row => (row.keyEvents ?? 0) > 0)
    .sort((a, b) => (b.keyEvents ?? 0) - (a.keyEvents ?? 0))[0]
  if (campaignWithConversions) {
    analysis.push({
      id: 'campaign-key-events',
      title: 'Campaign with GA4 key events',
      finding: `${campaignWithConversions.label}${campaignWithConversions.platformLabel ? ` (${campaignWithConversions.platformLabel})` : ''} has the most GA4 key events among campaigns (${campaignWithConversions.keyEvents} key events, ${campaignWithConversions.sessions ?? 'unavailable'} sessions).`,
      detail: `Attribution types present: ${campaignWithConversions.attributionTypes.join(', ') || 'none'}. Key events cover all GA4 key events in the property; configured conversion event counts are reported separately.`,
      caveat: 'Key-event counts are not configured conversion totals or unique converting users; descriptive comparison only, not causal impact or ROI.',
      comparable: campaignRows.length > 0 && campaignRows.every(row => row.sessions !== null),
    })
  } else {
    analysis.push({
      id: 'campaign-key-events',
      title: 'Campaign with GA4 key events',
      finding: campaignRows.length === 0
        ? 'No GA4 campaign rows are available for this scope and period.'
        : 'No campaign rows in scope report GA4 key events in this period.',
      detail: 'Campaign rows use GA4 session campaign/source/medium/default channel group dimensions.',
      caveat: 'No comparison is calculated when campaign/key-event data is unavailable.',
      comparable: false,
    })
  }

  const topLanding = [...landingRows].filter(row => (row.socialSessions ?? 0) > 0)
    .sort((a, b) => (b.socialSessions ?? 0) - (a.socialSessions ?? 0))[0]
  if (topLanding) {
    analysis.push({
      id: 'top-landing-social',
      title: 'Landing page receiving the most social traffic',
      finding: `${topLanding.landingPage} receives the most attributed social sessions (${topLanding.socialSessions} social sessions, ${topLanding.sessions ?? 'unavailable'} total sessions${topLanding.topPlatformLabel ? `, top platform ${topLanding.topPlatformLabel}` : ''}).`,
      detail: 'Landing-page social sessions are summed from traffic rows classified as social by exact UTM or inferred social source.',
      caveat: 'Landing-page paths can vary by hostname/query handling in GA4; descriptive attribution only, not causal impact.',
      comparable: landingRows.length > 0,
    })
  } else {
    analysis.push({
      id: 'top-landing-social',
      title: 'Landing page receiving the most social traffic',
      finding: 'No landing page with attributed social traffic is available for this scope and period.',
      detail: 'Landing-page rows require synchronized GA4 landing_page report data.',
      caveat: 'No comparison is calculated when data is unavailable.',
      comparable: false,
    })
  }

  if (contentAttributionRows.length > 0) {
    const topTracked = [...contentAttributionRows].sort((a, b) => b.sessions - a.sessions)[0]
    const topOutcome = [...contentAttributionRows].filter(row => (row.keyEvents ?? 0) > 0)
      .sort((a, b) => (b.keyEvents ?? 0) - (a.keyEvents ?? 0))[0]
    analysis.push({
      id: 'tracked-content-performance',
      title: 'Tracked UTM content generating visits and outcomes',
      finding: `${topTracked.utmContent}${topTracked.accountName ? ` (${topTracked.accountName})` : ''} generated the most tracked sessions (${topTracked.sessions} sessions${topTracked.keyEvents !== null ? `, ${topTracked.keyEvents} GA4 key events` : ''}).`,
      detail: topOutcome
        ? `${topOutcome.utmContent} has the most GA4 key events among tracked links (${topOutcome.keyEvents} key events${topOutcome.contentRef ? `, content ${topOutcome.contentRef}` : ''}).`
        : 'No tracked UTM content has GA4 key events in this period.',
      caveat: 'Only traffic whose utm_content matches an explicitly saved Postify UTM link or unique deterministic account token is attributed to content/account; all other UTM content is left unmatched.',
      comparable: true,
    })
  } else {
    analysis.push({
      id: 'tracked-content-performance',
      title: 'Tracked UTM content generating visits and outcomes',
      finding: contentSupported
        ? 'No GA4 traffic in this period matches a saved Postify UTM link; tracked-post visits/outcomes cannot be calculated yet.'
        : 'Content-level attribution report data is not available for the selected websites yet.',
      detail: 'Use the UTM preview/configuration controls to generate deterministic tags for future publications and save tracked links; historical posts are not rewritten.',
      caveat: 'Missing attribution is not fabricated; no content/account assignment is inferred from source alone.',
      comparable: false,
    })
  }

  // ---- Freshness & connection ------------------------------------------------
  const staleAfterHours = Number(env.GA4_STALE_HOURS) > 0 ? Math.floor(Number(env.GA4_STALE_HOURS)) : 48
  const latestSuccess = selectedWebsites
    .map(site => site.lastSuccessfulSyncAt)
    .filter((value): value is string => Boolean(value))
    .sort()
    .pop() ?? null
  const freshnessNotes = [
    'GA4 reporting dates follow each property reporting timezone; portfolio period filters use UTC dates.',
    'Current-day GA4 data is typically incomplete; daily sync defaults to ending yesterday in the property timezone.',
    'Missing metric rows are reported as unavailable/null, never zero. Privacy thresholding can omit small rows.',
  ]
  if (selectedWebsites.some(site => site.lastSuccessfulSyncAt && now.getTime() - Date.parse(site.lastSuccessfulSyncAt) > staleAfterHours * 3600_000)) {
    freshnessNotes.push(`At least one website has not synchronized successfully in ${staleAfterHours} hours.`)
  }
  const includesToday = selectedWebsites.some(site => {
    try {
      const localToday = new Intl.DateTimeFormat('en-US', {
        timeZone: site.reportingTimezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(now)
      const y = localToday.find(part => part.type === 'year')?.value
      const m = localToday.find(part => part.type === 'month')?.value
      const d = localToday.find(part => part.type === 'day')?.value
      return Boolean(y && m && d) && period.to >= `${y}-${m}-${d}`
    } catch {
      return period.to >= todayUtc(now)
    }
  })
  const thresholdedRows = currentRows.filter(row => row.isThresholded).length
  const freshness: TrafficFreshness = {
    websitesTotal,
    websitesWithData: currentWebsiteSet.size,
    websitesNeverSynced: websiteRows.filter(site => site.freshnessState === 'never_synced').length,
    websitesStale: websiteRows.filter(site => site.freshnessState === 'stale').length,
    websitesBlocked: websiteRows.filter(site => site.freshnessState === 'blocked' || site.freshnessState === 'error').length,
    latestSuccessAt: latestSuccess,
    staleAfterHours,
    thresholdedRows,
    thresholded: thresholdedRows > 0,
    includesToday,
    incompletePeriod: includesToday,
    notes: freshnessNotes,
  }

  const currencies = [...new Set(selectedWebsites.map(site => site.reportingCurrency))].sort()
  const websiteOptions = allWebsites
    .filter(site => websiteBrandMatch(site, selectedBrand))
    .map(site => ({
      id: site.id,
      name: site.name,
      domain: site.domain,
      canonicalHostname: site.canonicalHostname,
      brandKey: site.brandKey,
      brandName: brandNameByKey.get(site.brandKey) ?? site.brandName,
      ga4PropertyId: site.ga4PropertyId,
      connectionStatus: site.connectionStatus,
      reportingTimezone: site.reportingTimezone,
      reportingCurrency: site.reportingCurrency,
    }))
  const brandOptions = groups
    .filter(group => group.source !== 'default')
    .map(group => ({
      id: group.id,
      key: group.key,
      name: group.name,
      source: group.source,
      websiteCount: allWebsites.filter(site => websiteBrandMatch(site, group)).length,
    }))
  const connectionSummary = {
    configured: websiteResult.auth.configured,
    mode: websiteResult.auth.mode,
    credentialSource: websiteResult.auth.credentialSource,
    blockers: websiteResult.auth.blockers,
    ownerAction: websiteResult.auth.ownerAction,
    quotaNotes: websiteResult.auth.quotaNotes,
    websitesTotal: allWebsites.length,
    websitesConnected: allWebsites.filter(site => site.connectionStatus === 'connected').length,
    websitesNeedsAuthorization: allWebsites.filter(site => site.connectionStatus === 'needs_authorization').length,
    websitesNeedsValidation: allWebsites.filter(site => ['needs_validation', 'needs_hostname_confirmation'].includes(site.connectionStatus)).length,
    websitesUnconfigured: allWebsites.filter(site => site.connectionStatus === 'unconfigured').length,
  }
  const configuredConversions = configuredEventCounts.map(item => ({
    websiteId: item.website.id,
    websiteName: item.website.name,
    brandName: brandNameByKey.get(item.website.brandKey) ?? item.website.brandKey,
    eventName: item.eventName,
    objectiveLabel: item.objectiveLabel,
    eventCount: item.eventCount,
    previousEventCount: item.previousEventCount,
    comparable: item.comparable,
    comparisonReason: item.comparisonReason,
    convertingSessions: null,
    uniqueConvertingUsers: null,
    availabilityNote: 'GA4 Data API exposes key-event event counts; converting sessions and unique converting users are not available from this report and are left unavailable.',
  }))
  const fixture = env.ANALYTICS_FIXTURE_MODE === 'true' ||
    allWebsites.some(site => site.name.startsWith('[fixture]') || site.domain.endsWith('.fixture.invalid')) ||
    selectedWebsites.some(site => site.brandKey.startsWith('fixture'))

  return {
    generatedAt: now.toISOString(),
    dataOrigin: fixture ? 'fixture' : 'production',
    period,
    filters: {
      brandId: selectedBrand?.id ?? null,
      websiteId: filters.websiteId ?? null,
      platform: platformFilter,
    },
    scope: {
      mode: platformFilter ? 'platform_attribution' : 'all_traffic',
      brandId: selectedBrand?.id ?? null,
      brandName: selectedBrand?.name ?? null,
      websiteId: filters.websiteId ?? null,
      websiteName: filters.websiteId ? (websiteById.get(filters.websiteId)?.name ?? null) : null,
      platform: platformFilter,
      platformLabel: platformFilter ? SOCIAL_PLATFORM_LABELS[platformFilter as SocialPlatformKey] : null,
      websiteCount: websitesTotal,
      websitesWithDataCurrent: currentWebsiteSet.size,
      websitesWithDataPrevious: previousWebsiteSet.size,
      currencies,
    },
    connection: connectionSummary,
    options: {
      brands: brandOptions,
      websites: websiteOptions,
      platforms: (Object.keys(SOCIAL_PLATFORM_LABELS) as SocialPlatformKey[]).map(key => ({
        key,
        label: SOCIAL_PLATFORM_LABELS[key],
      })),
      conversionEvents: selectedWebsites.flatMap(site =>
        site.conversionEvents.filter(event => event.isEnabled).map(event => ({
          websiteId: site.id,
          eventName: event.eventName,
          objectiveLabel: event.objectiveLabel,
        })),
      ),
    },
    summary: {
      kpis,
      attributionCoverage: {
        totalSessions: totalSessionsForCoverage,
        socialSessions: socialForCoverage,
        exactUtmSessions,
        inferredSessions,
        paidSessions,
        organicSessions,
        unattributedSessions,
        attributionPercent,
        note: 'Attribution coverage compares attributed social sessions (exact UTM + inferred social referral/channel) with total GA4 sessions for selected websites. Provider link clicks are not equivalent to GA4 sessions.',
      },
      configuredConversions,
      revenue: revenueCurrent,
      conversionRate: {
        value: conversionRateValue,
        previous: conversionRatePrevious,
        delta: conversionRateComparison.delta,
        comparable: conversionRateComparison.comparable,
        comparisonReason: conversionRateComparison.comparisonReason,
        reason: conversionRateReason,
        note: 'Exact GA4 sessionKeyEventRate from a live range aggregate query; only available for a single authorized property in scope.',
      },
    },
    series: {
      dates,
      sessions: dates.map(date => seriesByDate.get(date)?.sessions ?? null),
      engagedSessions: dates.map(date => seriesByDate.get(date)?.engaged ?? null),
      socialSessions: dates.map(date => seriesByDate.get(date)?.social ?? null),
      keyEvents: dates.map(date => seriesByDate.get(date)?.keyEvents ?? null),
      previousSessions: dates.map((_date, index) => {
        const prevDate = previousDates[index]
        return prevDate ? (previousSeriesByDate.get(prevDate) ?? null) : null
      }),
    },
    websites: websiteRows,
    platforms: platformRows,
    campaigns: campaignRows,
    landingPages: landingRows,
    devices,
    countries,
    contentAttribution: {
      supported: contentSupported,
      rows: contentAttributionRows,
      totalUtmContentSessions,
      trackedSessions,
      unmatchedUtmContentCount,
      unmatchedSessions,
      coveragePercent: totalUtmContentSessions !== null && totalUtmContentSessions > 0 && trackedSessions !== null
        ? trackedSessions / totalUtmContentSessions
        : null,
      note: 'Content-level attribution only uses saved Postify UTM links or unique deterministic account tokens; utm_content traffic without reliable identifiers is counted as unmatched and never assigned.',
    },
    analysis,
    freshness,
    caveats: [
      'Website analytics are unavailable until a GA4 property is authorized (read-only), validated, mapped to a website and synchronized. Missing data is null, not zero.',
      'Social traffic attribution is deterministic: exact UTM-based attribution is separated from inferred referral/channel attribution. It is descriptive, not causal marketing impact.',
      'Provider link clicks are not assumed to equal GA4 sessions. Active users are non-additive across days/properties and are not summed.',
      'No ROI is calculated without reliable cost and revenue data. No AI-generated recommendations are included.',
      'Revenue is never combined across currencies; configured conversion event counts are event counts, not converting sessions or unique users.',
    ],
  }
}

const TRAFFIC_CACHE_PREFIX = 'postify:analytics:traffic:v1'
const localTrafficCache = new Map<string, { expiresAt: number; data: TrafficAnalyticsResponse }>()

export async function getTrafficAnalyticsCached(
  owner: { id: string; email?: string | null; name?: string | null },
  filters: TrafficFilters,
  options: BuildTrafficInput = { owner },
): Promise<{
  data: TrafficAnalyticsResponse
  cacheStatus: 'HIT' | 'MISS' | 'BYPASS'
  cacheSource: 'memory' | 'redis' | null
}> {
  const env = options.env ?? process.env
  if (env.ANALYTICS_CACHE_DISABLED === 'true') {
    return { data: await buildTrafficAnalytics({ ...options, owner, filters }), cacheStatus: 'BYPASS', cacheSource: null }
  }
  const version = await readAnalyticsCacheVersion(owner.id)
  const today = options.now ? todayUtc(options.now) : todayUtc()
  const keyHash = sha({ ownerId: owner.id, version, filters, today })
  const localKey = `${owner.id}:${version}:${keyHash}`
  const nowMs = Date.now()
  const local = localTrafficCache.get(localKey)
  if (local && local.expiresAt > nowMs) {
    return { data: local.data, cacheStatus: 'HIT', cacheSource: 'memory' }
  }
  if (local) localTrafficCache.delete(localKey)
  const redis = await getSharedRedis()
  const redisKey = `${TRAFFIC_CACHE_PREFIX}:${owner.id}:${version}:${keyHash}`
  if (redis) {
    try {
      const cached = await redis.get(redisKey)
      if (cached) {
        const data = JSON.parse(cached) as TrafficAnalyticsResponse
        localTrafficCache.set(localKey, { expiresAt: nowMs + 10_000, data })
        return { data, cacheStatus: 'HIT', cacheSource: 'redis' }
      }
    } catch {
      // fall through
    }
  }
  const data = await buildTrafficAnalytics({ ...options, owner, filters })
  localTrafficCache.set(localKey, { expiresAt: nowMs + 30_000, data })
  if (localTrafficCache.size > 100) {
    for (const [key, entry] of localTrafficCache) {
      if (entry.expiresAt <= nowMs) localTrafficCache.delete(key)
    }
    while (localTrafficCache.size > 100) {
      const first = localTrafficCache.keys().next().value
      if (first === undefined) break
      localTrafficCache.delete(first)
    }
  }
  if (redis) {
    try {
      const ttl = Math.max(15, Math.min(3600, Number(env.TRAFFIC_CACHE_TTL_SECONDS) || 60))
      await redis.set(redisKey, JSON.stringify(data), 'EX', ttl)
    } catch {
      // best effort
    }
  }
  return { data, cacheStatus: 'MISS', cacheSource: null }
}

export function trafficPlatformLabel(platform: string | null): string | null {
  if (!platform) return null
  return SOCIAL_PLATFORM_LABELS[platform.toUpperCase() as SocialPlatformKey] ?? platform
}
