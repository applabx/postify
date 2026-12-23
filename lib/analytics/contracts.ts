import type { CanonicalMetricKey, MetricUnit, MetricPeriodPolicy } from './metrics'
import type { ProviderSummary } from './providers'

export interface AnalyticsPeriodInfo {
  from: string
  to: string
  days: number
  previous: { from: string; to: string; days: number }
  timezone: 'UTC'
}

export interface AnalyticsMetricCoverage {
  accountsWithData: number
  accountsTotal: number
  percent: number | null
}

export interface AnalyticsMetricSummary {
  metricKey: CanonicalMetricKey
  label: string
  unit: MetricUnit
  periodPolicy: MetricPeriodPolicy
  description: string
  caveat: string
  derivedFrom?: CanonicalMetricKey[]
  higherIsBetter: boolean
  value: number | null
  previous: number | null
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
  coverage: AnalyticsMetricCoverage
  previousCoverage: AnalyticsMetricCoverage
}

export interface AnalyticsSeriesPoint {
  date: string
  value: number
}

export interface AnalyticsMetricSeries {
  metricKey: CanonicalMetricKey
  label: string
  unit: MetricUnit
  aggregation: 'sum_across_accounts' | 'daily_sum_not_unique' | 'snapshot_sum_not_deduplicated'
  caveat: string | null
  points: AnalyticsSeriesPoint[]
}

export interface AnalyticsComparisonMetric {
  label: string
  unit: MetricUnit
  value: number | null
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
  coverage: AnalyticsMetricCoverage
}

export interface AnalyticsComparisonRow {
  id: string
  label: string
  subtitle: string | null
  platform?: string
  brandId?: string
  accountId?: string
  accountCount: number
  metrics: Record<string, AnalyticsComparisonMetric>
  freshness: {
    accountsWithData: number
    accountsTotal: number
    lastSuccessAt: string | null
    blockedAccounts: number
  }
}

export interface AnalyticsTopContentRow {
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
  metrics: Partial<Record<CanonicalMetricKey, number>>
  lastSnapshotDate: string | null
}

export interface AnalyticsFreshnessAccount {
  accountId: string
  accountName: string
  platform: string
  accountType: string
  brandId: string | null
  brandName: string | null
  capabilityStatus: string
  capabilityCode: string
  capabilityReason: string
  missingScopes: string[]
  collectorStatus: string | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  lastErrorAt: string | null
  latestRunStatus: string | null
  latestRunAt: string | null
  latestRunErrorMessage: string | null
  syncEnabled: boolean
  staleAfterHours: number
  state: 'ok' | 'stale' | 'never_synced' | 'blocked' | 'error' | 'disabled'
}

export interface AnalyticsFreshnessSummary {
  accountsTotal: number
  accountsAvailable: number
  accountsBlocked: number
  accountsNeverSynced: number
  accountsStale: number
  accountsError: number
  accountsWithData: number
  lastSuccessAt: string | null
  blockedReasons: Array<{ code: string; count: number }>
}

export interface AnalyticsFreshness {
  summary: AnalyticsFreshnessSummary
  accounts: AnalyticsFreshnessAccount[]
  truncated: boolean
}

export interface AnalyticsBrandOption {
  id: string
  key: string
  name: string
  source: string
  accountCount: number
}

export interface AnalyticsAccountOption {
  id: string
  name: string
  platform: string
  accountType: string
  handle: string | null
  brandId: string | null
  isActive: boolean
  capabilityStatus: string
  capabilityReason: string
}

export interface AnalyticsFilterOptions {
  brands: AnalyticsBrandOption[]
  platforms: string[]
  accounts: AnalyticsAccountOption[]
}

export interface AnalyticsScopeInfo {
  brandId: string | null
  brandName: string | null
  platform: string | null
  accountId: string | null
  accountName: string | null
  accountCount: number
}

export interface AnalyticsPublishingSummary {
  summary: {
    totalPosts: number
    publishedInPeriod: number
    scheduledNow: number
    successTargets: number
    failedTargets: number
    totalDestinations: number
    successRate: number
  }
  platformStats: Record<string, Array<{ platform: string; name: string; count: number }>>
  recentPosts: Array<{
    id: string
    text: string
    status: string
    publishedAt?: string | null
    destinations: number
    successCount: number
  }>
  chartData: Array<{ day: string; count: number }>
}

export interface AnalyticsPaginationInfo {
  page: number
  pageSize: number
  total: number | null
  hasMore: boolean
}

export interface AnalyticsPagination {
  brands: AnalyticsPaginationInfo
  freshness: AnalyticsPaginationInfo
  topContent: AnalyticsPaginationInfo
  accounts: AnalyticsPaginationInfo
}

export interface AnalyticsAccountChangeDetail {
  accountId: string
  accountName: string
  platform: string
  brandId: string | null
  brandName: string | null
  current: number | null
  previous: number | null
  delta: number | null
  deltaPct: number | null
  currentDays: number | null
  previousDays: number | null
}

export interface AnalyticsChangeDiagnostic {
  metricKey: CanonicalMetricKey
  label: string
  current: number | null
  previous: number | null
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
  accountsWithDataCurrent: number
  accountsWithDataPrevious: number
  accountsTotal: number
  topDecliners: AnalyticsAccountChangeDetail[]
  topGrowers: AnalyticsAccountChangeDetail[]
  notes: string[]
}

