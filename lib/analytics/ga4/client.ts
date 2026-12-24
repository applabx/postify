import {
  Ga4Error,
  Ga4AuthMode,
  getGa4AccessToken,
} from './auth'
import {
  GA4_METRIC_DEFINITIONS,
  Ga4ReportType,
  Ga4SchemaError,
  normalizeGa4PropertyId,
  validateGa4ReportSpec,
  type Ga4ReportResponseLike,
} from './schema'

type Env = Record<string, string | undefined>

export function ga4DataOrigin(env: Env = process.env): string {
  return (env.GA4_DATA_API_ORIGIN || 'https://analyticsdata.googleapis.com').replace(/\/+$/, '')
}

export function ga4AdminOrigin(env: Env = process.env): string {
  return (env.GA4_ADMIN_API_ORIGIN || 'https://analyticsadmin.googleapis.com').replace(/\/+$/, '')
}

export interface Ga4RequestOptions {
  env?: Env
  fetchImpl?: typeof fetch
  maxAttempts?: number
  nowMs?: number
}

export interface Ga4HttpResult<T> {
  data: T
  httpRequests: number
  quota: Record<string, unknown> | null
  rateLimitRemaining: number | null
  rateLimitResetAt: Date | null
}

function parseRetryAfterMs(value: string | null): number | null {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.max(seconds * 1000, 100), 15 * 60 * 1000)
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 100), 15 * 60 * 1000)
  return null
}

