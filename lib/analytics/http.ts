import { AnalyticsProviderError } from './types'

export interface AnalyticsHttpResponse<T = unknown> {
  data: T
  status: number
  headers: Headers
  rateLimitRemaining: number | null
  rateLimitResetAt: string | null
}

export interface AnalyticsHttpOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string | URLSearchParams
  timeoutMs?: number
  fetchImpl?: typeof fetch
  /** Short provider label used in errors; never includes credentials or tokens. */
  provider: string
}

function sanitizeMessage(value: unknown, maxLength = 240): string {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/bot\d{5,20}:[A-Za-z0-9_-]{20,}/gi, 'bot[redacted]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function retryAfterMs(headers: Headers): number | undefined {
  const retryAfter = headers.get('retry-after')
  if (!retryAfter) return undefined
  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30 * 60 * 1000)
  const date = Date.parse(retryAfter)
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 30 * 60 * 1000))
  return undefined
}

function parseRemaining(headers: Headers): number | null {
  for (const name of ['x-ratelimit-remaining', 'x-rate-limit-remaining', 'ratelimit-remaining']) {
    const raw = headers.get(name)
    if (raw !== null && Number.isFinite(Number(raw))) return Number(raw)
  }
  return null
}

function parseReset(headers: Headers): string | null {
  for (const name of ['x-ratelimit-reset', 'x-rate-limit-reset', 'ratelimit-reset']) {
    const raw = headers.get(name)
    if (!raw) continue
    const numeric = Number(raw)
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric > 10_000_000_000 ? numeric : numeric * 1000
      return new Date(ms).toISOString()
    }
    const date = Date.parse(raw)
    if (Number.isFinite(date)) return new Date(date).toISOString()
  }
  return null
}

function extractProviderMessage(bodyText: string): string {
  if (!bodyText) return ''
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    const direct = parsed.message ?? parsed.error_description ?? parsed.description ?? parsed.error
    if (typeof direct === 'string') return direct
    if (direct && typeof direct === 'object') {
      const nested = direct as Record<string, unknown>
      if (typeof nested.message === 'string') return nested.message
    }
    const detail = parsed.detail
    if (typeof detail === 'string') return detail
  } catch {
    // Non-JSON provider response: fall through to a short plain-text excerpt.
  }
  return bodyText.replace(/<[^>]+>/g, ' ')
}

export async function analyticsFetchJson<T = unknown>(
  url: string,
  options: AnalyticsHttpOptions,
): Promise<AnalyticsHttpResponse<T>> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 20_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Postify-Analytics/1.0',
        ...(options.headers ?? {}),
      },
      body: options.body,
      signal: controller.signal,
      redirect: 'error',
    })
  } catch (error) {
    clearTimeout(timer)
    const aborted = (error as { name?: string })?.name === 'AbortError'
    throw new AnalyticsProviderError(
      aborted ? `${options.provider} request timed out` : `${options.provider} request failed`,
      { status: aborted ? 408 : undefined, code: aborted ? 'timeout' : 'network_error' },
    )
  }
  clearTimeout(timer)

  const text = await response.text().catch(() => '')
  const reset = parseReset(response.headers)
  if (!response.ok) {
    const retry = retryAfterMs(response.headers)
    const providerMessage = sanitizeMessage(extractProviderMessage(text))
    const limited = response.status === 429
    const status = response.status
    const definitive = status >= 400 && status < 500 && status !== 408 && status !== 429
    throw new AnalyticsProviderError(
      `${options.provider} responded HTTP ${status}${providerMessage ? `: ${providerMessage}` : ''}`,
      {
        status,
        code: limited ? 'rate_limited' : `http_${status}`,
        retryAfterMs: limited ? (retry ?? 60_000) : retry,
        definitive,
      },
    )
  }

  let data: T
  try {
    data = (text ? JSON.parse(text) : {}) as T
  } catch {
    throw new AnalyticsProviderError(`${options.provider} returned invalid JSON`, { status: response.status, code: 'invalid_json', definitive: true })
  }
  return {
    data,
    status: response.status,
    headers: response.headers,
    rateLimitRemaining: parseRemaining(response.headers),
    rateLimitResetAt: reset,
  }
}

export function encodeBasicAuth(clientId: string, clientSecret: string): string {
  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
}
