import { createHash } from 'node:crypto'
import { isValidIsoDate } from '../dates'

export type Ga4MetricKey =
  | 'SESSIONS'
  | 'ENGAGED_SESSIONS'
  | 'ACTIVE_USERS'
  | 'NEW_USERS'
  | 'ENGAGEMENT_RATE'
  | 'AVERAGE_SESSION_DURATION'
  | 'USER_ENGAGEMENT_DURATION'
  | 'PAGE_VIEWS'
  | 'KEY_EVENTS'
  | 'SESSION_KEY_EVENT_RATE'
  | 'TOTAL_REVENUE'

export interface Ga4MetricDefinition {
  key: Ga4MetricKey
  label: string
  apiMetric: string
  unit: 'count' | 'ratio' | 'seconds' | 'currency'
  additiveAcrossDays: boolean
  additiveAcrossProperties: boolean
  description: string
  caveat: string | null
}

export const GA4_METRIC_DEFINITIONS: Record<Ga4MetricKey, Ga4MetricDefinition> = {
  SESSIONS: {
    key: 'SESSIONS', label: 'Sessions', apiMetric: 'sessions', unit: 'count',
    additiveAcrossDays: true, additiveAcrossProperties: true,
    description: 'Sessions that began on the website or app (GA4 sessions metric).',
    caveat: 'GA4 sessions are not equivalent to social provider link clicks; definitions and measurement differ.',
  },
  ENGAGED_SESSIONS: {
    key: 'ENGAGED_SESSIONS', label: 'Engaged sessions', apiMetric: 'engagedSessions', unit: 'count',
    additiveAcrossDays: true, additiveAcrossProperties: true,
    description: 'Sessions lasting 10+ seconds, with a key event, or with 2+ page views.',
    caveat: 'Provider-specific engagement metrics are not comparable to GA4 engaged sessions.',
  },
  ACTIVE_USERS: {
    key: 'ACTIVE_USERS', label: 'Active users', apiMetric: 'activeUsers', unit: 'count',
    additiveAcrossDays: false, additiveAcrossProperties: false,
    description: 'Distinct users who visited the site or app in the reported range.',
    caveat: 'Non-additive across days or GA4 properties; never summed into a range/portfolio total.',
  },
  NEW_USERS: {
    key: 'NEW_USERS', label: 'New users', apiMetric: 'newUsers', unit: 'count',
    additiveAcrossDays: false, additiveAcrossProperties: false,
    description: 'Users who first visited the site or app in the reported range.',
    caveat: 'Non-additive across days or GA4 properties; never summed into a range/portfolio total.',
  },
  ENGAGEMENT_RATE: {
    key: 'ENGAGEMENT_RATE', label: 'Engagement rate', apiMetric: 'engagementRate', unit: 'ratio',
    additiveAcrossDays: false, additiveAcrossProperties: true,
    description: 'Engaged sessions divided by sessions (GA4 returns a fraction).',
    caveat: 'Derived ratio; recompute from engaged sessions and sessions for a combined range when both are present.',
  },
  AVERAGE_SESSION_DURATION: {
    key: 'AVERAGE_SESSION_DURATION', label: 'Avg session duration', apiMetric: 'averageSessionDuration', unit: 'seconds',
    additiveAcrossDays: false, additiveAcrossProperties: false,
    description: 'Average duration in seconds of users’ sessions.',
    caveat: 'Non-additive average; not summed across days or properties.',
  },
  USER_ENGAGEMENT_DURATION: {
    key: 'USER_ENGAGEMENT_DURATION', label: 'User engagement time', apiMetric: 'userEngagementDuration', unit: 'seconds',
    additiveAcrossDays: true, additiveAcrossProperties: true,
    description: 'Total time in seconds the site or app was in the foreground of users’ devices.',
    caveat: 'Average engagement time is derived as user engagement time divided by active users only when both values share the same scope.',
  },
  PAGE_VIEWS: {
    key: 'PAGE_VIEWS', label: 'Page views', apiMetric: 'screenPageViews', unit: 'count',
    additiveAcrossDays: true, additiveAcrossProperties: true,
    description: 'Number of app screens or web pages loaded.',
    caveat: null,
  },
  KEY_EVENTS: {
    key: 'KEY_EVENTS', label: 'Key events', apiMetric: 'keyEvents', unit: 'count',
    additiveAcrossDays: true, additiveAcrossProperties: true,
    description: 'Count of GA4 key events configured in the property.',
    caveat: 'Event counts can exceed sessions/users when an event fires multiple times; configured conversion mappings select existing key events read-only.',
  },
  SESSION_KEY_EVENT_RATE: {
    key: 'SESSION_KEY_EVENT_RATE', label: 'Session key event rate', apiMetric: 'sessionKeyEventRate', unit: 'ratio',
    additiveAcrossDays: false, additiveAcrossProperties: true,
    description: 'Percentage of sessions in which any property key event was triggered (fraction).',
    caveat: 'GA4 ratio for all property key events; not a custom configured-event conversion rate and not additive across days.',
  },
  TOTAL_REVENUE: {
    key: 'TOTAL_REVENUE', label: 'Revenue', apiMetric: 'totalRevenue', unit: 'currency',
    additiveAcrossDays: true, additiveAcrossProperties: false,
    description: 'GA4 total revenue for the property in its reporting currency.',
    caveat: 'Only aggregate across properties/rows when currency matches; currencies are never combined without an explicit conversion methodology.',
  },
}