function retryBaseMs(env: Env): number {
  const raw = Number(env.GA4_HTTP_RETRY_BASE_MS)
  if (Number.isFinite(raw) && raw >= 0 && raw <= 10_000) return Math.floor(raw)
  return 800
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

interface GoogleErrorPayload {
  error?: {
    code?: number
    message?: string
    status?: string
    details?: unknown
  }
}

function googleErrorCode(status: number, payload: GoogleErrorPayload | null): string {
  const reason = payload?.error?.status || ''
  if (status === 429 || reason === 'RESOURCE_EXHAUSTED') return 'ga4_rate_limited'
  if (status === 403 || reason === 'PERMISSION_DENIED') return 'ga4_permission_denied'
  if (status === 404 || reason === 'NOT_FOUND') return 'ga4_property_not_found'
  if (status === 401 || reason === 'UNAUTHENTICATED') return 'ga4_unauthorized'
  if (status === 400 && reason === 'FAILED_PRECONDITION') return 'ga4_precondition_failed'
  if (status === 400) return 'ga4_invalid_request'
  if (status >= 500) return 'ga4_unavailable'
  return 'ga4_request_failed'
}

function googleErrorMessage(code: string, status: number, detail?: string): string {
  switch (code) {
    case 'ga4_rate_limited':
      return 'GA4 Data API rate limit or quota exhausted for this property/project. Synchronization will retry with backoff.'
    case 'ga4_permission_denied':
      return 'Google Analytics denied access (403). Ensure the authorized credential has Viewer access to the GA4 property and the Analytics Data/Admin APIs are enabled.' + (detail ? ` (${detail})` : '')
    case 'ga4_property_not_found':
      return 'GA4 property was not found or is not accessible to the authorized Google account/service account.'
    case 'ga4_unauthorized':
      return 'Google rejected the GA4 access token.'
    case 'ga4_precondition_failed':
      return 'GA4 rejected the request precondition (for example, the property is not a standard GA4 property or API access is not enabled).' + (detail ? ` (${detail})` : '')
    case 'ga4_invalid_request':
      return 'GA4 rejected the report request; check metric/dimension compatibility and property identifier.' + (detail ? ` (${detail})` : '')
    case 'ga4_unavailable':
      return `Google Analytics API is temporarily unavailable (HTTP ${status}); synchronization will retry with backoff.`
    default:
      return `Google Analytics request failed (HTTP ${status}).`
  }
}

export async function ga4FetchJson<T>(
  ownerId: string,
  url: string,
  init: RequestInit,
  options: Ga4RequestOptions = {},
): Promise<Ga4HttpResult<T> & { accessTokenMode: Ga4AuthMode }> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const maxAttempts = Math.max(1, Math.min(5, options.maxAttempts ?? 3))
  const baseMs = retryBaseMs(env)
  let httpRequests = 0
  let lastError: Ga4Error | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let token: { accessToken: string; mode: Ga4AuthMode }
    try {
      token = await getGa4AccessToken(ownerId, env, {
        forceRefresh: attempt > 1 && lastError?.code === 'ga4_unauthorized',
        fetchImpl,
        nowMs: options.nowMs,
      })
    } catch (error) {
      if (error instanceof Ga4Error) {
        if (error.retryable && attempt < maxAttempts) {
          lastError = error
          await sleep(error.retryAfterMs ?? baseMs * attempt)
          continue
        }
        throw error
      }
      throw new Ga4Error('Could not authorize GA4 request.', { status: 500, code: 'ga4_auth_error' })
    }

    let res: Response
    httpRequests++
    try {
      res = await fetchImpl(url, {
        ...init,
        headers: {
          ...(init.headers ?? {}),
          Authorization: `Bearer ${token.accessToken}`,
          Accept: 'application/json',
        },
        signal: init.signal ?? AbortSignal.timeout(30_000),
      })
    } catch (error) {
      const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      const ga4Error = new Ga4Error(
        timeout ? 'GA4 request timed out; will retry with backoff.' : 'Could not reach Google Analytics API; will retry with backoff.',
        { status: 502, code: 'ga4_network_error', retryable: true, retryAfterMs: baseMs * attempt },
      )
      if (attempt < maxAttempts) {
        lastError = ga4Error
        await sleep(ga4Error.retryAfterMs ?? baseMs * attempt)
        continue
      }
      throw ga4Error
    }

    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
    const rateLimitRemainingRaw = res.headers.get('x-ratelimit-remaining') ?? res.headers.get('ratelimit-remaining')
    const rateLimitRemaining = rateLimitRemainingRaw !== null && Number.isFinite(Number(rateLimitRemainingRaw))
      ? Number(rateLimitRemainingRaw)
      : null
    let payload: unknown = null
    let text = ''
    try {
      text = await res.text()
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = null
    }
    if (res.ok) {
      const data = payload as T
      const quota = (payload && typeof payload === 'object' && 'propertyQuota' in (payload as Record<string, unknown>))
        ? (payload as Record<string, unknown>).propertyQuota as Record<string, unknown> | null
        : null
      return {
        data,
        httpRequests,
        quota,
        rateLimitRemaining,
        rateLimitResetAt: retryAfterMs ? new Date(Date.now() + retryAfterMs) : null,
        accessTokenMode: token.mode,
      }
    }

    const errorPayload = payload as GoogleErrorPayload | null
    const code = googleErrorCode(res.status, errorPayload)
    const detail = errorPayload?.error?.message ? String(errorPayload.error.message).slice(0, 240) : undefined
    const retryable = res.status === 429 || res.status >= 500 || res.status === 408
    const effectiveRetryAfter = retryAfterMs ?? (retryable ? baseMs * attempt : undefined)
    const ga4Error = new Ga4Error(googleErrorMessage(code, res.status, detail), {
      status: res.status,
      code,
      retryable,
      retryAfterMs: effectiveRetryAfter,
      details: {
        googleStatus: errorPayload?.error?.status ?? null,
        httpStatus: res.status,
      },
    })
    // Refresh token once on 401 before giving up.
    if (res.status === 401 && attempt < maxAttempts) {
      lastError = ga4Error
      await sleep(effectiveRetryAfter ?? 0)
      continue
    }
    if (retryable && attempt < maxAttempts) {
      lastError = ga4Error
      await sleep(effectiveRetryAfter ?? baseMs * attempt)
      continue
    }
    throw ga4Error
  }
  throw lastError ?? new Ga4Error('GA4 request failed.', { status: 500, code: 'ga4_request_failed' })
}

export interface Ga4PropertySummary {
  propertyId: string
  propertyName: string
  accountId: string | null
  accountName: string | null
  propertyType: string | null
  parent: string | null
}

