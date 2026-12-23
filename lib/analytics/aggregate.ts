import {
  METRIC_DEFINITIONS,
  comparableDelta,
  computeEngagementRate,
  coverageOf,
  sameAccountSet,
  sumKnown,
  type CanonicalMetricKey,
  type MetricDefinition,
} from './metrics'

export const KPI_METRIC_KEYS: CanonicalMetricKey[] = [
  'FOLLOWERS',
  'NET_FOLLOWER_GROWTH',
  'IMPRESSIONS',
  'REACH',
  'ENGAGEMENTS',
  'ENGAGEMENT_RATE',
  'LIKES',
  'COMMENTS',
  'SHARES',
  'SAVES',
  'LINK_CLICKS',
  'VIDEO_VIEWS',
  'CONTENT_VIEWS',
  'PIN_CLICKS',
  'WATCH_TIME_SECONDS',
  'PROFILE_VIEWS',
  'WEBSITE_CLICKS',
  'PUBLISHING_ACTIVITY',
  'WEBSITE_SESSIONS',
  'WEBSITE_CONVERSIONS',
  'FOLLOWER_GAINS',
  'FOLLOWER_LOSSES',
]

export const COMPARISON_METRIC_KEYS: CanonicalMetricKey[] = [
  'FOLLOWERS',
  'NET_FOLLOWER_GROWTH',
  'IMPRESSIONS',
  'ENGAGEMENTS',
  'ENGAGEMENT_RATE',
  'PUBLISHING_ACTIVITY',
]

export interface AccountMetricValues {
  accountId: string
  platform: string
  brandId: string | null
  current: Partial<Record<CanonicalMetricKey, number | null>>
  previous: Partial<Record<CanonicalMetricKey, number | null>>
  /** Number of distinct reporting days per metric/period; used to reject comparisons with mismatched day coverage. */
  dayCoverage?: Partial<Record<CanonicalMetricKey, { current: number | null; previous: number | null }>>
  reachCurrent?: boolean
  reachPrevious?: boolean
}

export interface MetricCoverage {
  accountsWithData: number
  accountsTotal: number
  percent: number | null
}

export interface MetricSummary {
  metricKey: CanonicalMetricKey
  label: string
  unit: MetricDefinition['unit']
  periodPolicy: MetricDefinition['periodPolicy']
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
  coverage: MetricCoverage
  previousCoverage: MetricCoverage
}

interface AggregateAccumulator {
  value: number | null
  previous: number | null
  accountsWithData: string[]
  previousAccountsWithData: string[]
  comparable: boolean
  comparisonReason: string | null
  delta: number | null
  deltaPct: number | null
}

function computeScopeValue(
  accounts: AccountMetricValues[],
  metricKey: CanonicalMetricKey,
  period: 'current' | 'previous',
): { value: number | null; accounts: string[] } {
  if (metricKey === 'REACH') {
    const accountsWith = accounts
      .filter(account => period === 'current' ? account.reachCurrent === true : account.reachPrevious === true)
      .map(account => account.accountId)
    // Reach is intentionally never aggregated into a period total.
    return { value: null, accounts: accountsWith }
  }

  if (metricKey === 'ENGAGEMENT_RATE') {
    let engagements = 0
    let impressions = 0
    let known = 0
    const accountsWith: string[] = []
    for (const account of accounts) {
      const values = account[period]
      const engagementValue = values.ENGAGEMENTS
      const impressionValue = values.IMPRESSIONS
      const rate = computeEngagementRate(engagementValue, impressionValue)
      if (rate === null) continue
      engagements += engagementValue as number
      impressions += impressionValue as number
      known++
      accountsWith.push(account.accountId)
    }
    return { value: known > 0 && impressions > 0 ? engagements / impressions : null, accounts: accountsWith }
  }

  if (metricKey === 'PUBLISHING_ACTIVITY') {
    if (accounts.length === 0) return { value: null, accounts: [] }
    // Postify publishing history is complete for selected accounts, so 0 is a
    // real count when no destination published in the period.
    const sum = accounts.reduce((total, account) => total + (account[period].PUBLISHING_ACTIVITY ?? 0), 0)
    return { value: sum, accounts: accounts.map(account => account.accountId) }
  }

  const values = accounts.map(account => account[period][metricKey])
  const summed = sumKnown(values)
  const accountsWith = accounts
    .filter(account => typeof account[period][metricKey] === 'number' && Number.isFinite(account[period][metricKey]))
    .map(account => account.accountId)
  return { value: summed.value, accounts: accountsWith }
}