export const GA4_DIMENSIONS = [
  'date',
  'sessionDefaultChannelGroup',
  'sessionSource',
  'sessionMedium',
  'sessionCampaignName',
  'landingPage',
  'deviceCategory',
  'country',
  'sessionManualAdContent',
  'eventName',
  'isKeyEvent',
] as const
export type Ga4Dimension = typeof GA4_DIMENSIONS[number]

export type Ga4ReportType =
  | 'date_totals'
  | 'traffic_source'
  | 'campaign'
  | 'landing_page'
  | 'content'
  | 'device'
  | 'country'
  | 'conversion_events'

export interface Ga4ReportDefinition {
  reportType: Ga4ReportType
  dimensions: Ga4Dimension[]
  metrics: Ga4MetricKey[]
  label: string
  /** True when the report only runs if the website has configured conversion events. */
  requiresConfiguredEvents?: boolean
}

export const GA4_REPORT_DEFINITIONS: Record<Ga4ReportType, Ga4ReportDefinition> = {
  date_totals: {
    reportType: 'date_totals',
    label: 'Daily property totals',
    dimensions: ['date'],
    metrics: [
      'SESSIONS', 'ENGAGED_SESSIONS', 'ACTIVE_USERS', 'NEW_USERS', 'ENGAGEMENT_RATE',
      'AVERAGE_SESSION_DURATION', 'USER_ENGAGEMENT_DURATION', 'PAGE_VIEWS', 'KEY_EVENTS',
      'SESSION_KEY_EVENT_RATE', 'TOTAL_REVENUE',
    ],
  },
  traffic_source: {
    reportType: 'traffic_source',
    label: 'Traffic source / channel',
    dimensions: ['date', 'sessionDefaultChannelGroup', 'sessionSource', 'sessionMedium'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'PAGE_VIEWS', 'KEY_EVENTS', 'TOTAL_REVENUE'],
  },
  campaign: {
    reportType: 'campaign',
    label: 'Campaign performance',
    dimensions: ['date', 'sessionDefaultChannelGroup', 'sessionSource', 'sessionMedium', 'sessionCampaignName'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'KEY_EVENTS', 'TOTAL_REVENUE'],
  },
  landing_page: {
    reportType: 'landing_page',
    label: 'Landing page performance',
    dimensions: ['date', 'sessionDefaultChannelGroup', 'sessionSource', 'sessionMedium', 'landingPage'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'KEY_EVENTS', 'TOTAL_REVENUE'],
  },
  content: {
    reportType: 'content',
    label: 'UTM content attribution',
    dimensions: ['date', 'sessionDefaultChannelGroup', 'sessionSource', 'sessionMedium', 'sessionCampaignName', 'sessionManualAdContent'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'KEY_EVENTS'],
  },
  device: {
    reportType: 'device',
    label: 'Device category',
    dimensions: ['date', 'deviceCategory'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'KEY_EVENTS'],
  },
  country: {
    reportType: 'country',
    label: 'Country',
    dimensions: ['date', 'country'],
    metrics: ['SESSIONS', 'ENGAGED_SESSIONS', 'KEY_EVENTS'],
  },
  conversion_events: {
    reportType: 'conversion_events',
    label: 'Configured key event counts',
    dimensions: ['date', 'eventName'],
    metrics: ['KEY_EVENTS'],
    requiresConfiguredEvents: true,
  },
}

