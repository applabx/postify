import { z } from 'zod'
import { constantTimeEquals, extractBearer } from './cron-auth'
import { prisma } from './prisma'
import { decryptSecret } from './secrets'
import { http } from './oauth/http'
import { linkedInApiVersion } from './oauth/linkedin'
import { loadInternalBrands, type InternalAccountRow, type InternalApiResponse } from './internal-publish'
import { fetchTelegramChannelHistory, type TelegramHistoryInput } from './telegram-tracking'

/**
 * Read-only provider publication-history retrieval for OpenClaw duplication
 * prevention and unified publication history.
 *
 * Authenticated with the existing internal service bearer. Returns normalized
 * publication items plus coverage metadata; never returns access tokens.
 */

type Env = Record<string, string | undefined>

const HistoryRequestSchema = z.object({
  brandId: z.string().min(1).max(64),
  platform: z.enum(['linkedin', 'threads', 'telegram']),
  postifyAccountId: z.string().min(1).max(128),
  providerAccountId: z.string().min(1).max(256),
  maxPages: z.number().int().min(1).max(200).optional(),
  stopAtId: z.string().min(1).max(256).optional(),
  startOffset: z.number().int().min(0).max(10_000_000).optional(),
}).strict()

export type HistoryItem = {
  providerPublicationId: string
  caption: string | null
  publishedAt: string | null
  url: string | null
  mediaIds: string[]
  mediaType: string | null
  /** Extra link targets extracted from provider entities (e.g. Telegram text_link). */
  links?: string[]
}

export type HistoryCoverage = {
  platform: string
  pages: number
  retrieved: number
  pageSize: number
  truncated: boolean
  paginationComplete: boolean
  incremental: boolean
  stopAtIdFound: boolean | null
  incrementalComplete: boolean | null
  startOffset?: number
  nextStart?: number | null
  missingFields: { caption: number; publishedAt: number; url: number; media: number }
  oldestPublishedAt: string | null
  newestPublishedAt: string | null
  permissionsStatus: string
  fetchedAt: string
  notes: string[]
  // Prospective Telegram webhook tracking metadata.
  prospectiveTracking?: boolean
  historyMode?: string
  trackingStartedAt?: string | null
  baselineComplete?: boolean
  baselineConfirmedAt?: string | null
  trackingReliable?: boolean
  reliabilityIssues?: string[]
  webhookHealth?: Record<string, unknown> | null
  prospectivePostCount?: number
  seededPostifyPublications?: number
}

export type ProviderHistoryResult = { items: HistoryItem[]; coverage: Omit<HistoryCoverage, 'fetchedAt' | 'permissionsStatus'> }

type HistoryAccountRow = InternalAccountRow & { userId: string; accessToken: string; refreshToken: string | null }

export type InternalHistoryDeps = {
  env?: Env
  now?: () => number
  findOwnerByEmail?: (email: string) => Promise<{ id: string } | null>
  findAccountById?: (id: string) => Promise<HistoryAccountRow | null>
  fetchLinkedInHistory?: (accessToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }) => Promise<ProviderHistoryResult>
  fetchThreadsHistory?: (accessToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }) => Promise<ProviderHistoryResult>
  fetchTelegramHistory?: (input: TelegramHistoryInput) => Promise<ProviderHistoryResult>
  logError?: (message: string, error: unknown) => void
}

function response(status: number, body: Record<string, unknown>): InternalApiResponse {
  return { status, body }
}

function authorizeService(authorization: string | null | undefined, env: Env): InternalApiResponse | null {
  const expected = env.POSTIFY_INTERNAL_SERVICE_SECRET?.trim()
  if (!expected) return response(503, { ok: false, error: 'internal_service_not_configured', definitive: true })
  const bearer = extractBearer(authorization)
  if (!bearer || !constantTimeEquals(bearer, expected)) return response(401, { ok: false, error: 'unauthorized' })
  return null
}

function defaultFindOwnerByEmail(email: string): Promise<{ id: string } | null> {
  return prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } })
}

function defaultFindAccountById(id: string): Promise<HistoryAccountRow | null> {
  return prisma.socialAccount.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      platform: true,
      accountType: true,
      externalId: true,
      name: true,
      handle: true,
      isActive: true,
      tokenExpiry: true,
      accessToken: true,
      refreshToken: true,
    },
  })
}

function isoFromProviderTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  return null
}

function linkedInPostUrl(id: string): string | null {
  if (!/^urn:li:(share|ugcPost|activity):\d+$/.test(id)) return null
  return `https://www.linkedin.com/feed/update/${id}`
}

function collectLinkedInMediaIds(content: unknown): string[] {
  const ids = new Set<string>()
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    const record = node as Record<string, unknown>
    const media = record.media
    if (media && typeof media === 'object' && typeof (media as Record<string, unknown>).id === 'string') {
      const id = String((media as Record<string, unknown>).id)
      if (/^urn:li:/.test(id)) ids.add(id)
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') walk(value)
    }
  }
  walk(content)
  return [...ids]
}

/** Fetch a Company Page's posts via the versioned Community Management API. */
export async function fetchLinkedInOrganizationHistory(
  accessToken: string,
  providerAccountId: string,
  options: { maxPages?: number; pageSize?: number; stopAtId?: string; startOffset?: number } = {},
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 100
  const pageSize = options.pageSize ?? 100
  const stopAtId = options.stopAtId
  const startOffset = options.startOffset ?? 0
  let nextStart: number | null = null
  let stopAtIdFound = stopAtId ? false : null
  const author = `urn:li:organization:${providerAccountId}`
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'LinkedIn-Version': linkedInApiVersion(),
    'X-Restli-Protocol-Version': '2.0.0',
    'X-RestLi-Method': 'FINDER',
  }
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let start = startOffset
  let pages = 0
  let truncated = false
  let paginationComplete = true

  // LinkedIn occasionally rejects optional finder params ("Invalid query parameters").
  // Start with the documented parameter set and fall back progressively, caching the
  // first accepted variant for subsequent pages of this request.
  const variants: Array<(s: number) => Record<string, unknown>> = [
    (s) => ({ author, q: 'author', count: pageSize, start: s, sortBy: 'LAST_MODIFIED' }),
    (s) => ({ author, q: 'author', count: pageSize, start: s }),
    (s) => ({ author, q: 'author', count: 50, start: s }),
    (s) => ({ author, q: 'author', count: 10, start: s }),
    (s) => ({ author, count: 10, start: s }),
  ]
  let variantIndex = 0
  while (pages < maxPages) {
    let res
    let lastError: unknown
    for (; variantIndex < variants.length; variantIndex++) {
      try {
        const entries = Object.entries(variants[variantIndex](start)).map(([k, v]) => [k, String(v)] as [string, string])
        const query = new URLSearchParams(entries).toString()
        res = await http.get(`https://api.linkedin.com/rest/posts?${query}`, {
          headers,
          timeout: 20_000,
          maxRedirects: 0,
        })
        lastError = undefined
        break
      } catch (error) {
        const status = (error as { response?: { status?: number } })?.response?.status
        lastError = error
        if (status !== 400) throw error
      }
    }
    if (!res) throw lastError ?? new Error('LinkedIn posts finder failed')
    pages += 1
    const data = res.data as {
      elements?: Array<Record<string, unknown>>
      paging?: { links?: Array<{ rel?: string }> }
    } | null
    const elements = Array.isArray(data?.elements) ? data!.elements! : []
    for (const element of elements) {
      const id = typeof element.id === 'string' ? element.id : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const caption = typeof element.commentary === 'string' ? element.commentary : null
      const publishedAt = isoFromProviderTimestamp(element.publishedAt ?? element.createdAt ?? element.lastModifiedAt)
      const url = linkedInPostUrl(id)
      const mediaIds = collectLinkedInMediaIds(element.content)
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({ providerPublicationId: id, caption, publishedAt, url, mediaIds, mediaType: mediaIds.length ? 'image' : 'text' })
    }
    if (stopAtId && elements.some(el => typeof el.id === 'string' && el.id === stopAtId)) {
      stopAtIdFound = true
      break
    }
    const links = Array.isArray(data?.paging?.links) ? data!.paging!.links! : null
    const hasNextLink = links ? links.some(link => link?.rel === 'next') : false
    if (elements.length === 0) break
    if (elements.length < pageSize) break
    if (!hasNextLink) break
    if (pages >= maxPages) { truncated = true; paginationComplete = false; nextStart = start + elements.length; break }
    start += elements.length
  }

  const dates = items.map(i => i.publishedAt).filter((v): v is string => Boolean(v)).sort()
  const incremental = Boolean(stopAtId)
  const notes = truncated ? ['pagination_cap_reached'] : []
  if (incremental) notes.push(stopAtIdFound ? 'incremental_stop_at_known_id' : 'incremental_stop_id_not_reached')
  return {
    items,
    coverage: {
      platform: 'linkedin',
      pages,
      retrieved: items.length,
      pageSize,
      truncated,
      paginationComplete,
      incremental,
      stopAtIdFound,
      incrementalComplete: incremental ? Boolean(stopAtIdFound) : null,
      startOffset,
      nextStart,
      missingFields: missing,
      oldestPublishedAt: dates[0] ?? null,
      newestPublishedAt: dates[dates.length - 1] ?? null,
      notes,
    },
  }
}