export async function listGa4Properties(
  ownerId: string,
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<{ properties: Ga4PropertySummary[]; httpRequests: number; warnings: string[] }> {
  const properties: Ga4PropertySummary[] = []
  const warnings: string[] = []
  let pageToken: string | undefined
  let httpRequests = 0
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ pageSize: '200' })
    if (pageToken) params.set('pageToken', pageToken)
    const url = `${ga4AdminOrigin(env)}/v1beta/accountSummaries?${params.toString()}`
    const result = await ga4FetchJson<{
      accountSummaries?: Array<{
        account?: string
        accountDisplayName?: string
        propertySummaries?: Array<{
          property?: string
          displayName?: string
          propertyType?: string
          parent?: string
        }>
      }>
      nextPageToken?: string
    }>(ownerId, url, { method: 'GET' }, { ...options, env })
    httpRequests += result.httpRequests
    for (const account of result.data.accountSummaries ?? []) {
      for (const property of account.propertySummaries ?? []) {
        if (!property.property) continue
        try {
          properties.push({
            propertyId: normalizeGa4PropertyId(property.property),
            propertyName: property.displayName || property.property || 'GA4 property',
            accountId: account.account ?? null,
            accountName: account.accountDisplayName ?? null,
            propertyType: property.propertyType ?? null,
            parent: property.parent ?? null,
          })
        } catch {
          warnings.push('Skipped a GA4 property summary with an invalid property identifier.')
        }
      }
    }
    pageToken = result.data.nextPageToken || undefined
    if (!pageToken) break
  }
  return { properties, httpRequests, warnings }
}

export interface Ga4PropertyDetails {
  propertyId: string
  displayName: string
  accountName: string | null
  timeZone: string
  currencyCode: string
  parent: string | null
  propertyType: string | null
  createTime: string | null
}

export async function getGa4Property(
  ownerId: string,
  propertyIdInput: string,
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<{ property: Ga4PropertyDetails; httpRequests: number }> {
  const propertyId = normalizeGa4PropertyId(propertyIdInput)
  const url = `${ga4AdminOrigin(env)}/v1beta/${propertyId}`
  const result = await ga4FetchJson<{
    name?: string
    displayName?: string
    timeZone?: string
    currencyCode?: string
    parent?: string
    propertyType?: string
    createTime?: string
  }>(ownerId, url, { method: 'GET' }, { ...options, env })
  return {
    property: {
      propertyId,
      displayName: result.data.displayName || propertyId,
      accountName: result.data.parent ?? null,
      timeZone: result.data.timeZone || 'UTC',
      currencyCode: result.data.currencyCode || 'USD',
      parent: result.data.parent ?? null,
      propertyType: result.data.propertyType ?? null,
      createTime: result.data.createTime ?? null,
    },
    httpRequests: result.httpRequests,
  }
}

export interface Ga4DataStream {
  name: string
  type: string
  measurementId: string | null
  defaultUri: string | null
  hostname: string | null
}

export async function listGa4DataStreams(
  ownerId: string,
  propertyIdInput: string,
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<{ streams: Ga4DataStream[]; httpRequests: number }> {
  const propertyId = normalizeGa4PropertyId(propertyIdInput)
  const streams: Ga4DataStream[] = []
  let pageToken: string | undefined
  let httpRequests = 0
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ pageSize: '200' })
    if (pageToken) params.set('pageToken', pageToken)
    const url = `${ga4AdminOrigin(env)}/v1beta/${propertyId}/dataStreams?${params.toString()}`
    const result = await ga4FetchJson<{
      dataStreams?: Array<{
        name?: string
        type?: string
        webStreamData?: { measurementId?: string; defaultUri?: string }
      }>
      nextPageToken?: string
    }>(ownerId, url, { method: 'GET' }, { ...options, env })
    httpRequests += result.httpRequests
    for (const stream of result.data.dataStreams ?? []) {
      let hostname: string | null = null
      if (stream.webStreamData?.defaultUri) {
        try {
          hostname = new URL(stream.webStreamData.defaultUri).hostname.toLowerCase()
        } catch {
          hostname = null
        }
      }
      streams.push({
        name: stream.name ?? '',
        type: stream.type ?? 'DATA_STREAM_TYPE_UNSPECIFIED',
        measurementId: stream.webStreamData?.measurementId ?? null,
        defaultUri: stream.webStreamData?.defaultUri ?? null,
        hostname,
      })
    }
    pageToken = result.data.nextPageToken || undefined
    if (!pageToken) break
  }
  return { streams, httpRequests }
}

export interface Ga4KeyEvent {
  resourceName: string
  eventName: string
  custom: boolean
  countingMethod: string | null
  defaultValue: unknown
}