export class Ga4SchemaError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.name = 'Ga4SchemaError'
    this.code = code
  }
}

export function normalizeGa4PropertyId(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) throw new Ga4SchemaError('GA4 property identifier is required.', 'invalid_property_id')
  const match = /^(?:properties\/)?(\d{1,30})$/.exec(raw)
  if (!match) throw new Ga4SchemaError('GA4 property identifier must be a numeric property ID or properties/<id>.', 'invalid_property_id')
  return `properties/${match[1]}`
}

export function propertyNumericId(propertyId: string): string {
  const normalized = normalizeGa4PropertyId(propertyId)
  return normalized.slice('properties/'.length)
}

export function normalizeHostname(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!raw) throw new Ga4SchemaError('Hostname is required.', 'invalid_hostname')
  const withoutProtocol = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '')
  let hostname = withoutProtocol
  try {
    // URL parsing handles IDN/punycode and rejects malformed characters.
    hostname = new URL(`https://${withoutProtocol}`).hostname.toLowerCase()
  } catch {
    throw new Ga4SchemaError('Hostname must be a valid DNS hostname.', 'invalid_hostname')
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(hostname) || hostname.includes('..')) {
    throw new Ga4SchemaError('Hostname must be a valid DNS hostname.', 'invalid_hostname')
  }
  return hostname.replace(/\.$/, '')
}

export function normalizeDomain(value: unknown): string {
  const host = normalizeHostname(value)
  const labels = host.split('.')
  if (labels.length <= 2) return host
  // Preserve common two-part public suffixes without pulling in a PSL dependency.
  const secondLevel = labels[labels.length - 2]
  const topLevel = labels[labels.length - 1]
  const twoPartTlds = new Set(['co.uk', 'com.au', 'com.sg', 'co.id', 'com.my', 'co.th', 'co.jp', 'com.ph', 'com.vn', 'co.vn', 'net.vn', 'org.vn'])
  if (twoPartTlds.has(`${secondLevel}.${topLevel}`) && labels.length >= 3) return labels.slice(-3).join('.')
  return labels.slice(-2).join('.')
}

export function stripWww(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '')
}

export function hostnameMatchesWebsite(streamHostname: string, canonicalHostname: string, domain: string): boolean {
  const a = stripWww(streamHostname)
  const b = stripWww(canonicalHostname)
  const d = stripWww(domain)
  if (a === b) return true
  // Root-domain canonical hostnames may match subdomain web streams (e.g.
  // canonical example.com + stream blog.example.com), but a subdomain
  // canonical hostname must match that exact host after www normalization.
  if (b === d) return a === d || a.endsWith(`.${d}`)
  return false
}

export function extractHostnameFromStreamUri(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri.trim()) return null
  try {
    return normalizeHostname(new URL(uri).hostname)
  } catch {
    return null
  }
}