function coverageKeyCompatible(
  accounts: AccountMetricValues[],
  metricKey: CanonicalMetricKey,
): boolean {
  const rows = accounts
    .map(account => ({ accountId: account.accountId, coverage: account.dayCoverage?.[metricKey] }))
    .filter(row => row.coverage && (row.coverage.current !== null || row.coverage.previous !== null))
  if (rows.length === 0) return true
  // Flow comparisons require every account to have equal current/previous day counts.
  return rows.every(row => row.coverage!.current !== null && row.coverage!.previous !== null && row.coverage!.current === row.coverage!.previous)
}

function dayCoverageCompatible(accounts: AccountMetricValues[], metricKey: CanonicalMetricKey): boolean {
  if (metricKey === 'ENGAGEMENT_RATE') {
    // A ratio is only comparable when both its numerator and denominator have
    // matching day coverage in both periods.
    return coverageKeyCompatible(accounts, 'ENGAGEMENTS') && coverageKeyCompatible(accounts, 'IMPRESSIONS')
  }
  return coverageKeyCompatible(accounts, metricKey)
}

function aggregateMetric(
  accounts: AccountMetricValues[],
  metricKey: CanonicalMetricKey,
  periodDays: number,
  previousPeriodDays: number,
): AggregateAccumulator {
  if (metricKey === 'REACH') {
    const currentAccounts = accounts.filter(account => account.reachCurrent).map(account => account.accountId)
    const previousAccounts = accounts.filter(account => account.reachPrevious).map(account => account.accountId)
    return {
      value: null,
      previous: null,
      accountsWithData: currentAccounts,
      previousAccountsWithData: previousAccounts,
      comparable: false,
      comparisonReason: 'non_additive',
      delta: null,
      deltaPct: null,
    }
  }

  const currentComputed = computeScopeValue(accounts, metricKey, 'current')
  const previousComputed = computeScopeValue(accounts, metricKey, 'previous')
  const definition = METRIC_DEFINITIONS[metricKey]
  let comparison = comparableDelta({
    current: currentComputed.value,
    previous: previousComputed.value,
    currentAccounts: currentComputed.accounts,
    previousAccounts: previousComputed.accounts,
    currentDays: periodDays,
    previousDays: previousPeriodDays,
    unit: definition.unit,
    metricKey,
  })
  if (comparison.comparable && !dayCoverageCompatible(accounts, metricKey)) {
    comparison = { delta: null, deltaPct: null, comparable: false, reason: 'day_coverage_mismatch' }
  }
  return {
    value: currentComputed.value,
    previous: previousComputed.value,
    accountsWithData: currentComputed.accounts,
    previousAccountsWithData: previousComputed.accounts,
    comparable: comparison.comparable,
    comparisonReason: comparison.reason ?? null,
    delta: comparison.delta,
    deltaPct: comparison.deltaPct,
  }
}

export function summarizeMetrics(
  accounts: AccountMetricValues[],
  options: { periodDays: number; previousPeriodDays: number; metricKeys?: CanonicalMetricKey[] },
): MetricSummary[] {
  const keys = options.metricKeys ?? KPI_METRIC_KEYS
  return keys.map(metricKey => {
    const definition = METRIC_DEFINITIONS[metricKey]
    const agg = aggregateMetric(accounts, metricKey, options.periodDays, options.previousPeriodDays)
    return {
      metricKey,
      label: definition.label,
      unit: definition.unit,
      periodPolicy: definition.periodPolicy,
      description: definition.description,
      caveat: definition.caveat,
      ...(definition.derivedFrom ? { derivedFrom: definition.derivedFrom } : {}),
      higherIsBetter: definition.higherIsBetter,
      value: agg.value,
      previous: agg.previous,
      delta: agg.delta,
      deltaPct: agg.deltaPct,
      comparable: agg.comparable,
      comparisonReason: agg.comparisonReason,
      coverage: coverageOf(agg.accountsWithData, accounts.length),
      previousCoverage: coverageOf(agg.previousAccountsWithData, accounts.length),
    }
  })
}

export function summariseAccountSet(
  accounts: AccountMetricValues[],
  options: { periodDays: number; previousPeriodDays: number; metricKeys?: CanonicalMetricKey[] },
): Record<string, MetricSummary> {
  const list = summarizeMetrics(accounts, options)
  const out: Record<string, MetricSummary> = {}
  for (const item of list) out[item.metricKey] = item
  return out
}

export function sameCoverage(current: AccountMetricValues[], previous: AccountMetricValues[]): boolean {
  return sameAccountSet(current.map(a => a.accountId), previous.map(a => a.accountId))
}