export async function listGa4KeyEvents(
  ownerId: string,
  propertyIdInput: string,
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<{ keyEvents: Ga4KeyEvent[]; httpRequests: number }> {
  const propertyId = normalizeGa4PropertyId(propertyIdInput)
  const keyEvents: Ga4KeyEvent[] = []
  let pageToken: string | undefined
  let httpRequests = 0
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ pageSize: '200' })
    if (pageToken) params.set('pageToken', pageToken)
    const url = `${ga4AdminOrigin(env)}/v1beta/${propertyId}/keyEvents?${params.toString()}`
    const result = await ga4FetchJson<{
      keyEvents?: Array<{
        name?: string
        eventName?: string
        custom?: boolean
        countingMethod?: string
        defaultValue?: unknown
      }>
      nextPageToken?: string
    }>(ownerId, url, { method: 'GET' }, { ...options, env })
    httpRequests += result.httpRequests
    for (const event of result.data.keyEvents ?? []) {
      if (!event.eventName) continue
      keyEvents.push({
        resourceName: event.name ?? '',
        eventName: event.eventName,
        custom: event.custom === true,
        countingMethod: event.countingMethod ?? null,
        defaultValue: event.defaultValue ?? null,
      })
    }
    pageToken = result.data.nextPageToken || undefined
    if (!pageToken) break
  }
  return { keyEvents, httpRequests }
}

export interface Ga4CompatibilityResult {
  compatible: boolean
  dimensions: Array<{ name: string; compatibility: string }>
  metrics: Array<{ name: string; compatibility: string }>
  httpRequests: number
}

export async function checkGa4Compatibility(
  ownerId: string,
  propertyIdInput: string,
  dimensions: string[],
  metrics: string[],
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<Ga4CompatibilityResult> {
  const propertyId = normalizeGa4PropertyId(propertyIdInput)
  let spec: { dimensions: string[]; metrics: string[] }
  try {
    spec = validateGa4ReportSpec({ dimensions, metrics })
  } catch (error) {
    if (error instanceof Ga4SchemaError) {
      throw new Ga4Error(error.message, { status: 400, code: error.code, retryable: false })
    }
    throw error
  }
  const url = `${ga4DataOrigin(env)}/v1beta/${propertyId}:checkCompatibility`
  const result = await ga4FetchJson<{
    dimensionCompatibilities?: Array<{ dimension?: string | { apiName?: string }; compatibility?: string }>
    metricCompatibilities?: Array<{ metric?: string | { apiName?: string }; compatibility?: string }>
  }>(ownerId, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dimensions: spec.dimensions.map(name => ({ name })),
      metrics: spec.metrics.map(name => ({ name })),
    }),
  }, { ...options, env })
  const dims = (result.data.dimensionCompatibilities ?? []).map(item => ({
    name: typeof item.dimension === 'string' ? item.dimension : (item.dimension?.apiName ?? ''),
    compatibility: item.compatibility ?? 'COMPATIBILITY_UNSPECIFIED',
  }))
  const mets = (result.data.metricCompatibilities ?? []).map(item => ({
    name: typeof item.metric === 'string' ? item.metric : (item.metric?.apiName ?? ''),
    compatibility: item.compatibility ?? 'COMPATIBILITY_UNSPECIFIED',
  }))
  const anyIncompatible = [...dims, ...mets].some(item => item.compatibility === 'INCOMPATIBLE')
  const allCompatible = [...dims, ...mets].length > 0 && [...dims, ...mets].every(item => item.compatibility === 'COMPATIBLE')
  return {
    compatible: !anyIncompatible && allCompatible,
    dimensions: dims,
    metrics: mets,
    httpRequests: result.httpRequests,
  }
}

export interface Ga4ReportHttpResult extends Ga4HttpResult<Ga4ReportResponseLike> {
  httpRequests: number
  raw: Ga4ReportResponseLike
}