export function isoDateFromGa4Date(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (/^\d{8}$/.test(raw)) {
    const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
    return isValidIsoDate(iso) ? iso : null
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && isValidIsoDate(raw)) return raw
  return null
}

export interface Ga4ReportRequestSpec {
  reportType?: Ga4ReportType
  dimensions: string[]
  metrics: string[]
}

/**
 * Local validation before issuing a GA4 Data API request. Validates known
 * metric/dimension names and checks that any declared report type only uses
 * compatible allowed dimensions/metrics. Additional remote compatibility
 * checks use the official checkCompatibility endpoint during property/connection
 * validation and are recorded for diagnostics.
 */
export function validateGa4ReportSpec(
  spec: Ga4ReportRequestSpec,
  options: { allowNoDimensions?: boolean } = {},
): { dimensions: string[]; metrics: string[] } {
  const allowedDims = new Set<string>(GA4_DIMENSIONS)
  const allowedMetrics = new Set<string>(Object.values(GA4_METRIC_DEFINITIONS).map(def => def.apiMetric))
  if (spec.dimensions.length === 0 && options.allowNoDimensions !== true) {
    throw new Ga4SchemaError('GA4 report requires at least one dimension.', 'missing_dimension')
  }
  if (spec.metrics.length === 0) throw new Ga4SchemaError('GA4 report requires at least one metric.', 'missing_metric')
  for (const dimension of spec.dimensions) {
    if (!allowedDims.has(dimension)) {
      throw new Ga4SchemaError(`Unsupported GA4 dimension "${dimension}".`, 'unsupported_dimension')
    }
  }
  for (const metric of spec.metrics) {
    if (!allowedMetrics.has(metric)) {
      throw new Ga4SchemaError(`Unsupported GA4 metric "${metric}".`, 'unsupported_metric')
    }
  }
  if (spec.reportType) {
    const definition = GA4_REPORT_DEFINITIONS[spec.reportType]
    const allowedReportDims = new Set(definition.dimensions)
    const allowedReportMetrics = new Set(definition.metrics.map(key => GA4_METRIC_DEFINITIONS[key].apiMetric))
    for (const dimension of spec.dimensions) {
      if (!allowedReportDims.has(dimension as Ga4Dimension)) {
        throw new Ga4SchemaError(`Dimension "${dimension}" is not compatible with report ${spec.reportType}.`, 'incompatible_dimension')
      }
    }
    for (const metric of spec.metrics) {
      if (!allowedReportMetrics.has(metric)) {
        throw new Ga4SchemaError(`Metric "${metric}" is not compatible with report ${spec.reportType}.`, 'incompatible_metric')
      }
    }
  }
  return {
    dimensions: [...new Set(spec.dimensions)],
    metrics: [...new Set(spec.metrics)],
  }
}

export function buildGa4ReportRequest(
  reportType: Ga4ReportType,
  dateRange: { from: string; to: string },
  options: { limit?: number; offset?: number; eventNames?: string[] } = {},
): Record<string, unknown> {
  const definition = GA4_REPORT_DEFINITIONS[reportType]
  const metrics = definition.metrics.map(key => GA4_METRIC_DEFINITIONS[key].apiMetric)
  const spec = validateGa4ReportSpec({
    reportType,
    dimensions: definition.dimensions,
    metrics,
  })
  const request: Record<string, unknown> = {
    dateRanges: [{ startDate: dateRange.from, endDate: dateRange.to }],
    dimensions: spec.dimensions.map(name => ({ name })),
    metrics: spec.metrics.map(name => ({ name })),
    limit: String(options.limit ?? 100_000),
    offset: String(options.offset ?? 0),
    keepEmptyRows: false,
    returnPropertyQuota: true,
  }
  if (reportType === 'conversion_events') {
    const names = [...new Set((options.eventNames ?? []).filter(Boolean))]
    if (names.length === 0) {
      throw new Ga4SchemaError('Configured conversion events are required for the conversion_events report.', 'missing_configured_events')
    }
    request.dimensionFilter = {
      filter: {
        fieldName: 'eventName',
        inListFilter: { values: names.slice(0, 100) },
      },
    }
  }
  return request
}