/** Fetch a Threads profile's posts via the official Threads API. */
export async function fetchThreadsUserHistory(
  accessToken: string,
  providerAccountId: string,
  options: { maxPages?: number; pageSize?: number; stopAtId?: string } = {},
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 200
  const pageSize = options.pageSize ?? 100
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let truncated = false
  let paginationComplete = true
  let after: string | undefined

  while (pages < maxPages) {
    const res = await http.get(`https://graph.threads.net/v1.0/${encodeURIComponent(providerAccountId)}/threads`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        fields: 'id,text,timestamp,media_type,permalink,media_url,is_quote_status',
        limit: pageSize,
        ...(after ? { after } : {}),
      },
      timeout: 20_000,
      maxRedirects: 0,
    })
    pages += 1
    const data = res.data as {
      data?: Array<Record<string, unknown>>
      paging?: { cursors?: { after?: string }; next?: string }
    } | null
    const rows = Array.isArray(data?.data) ? data!.data! : []
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const caption = typeof row.text === 'string' ? row.text : null
      const publishedAt = isoFromProviderTimestamp(row.timestamp)
      const url = typeof row.permalink === 'string' && row.permalink.startsWith('https://') ? row.permalink : null
      const mediaType = typeof row.media_type === 'string' ? row.media_type : null
      const mediaUrl = typeof row.media_url === 'string' && row.media_url ? row.media_url : null
      const mediaIds = mediaUrl ? [mediaUrl] : []
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({ providerPublicationId: id, caption, publishedAt, url, mediaIds, mediaType: mediaType ?? (mediaIds.length ? 'media' : 'text') })
    }
    if (stopAtId && rows.some(row => typeof row.id === 'string' && row.id === stopAtId)) {
      stopAtIdFound = true
      break
    }
    const nextAfter = data?.paging?.cursors?.after
    const hasNext = Boolean(data?.paging?.next && nextAfter)
    if (rows.length === 0 || !hasNext || !nextAfter) break
    if (pages >= maxPages) { truncated = true; paginationComplete = false; break }
    after = nextAfter
  }

  const dates = items.map(i => i.publishedAt).filter((v): v is string => Boolean(v)).sort()
  const incremental = Boolean(stopAtId)
  const notes = truncated ? ['pagination_cap_reached'] : []
  if (incremental) notes.push(stopAtIdFound ? 'incremental_stop_at_known_id' : 'incremental_stop_id_not_reached')
  return {
    items,
    coverage: {
      platform: 'threads',
      pages,
      retrieved: items.length,
      pageSize,
      truncated,
      paginationComplete,
      incremental,
      stopAtIdFound,
      incrementalComplete: incremental ? Boolean(stopAtIdFound) : null,
      startOffset: 0,
      nextStart: null,
      missingFields: missing,
      oldestPublishedAt: dates[0] ?? null,
      newestPublishedAt: dates[dates.length - 1] ?? null,
      notes,
    },
  }
}

function providerFailure(error: unknown): InternalApiResponse {
  const e = error as { response?: { status?: number; headers?: Record<string, string>; data?: unknown }; code?: string }
  const status = e?.response?.status
  if (status === 429) {
    return response(429, { ok: false, error: 'provider_rate_limited', definitive: true, retryAfter: e.response?.headers?.['retry-after'] ?? null })
  }
  if (status === 401 || status === 403) {
    return response(403, { ok: false, error: 'provider_permission_denied', definitive: true, providerStatus: status })
  }
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const raw = e.response?.data as Record<string, unknown> | undefined
    const nested = (raw?.error && typeof raw.error === 'object' ? raw.error as Record<string, unknown> : undefined)
    const message = String(raw?.message ?? nested?.message ?? raw?.error_description ?? '').replace(/\s+/g, ' ').slice(0, 200)
    return response(422, { ok: false, error: 'provider_request_rejected', definitive: true, providerStatus: status, ...(message ? { providerDetail: message } : {}) })
  }
  return response(502, { ok: false, error: 'provider_unavailable', definitive: true })
}