export async function runGa4Report(
  ownerId: string,
  propertyIdInput: string,
  request: Record<string, unknown>,
  env: Env = process.env,
  options: Ga4RequestOptions = {},
): Promise<Ga4ReportHttpResult> {
  const propertyId = normalizeGa4PropertyId(propertyIdInput)
  const dimensions = Array.isArray(request.dimensions)
    ? request.dimensions.map(item => typeof item === 'string' ? item : String((item as { name?: unknown })?.name ?? ''))
    : []
  const metrics = Array.isArray(request.metrics)
    ? request.metrics.map(item => typeof item === 'string' ? item : String((item as { name?: unknown })?.name ?? ''))
    : []
  try {
    validateGa4ReportSpec({ dimensions, metrics }, { allowNoDimensions: true })
  } catch (error) {
    if (error instanceof Ga4SchemaError) {
      throw new Ga4Error(error.message, { status: 400, code: error.code, retryable: false })
    }
    throw error
  }
  const url = `${ga4DataOrigin(env)}/v1beta/${propertyId}:runReport`
  const result = await ga4FetchJson<Ga4ReportResponseLike>(ownerId, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }, { ...options, env })
  return {
    ...result,
    raw: result.data,
  }
}

export async function runGa4ReportPaged(
  ownerId: string,
  propertyIdInput: string,
  reportType: Ga4ReportType,
  baseRequest: Record<string, unknown>,
  env: Env = process.env,
  options: Ga4RequestOptions & { maxPages?: number; pageSize?: number } = {},
): Promise<{
  reportType: Ga4ReportType
  rows: NonNullable<Ga4ReportResponseLike['rows']>
  rowCount: number
  metadata: NonNullable<Ga4ReportResponseLike['metadata']>
  dimensionHeaders: NonNullable<Ga4ReportResponseLike['dimensionHeaders']>
  metricHeaders: NonNullable<Ga4ReportResponseLike['metricHeaders']>
  httpRequests: number
  quota: Record<string, unknown> | null
  rateLimitRemaining: number | null
  rateLimitResetAt: Date | null
  pages: number
}> {
  const maxPages = Math.max(1, Math.min(50, options.maxPages ?? 20))
  const pageSize = Math.max(1, Math.min(250_000, options.pageSize ?? 100_000))
  const allRows: NonNullable<Ga4ReportResponseLike['rows']> = []
  let rowCount = 0
  let metadata: NonNullable<Ga4ReportResponseLike['metadata']> = {}
  let dimensionHeaders: NonNullable<Ga4ReportResponseLike['dimensionHeaders']> = []
  let metricHeaders: NonNullable<Ga4ReportResponseLike['metricHeaders']> = []
  let httpRequests = 0
  let quota: Record<string, unknown> | null = null
  let rateLimitRemaining: number | null = null
  let rateLimitResetAt: Date | null = null
  let pages = 0
  for (let page = 0; page < maxPages; page++) {
    const request = {
      ...baseRequest,
      limit: String(pageSize),
      offset: String(page * pageSize),
    }
    const result = await runGa4Report(ownerId, propertyIdInput, request, env, options)
    pages++
    httpRequests += result.httpRequests
    quota = result.quota ?? quota
    rateLimitRemaining = result.rateLimitRemaining ?? rateLimitRemaining
    rateLimitResetAt = result.rateLimitResetAt ?? rateLimitResetAt
    const rows = result.raw.rows ?? []
    allRows.push(...rows)
    rowCount = Number(result.raw.rowCount ?? rows.length)
    metadata = result.raw.metadata ?? metadata
    if (dimensionHeaders.length === 0 && result.raw.dimensionHeaders) dimensionHeaders = result.raw.dimensionHeaders
    if (metricHeaders.length === 0 && result.raw.metricHeaders) metricHeaders = result.raw.metricHeaders
    if (allRows.length >= rowCount || rows.length === 0) break
    if (pages === maxPages && allRows.length < rowCount) {
      throw new Ga4Error(
        `GA4 report exceeded the paginated row cap (${pages} pages for ${reportType}); narrow the date window and resume backfill.`,
        { status: 413, code: 'ga4_report_truncated', retryable: true, details: { reportType, rowCount, fetched: allRows.length } },
      )
    }
  }
  return {
    reportType,
    rows: allRows,
    rowCount,
    metadata,
    dimensionHeaders,
    metricHeaders,
    httpRequests,
    quota,
    rateLimitRemaining,
    rateLimitResetAt,
    pages,
  }
}

export function ga4MetricApiNames(): string[] {
  return Object.values(GA4_METRIC_DEFINITIONS).map(def => def.apiMetric)
}