export function metricKeyForApiMetric(apiMetric: string): Ga4MetricKey | null {
  for (const def of Object.values(GA4_METRIC_DEFINITIONS)) {
    if (def.apiMetric === apiMetric) return def.key
  }
  return null
}

export interface Ga4NormalizedRow {
  reportType: Ga4ReportType
  metricDate: string
  dimensionKey: string
  sessionSource: string
  sessionMedium: string
  sessionCampaign: string
  sessionDefaultChannelGroup: string
  landingPage: string
  deviceCategory: string
  country: string
  utmContent: string
  eventName: string
  metricKey: Ga4MetricKey
  providerMetric: string
  value: number
  unit: string
  currency: string | null
  isThresholded: boolean
  metadata: Record<string, unknown> | null
}

export interface Ga4ReportResponseLike {
  dimensionHeaders?: Array<{ name?: string }>
  metricHeaders?: Array<{ name?: string; type?: string }>
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>
    metricValues?: Array<{ value?: string }>
  }>
  rowCount?: number
  metadata?: {
    currencyCode?: string
    timeZone?: string
    subjectToThresholding?: boolean
  }
  propertyQuota?: Record<string, unknown>
  kind?: string
}

function textValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  return text.length > 1024 ? text.slice(0, 1024) : text
}

export function dimensionKeyFor(reportType: string, dims: {
  sessionSource?: string
  sessionMedium?: string
  sessionCampaign?: string
  sessionDefaultChannelGroup?: string
  landingPage?: string
  deviceCategory?: string
  country?: string
  utmContent?: string
  eventName?: string
}): string {
  return createHash('sha256').update(JSON.stringify([
    reportType,
    dims.sessionSource ?? '',
    dims.sessionMedium ?? '',
    dims.sessionCampaign ?? '',
    dims.sessionDefaultChannelGroup ?? '',
    dims.landingPage ?? '',
    dims.deviceCategory ?? '',
    dims.country ?? '',
    dims.utmContent ?? '',
    dims.eventName ?? '',
  ])).digest('hex').slice(0, 40)
}

/**
 * Normalize a GA4 RunReportResponse into canonical metric rows for storage.
 * Rows missing a parseable date or numeric value are skipped with a warning
 * (missing values are never coerced to 0).
 */