export interface AnalyticsDashboardResponse {
  dataOrigin: 'production' | 'fixture'
  generatedAt: string
  period: AnalyticsPeriodInfo
  filters: {
    brandId: string | null
    platform: string | null
    accountId: string | null
  }
  pagination: AnalyticsPagination
  options: AnalyticsFilterOptions
  scope: AnalyticsScopeInfo
  kpis: AnalyticsMetricSummary[]
  series: Record<string, AnalyticsMetricSeries>
  brands: AnalyticsComparisonRow[]
  platforms: AnalyticsComparisonRow[]
  accounts: AnalyticsComparisonRow[]
  changeDiagnostics: AnalyticsChangeDiagnostic[]
  topContent: AnalyticsTopContentRow[]
  freshness: AnalyticsFreshness
  accountCoverage: AnalyticsAccountCoverageSummary
  capabilities: ProviderSummary[]
  publishing: AnalyticsPublishingSummary
  // Backwards-compatible top-level fields from the original /api/analytics.
  summary: AnalyticsPublishingSummary['summary']
  platformStats: AnalyticsPublishingSummary['platformStats']
  recentPosts: AnalyticsPublishingSummary['recentPosts']
  chartData: AnalyticsPublishingSummary['chartData']
}

export type PortfolioCoverageFilter =
  | 'all'
  | 'analytics_active'
  | 'requires_permissions'
  | 'awaiting_connection'
  | 'stale'
  | 'partial_coverage'
  | 'unsupported'
  | 'policy_paused'
  | 'inventory_incomplete'
  | 'archived'

export interface AnalyticsAccountCoverageSummary {
  brandsTotal: number
  inventoryRecordsTotal: number
  registeredAccountsTotal: number
  connectedAccountsTotal: number
  publishingConnected: number
  analyticsActive: number
  requiresPermissions: number
  awaitingConnection: number
  staleAnalytics: number
  partialMetricCoverage: number
  unsupportedAccounts: number
  policyPausedAccounts: number
  connectedAccountsWithoutInventory: number
  inventoryIncomplete: boolean
  notes: string[]
}

export interface AnalyticsPortfolioEntry {
  /** Stable key: linked account id when connected, else inventory id. */
  id: string
  inventoryId: string | null
  postifyAccountId: string | null
  inventoryRecorded: boolean
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  platform: string
  accountType: string
  displayName: string
  handle: string | null
  profileUrl: string | null
  providerAccountId: string | null
  isActive: boolean
  isArchived: boolean
  connected: boolean
  publishingConnected: boolean
  publishingStatus: string
  analyticsStatus: string
  analyticsActive: boolean
  requiresPermissions: boolean
  awaitingConnection: boolean
  staleAnalytics: boolean
  partialMetricCoverage: boolean
  unsupported: boolean
  policyPaused: boolean
  hasAnalyticsData: boolean
  metricKeys: string[]
  expectedMetricKeys: string[]
  missingMetricKeys: string[]
  lastSuccessAt: string | null
  lastAttemptAt: string | null
  staleAfterHours: number | null
  capabilityStatus: string | null
  capabilityCode: string | null
  capabilityReason: string | null
  missingScopes: string[]
  blockers: string[]
  backfillStatus: string | null
  backfillCompletedAt: string | null
  syncFrequencyMinutes: number | null
  syncEnabled: boolean | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface AnalyticsPortfolioResponse {
  generatedAt: string
  periodScopeNote: string
  summary: AnalyticsAccountCoverageSummary
  entries: AnalyticsPortfolioEntry[]
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean }
  filters: {
    brandId: string | null
    platform: string | null
    status: PortfolioCoverageFilter
    includeArchived: boolean
  }
  options: {
    brands: Array<{ id: string; key: string; name: string; accountCount: number }>
    assignableBrands: Array<{ id: string; key: string; name: string }>
    platforms: string[]
    statuses: Array<{ key: PortfolioCoverageFilter; label: string; count: number }>
  }
}

export interface AnalyticsBackfillAccountProgress {
  accountId: string
  accountName: string
  platform: string
  accountType: string
  brandId: string | null
  brandName: string | null
  providerKey: string | null
  eligible: boolean
  eligibilityCode: string | null
  eligibilityReason: string | null
  enabled: boolean
  syncFrequencyMinutes: number
  backfillStatus: string
  backfillWindowStart: string | null
  backfillWindowEnd: string | null
  backfillStartedAt: string | null
  backfillCompletedAt: string | null
  backfillCancelRequestedAt: string | null
  cursorPresent: boolean
  retentionDays: number | null
  retentionNote: string
  postsDiscovered: number
  postsImported: number
  metricsRetrieved: number
  earliestContentDate: string | null
  earliestMetricDate: string | null
  lastSuccessAt: string | null
  lastAttemptAt: string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  canStart: boolean
  canResume: boolean
  canCancel: boolean
}

export interface AnalyticsBackfillProgressResponse {
  generatedAt: string
  note: string
  summary: {
    accounts: number
    eligible: number
    inProgress: number
    completed: number
    partial: number
    failed: number
    cancelled: number
    neverStarted: number
  }
  items: AnalyticsBackfillAccountProgress[]
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean }
  filters: { brandId: string | null; platform: string | null; accountId: string | null; status: string | null }
}