export async function handleInternalHistory(
  rawBody: unknown,
  authorization: string | null | undefined,
  overrides: InternalHistoryDeps = {},
): Promise<InternalApiResponse> {
  const env = overrides.env ?? process.env
  const nowMs = (overrides.now ?? Date.now)()
  const logError = overrides.logError ?? ((message: string, error: unknown) => console.error(`${message}: ${String(error)}`))
  const authFailure = authorizeService(authorization, env)
  if (authFailure) return authFailure

  const parsed = HistoryRequestSchema.safeParse(rawBody)
  if (!parsed.success) return response(400, { ok: false, error: 'invalid_request', definitive: true })
  const { brandId, platform, postifyAccountId, providerAccountId, maxPages, stopAtId, startOffset } = parsed.data

  const brandsResult = loadInternalBrands(env)
  if (!brandsResult.ok) return response(503, { ok: false, error: brandsResult.error, definitive: true })
  const brand = brandsResult.brands[brandId]
  if (!brand) return response(403, { ok: false, error: 'brand_not_authorized', definitive: true })
  if (!brand.platforms.includes(platform)) return response(403, { ok: false, error: 'platform_not_authorized', definitive: true })
  const allowedAccount = brand.accounts.find(account =>
    account.postifyAccountId === postifyAccountId && account.providerAccountId === providerAccountId,
  )
  if (!allowedAccount) return response(403, { ok: false, error: 'destination_not_authorized', definitive: true })

  const findOwnerByEmail = overrides.findOwnerByEmail ?? defaultFindOwnerByEmail
  const findAccountById = overrides.findAccountById ?? defaultFindAccountById
  const owner = await findOwnerByEmail(brand.ownerEmail)
  if (!owner) return response(403, { ok: false, error: 'owner_not_found', definitive: true })
  const account = await findAccountById(postifyAccountId)
  if (!account || account.userId !== owner.id || !account.isActive ||
      account.platform.toUpperCase() !== platform.toUpperCase() || account.externalId !== providerAccountId) {
    return response(403, { ok: false, error: 'destination_mismatch', definitive: true })
  }
  if (account.tokenExpiry && new Date(account.tokenExpiry).getTime() <= nowMs) {
    return response(401, { ok: false, error: 'provider_token_expired', definitive: true })
  }

  let accessToken: string
  try {
    accessToken = decryptSecret(account.accessToken)
  } catch {
    return response(503, { ok: false, error: 'provider_credentials_unreadable', definitive: true })
  }

  try {
    const opts = { ...(maxPages ? { maxPages } : {}), ...(stopAtId ? { stopAtId } : {}), ...(typeof startOffset === 'number' ? { startOffset } : {}) }
    const result = platform === 'linkedin'
      ? await (overrides.fetchLinkedInHistory ?? fetchLinkedInOrganizationHistory)(accessToken, providerAccountId, opts)
      : platform === 'threads'
        ? await (overrides.fetchThreadsHistory ?? fetchThreadsUserHistory)(accessToken, providerAccountId, opts)
        : await (overrides.fetchTelegramHistory ?? fetchTelegramChannelHistory)({
            account: { ...account, platform: account.platform },
            botToken: accessToken,
            providerAccountId,
            options: opts,
            env,
            now: () => nowMs,
          })
    return response(200, {
      ok: true,
      brandId,
      platform,
      postifyAccountId,
      providerAccountId,
      accountName: account.name,
      accountHandle: account.handle,
      retrievedAt: new Date(nowMs).toISOString(),
      items: result.items,
      coverage: {
        ...result.coverage,
        permissionsStatus: 'read_ok',
        fetchedAt: new Date(nowMs).toISOString(),
      },
    })
  } catch (error) {
    logError('internal_history_failed', error)
    return providerFailure(error)
  }
}