export function normalizeGa4ReportResponse(
  reportType: Ga4ReportType,
  response: Ga4ReportResponseLike,
): {
  rows: Ga4NormalizedRow[]
  warnings: Array<{ code: string; message: string }>
  rowCount: number
  metadata: { currencyCode: string | null; timeZone: string | null; subjectToThresholding: boolean }
  propertyQuota: Record<string, unknown> | null
} {
  const warnings: Array<{ code: string; message: string }> = []
  const dimensionHeaders = (response.dimensionHeaders ?? []).map(header => header.name ?? '')
  const metricHeaders = (response.metricHeaders ?? []).map(header => header.name ?? '')
  const currencyCode = response.metadata?.currencyCode ? String(response.metadata.currencyCode) : null
  const timeZone = response.metadata?.timeZone ? String(response.metadata.timeZone) : null
  const subjectToThresholding = response.metadata?.subjectToThresholding === true
  if (subjectToThresholding) {
    warnings.push({
      code: 'thresholding_applied',
      message: 'GA4 reported result thresholding for this report; small/limited rows may be omitted by Google.',
    })
  }
  const rows: Ga4NormalizedRow[] = []
  const seen = new Map<string, Ga4NormalizedRow>()
  let skippedRows = 0
  for (const row of response.rows ?? []) {
    const sourceDims: Record<string, string> = {}
    dimensionHeaders.forEach((name, index) => {
      sourceDims[name] = textValue(row.dimensionValues?.[index]?.value)
    })
    const rawDate = sourceDims.date
    const metricDate = isoDateFromGa4Date(rawDate)
    if (!metricDate) {
      skippedRows++
      continue
    }
    const dims = {
      sessionSource: sourceDims.sessionSource ?? '',
      sessionMedium: sourceDims.sessionMedium ?? '',
      sessionCampaign: sourceDims.sessionCampaignName ?? sourceDims.sessionCampaign ?? '',
      sessionDefaultChannelGroup: sourceDims.sessionDefaultChannelGroup ?? '',
      landingPage: sourceDims.landingPage ?? '',
      deviceCategory: sourceDims.deviceCategory ?? '',
      country: sourceDims.country ?? '',
      utmContent: sourceDims.sessionManualAdContent ?? '',
      eventName: sourceDims.eventName ?? '',
    }
    const dimensionKey = dimensionKeyFor(reportType, dims)
    metricHeaders.forEach((apiMetric, index) => {
      const metricKey = metricKeyForApiMetric(apiMetric)
      if (!metricKey) return
      const rawValue = row.metricValues?.[index]?.value
      if (rawValue === undefined || rawValue === null || rawValue === '') return
      const value = Number(rawValue)
      if (!Number.isFinite(value)) {
        skippedRows++
        return
      }
      const def = GA4_METRIC_DEFINITIONS[metricKey]
      const normalized: Ga4NormalizedRow = {
        reportType,
        metricDate,
        dimensionKey,
        ...dims,
        metricKey,
        providerMetric: apiMetric,
        value,
        unit: def.unit,
        currency: metricKey === 'TOTAL_REVENUE' ? currencyCode : null,
        isThresholded: subjectToThresholding,
        metadata: subjectToThresholding ? { subjectToThresholding: true } : null,
      }
      const uniqueKey = `${metricDate}:${dimensionKey}:${metricKey}:${apiMetric}`
      const existing = seen.get(uniqueKey)
      if (existing) {
        warnings.push({ code: 'duplicate_row', message: `Duplicate GA4 row for ${apiMetric}; last value kept.` })
      }
      seen.set(uniqueKey, normalized)
      if (!existing) rows.push(normalized)
      else {
        const index = rows.findIndex(item => item.metricDate === metricDate && item.dimensionKey === dimensionKey && item.metricKey === metricKey && item.providerMetric === apiMetric)
        if (index >= 0) rows[index] = normalized
      }
    })
  }
  if (skippedRows > 0) {
    warnings.push({ code: 'rows_skipped', message: `${skippedRows} GA4 row(s) skipped because the date/metric value was missing or non-numeric.` })
  }
  // De-duplicate warnings by code+message.
  const uniqueWarnings: Array<{ code: string; message: string }> = []
  const warningSeen = new Set<string>()
  for (const warning of warnings) {
    const key = `${warning.code}:${warning.message}`
    if (warningSeen.has(key)) continue
    warningSeen.add(key)
    uniqueWarnings.push(warning)
  }
  return {
    rows,
    warnings: uniqueWarnings,
    rowCount: Number(response.rowCount ?? response.rows?.length ?? 0),
    metadata: { currencyCode, timeZone, subjectToThresholding },
    propertyQuota: response.propertyQuota ?? null,
  }
}

export function deriveAverageEngagementTime(input: {
  userEngagementDuration: number | null
  activeUsers: number | null
}): number | null {
  if (input.userEngagementDuration === null || input.activeUsers === null) return null
  if (!Number.isFinite(input.userEngagementDuration) || !Number.isFinite(input.activeUsers)) return null
  if (input.activeUsers <= 0) return null
  return input.userEngagementDuration / input.activeUsers
}
