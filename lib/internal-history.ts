import { z } from 'zod'
import { constantTimeEquals, extractBearer } from './cron-auth'
import { prisma } from './prisma'
import { decryptSecret } from './secrets'
import { http } from './oauth/http'
import { linkedInApiVersion } from './oauth/linkedin'
import { loadInternalBrands, type InternalAccountRow, type InternalApiResponse } from './internal-publish'
import { fetchTelegramChannelHistory, type TelegramHistoryInput } from './telegram-tracking'
import { blueskyPostUrl } from './oauth/bluesky'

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
  platform: z.enum(['linkedin', 'threads', 'telegram', 'facebook', 'instagram', 'bluesky', 'tumblr', 'pinterest']),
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

type HistoryAccountRow = InternalAccountRow & {
  userId: string
  accessToken: string
  refreshToken: string | null
  pageId?: string | null
  pageToken?: string | null
}

export type InternalHistoryDeps = {
  env?: Env
  now?: () => number
  findOwnerByEmail?: (email: string) => Promise<{ id: string } | null>
  findAccountById?: (id: string) => Promise<HistoryAccountRow | null>
  fetchLinkedInHistory?: (accessToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }) => Promise<ProviderHistoryResult>
  fetchThreadsHistory?: (accessToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }) => Promise<ProviderHistoryResult>
  fetchTelegramHistory?: (input: TelegramHistoryInput) => Promise<ProviderHistoryResult>
  fetchFacebookHistory?: (pageToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }, env?: Env) => Promise<ProviderHistoryResult>
  fetchInstagramHistory?: (pageToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }, env?: Env) => Promise<ProviderHistoryResult>
  fetchBlueskyHistory?: (handle: string | null, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }, env?: Env) => Promise<ProviderHistoryResult>
  fetchTumblrHistory?: (accessToken: string, tokenSecret: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string; startOffset?: number }, env?: Env) => Promise<ProviderHistoryResult>
  fetchPinterestHistory?: (accessToken: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string }, env?: Env) => Promise<ProviderHistoryResult>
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
      pageId: true,
      pageToken: true,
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

function metaGraphBase(env: Env = {}): string {
  const origin = (env.META_GRAPH_ORIGIN || process.env.META_GRAPH_ORIGIN || 'https://graph.facebook.com').replace(/\/+$/, '')
  const version = env.META_GRAPH_VERSION || process.env.META_GRAPH_VERSION || 'v23.0'
  return `${origin}/${version}`
}

function cursorHistoryResult(params: {
  platform: string
  items: HistoryItem[]
  pages: number
  pageSize: number
  truncated: boolean
  paginationComplete: boolean
  incremental: boolean
  stopAtIdFound: boolean | null
  missingFields: { caption: number; publishedAt: number; url: number; media: number }
}): ProviderHistoryResult {
  const dates = params.items.map(i => i.publishedAt).filter((v): v is string => Boolean(v)).sort()
  const notes = params.truncated ? ['pagination_cap_reached'] : []
  if (params.incremental) notes.push(params.stopAtIdFound ? 'incremental_stop_at_known_id' : 'incremental_stop_id_not_reached')
  return {
    items: params.items,
    coverage: {
      platform: params.platform,
      pages: params.pages,
      retrieved: params.items.length,
      pageSize: params.pageSize,
      truncated: params.truncated,
      paginationComplete: params.paginationComplete,
      incremental: params.incremental,
      stopAtIdFound: params.stopAtIdFound,
      incrementalComplete: params.incremental ? Boolean(params.stopAtIdFound) : null,
      startOffset: 0,
      nextStart: null,
      missingFields: params.missingFields,
      oldestPublishedAt: dates[0] ?? null,
      newestPublishedAt: dates[dates.length - 1] ?? null,
      notes,
    },
  }
}

/** Fetch a Facebook Page's published posts via Graph API with cursor pagination. */
export async function fetchFacebookPageHistory(
  pageToken: string,
  providerAccountId: string,
  options: { maxPages?: number; stopAtId?: string; startOffset?: number } = {},
  env: Env = process.env,
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 100
  const pageSize = 100
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let truncated = false
  let paginationComplete = true
  let after: string | undefined
  const base = metaGraphBase(env)

  while (pages < maxPages) {
    const res = await http.get(`${base}/${encodeURIComponent(providerAccountId)}/posts`, {
      headers: { Authorization: `Bearer ${pageToken}` },
      params: {
        fields: 'id,message,created_time,permalink_url,full_picture,attachments{type,media_type,url}',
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
      const caption = typeof row.message === 'string' ? row.message : null
      const publishedAt = isoFromProviderTimestamp(row.created_time)
      const url = typeof row.permalink_url === 'string' && row.permalink_url.startsWith('https://') ? row.permalink_url : null
      const mediaIds = typeof row.full_picture === 'string' && row.full_picture ? [row.full_picture] : []
      const attachments = row.attachments as { data?: Array<Record<string, unknown>> } | undefined
      const attachmentType = attachments?.data?.[0]?.media_type ?? attachments?.data?.[0]?.type
      const mediaType = typeof attachmentType === 'string' ? attachmentType : (mediaIds.length ? 'image' : 'text')
      const linkUrls = new Set<string>()
      for (const attachment of attachments?.data ?? []) {
        if (typeof attachment.url === 'string' && /^https?:\/\//i.test(attachment.url)) linkUrls.add(attachment.url)
      }
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({
        providerPublicationId: id, caption, publishedAt, url, mediaIds, mediaType,
        ...(linkUrls.size ? { links: [...linkUrls] } : {}),
      })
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
  return cursorHistoryResult({
    platform: 'facebook', items, pages, pageSize, truncated, paginationComplete,
    incremental: Boolean(stopAtId), stopAtIdFound, missingFields: missing,
  })
}

/** Fetch an Instagram professional account's media via the Page-linked Graph API. */
export async function fetchInstagramUserHistory(
  pageToken: string,
  providerAccountId: string,
  options: { maxPages?: number; stopAtId?: string; startOffset?: number } = {},
  env: Env = process.env,
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 100
  const pageSize = 100
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let truncated = false
  let paginationComplete = true
  let after: string | undefined
  const base = metaGraphBase(env)

  while (pages < maxPages) {
    const res = await http.get(`${base}/${encodeURIComponent(providerAccountId)}/media`, {
      headers: { Authorization: `Bearer ${pageToken}` },
      params: {
        fields: 'id,caption,permalink,timestamp,media_type,media_url,thumbnail_url',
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
      const caption = typeof row.caption === 'string' ? row.caption : null
      const publishedAt = isoFromProviderTimestamp(row.timestamp)
      const url = typeof row.permalink === 'string' && row.permalink.startsWith('https://') ? row.permalink : null
      const mediaUrl = typeof row.media_url === 'string' && row.media_url ? row.media_url : null
      const thumbUrl = typeof row.thumbnail_url === 'string' && row.thumbnail_url ? row.thumbnail_url : null
      const mediaIds = [mediaUrl, thumbUrl].filter((value): value is string => Boolean(value))
      const mediaType = typeof row.media_type === 'string' ? row.media_type : (mediaIds.length ? 'media' : 'text')
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({ providerPublicationId: id, caption, publishedAt, url, mediaIds: [...new Set(mediaIds)], mediaType })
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
  return cursorHistoryResult({
    platform: 'instagram', items, pages, pageSize, truncated, paginationComplete,
    incremental: Boolean(stopAtId), stopAtIdFound, missingFields: missing,
  })
}

function blueskyEmbedMedia(embed: unknown): { mediaIds: string[]; mediaType: string | null } {
  const ids = new Set<string>()
  let mediaType: string | null = null
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 4) return
    const record = node as Record<string, unknown>
    if (Array.isArray(record.images)) {
      for (const image of record.images) {
        if (!image || typeof image !== 'object') continue
        const img = image as Record<string, unknown>
        const ref = typeof img.fullsize === 'string' ? img.fullsize
          : typeof img.thumb === 'string' ? img.thumb
            : (img.image as Record<string, unknown> | undefined)?.ref
        const value = typeof ref === 'string' ? ref : (ref && typeof ref === 'object' ? (ref as { $link?: unknown }).$link : null)
        if (typeof value === 'string' && value) {
          ids.add(value)
          if (!mediaType) mediaType = 'image'
        }
      }
    }
    const videoRef = record.playlist ?? record.thumbnail
    if (typeof videoRef === 'string' && videoRef) {
      ids.add(videoRef)
      if (!mediaType) mediaType = 'video'
    }
    if (record.video && typeof record.video === 'object') {
      if (!mediaType) mediaType = 'video'
      const video = record.video as Record<string, unknown>
      const ref = typeof video.playlist === 'string' ? video.playlist : typeof video.thumbnail === 'string' ? video.thumbnail : null
      if (ref) ids.add(ref)
    }
    if (record.media && typeof record.media === 'object') walk(record.media, depth + 1)
  }
  walk(embed, 0)
  return { mediaIds: [...ids].slice(0, 4), mediaType: mediaType ?? (ids.size ? 'media' : null) }
}

/** Read an account's authored posts from the public Bluesky AppView (no credential needed). */
export async function fetchBlueskyAuthorHistory(
  handle: string | null,
  providerAccountId: string,
  options: { maxPages?: number; stopAtId?: string; startOffset?: number } = {},
  env: Env = process.env,
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 100
  const pageSize = 100
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let truncated = false
  let paginationComplete = true
  let cursor: string | undefined
  const origin = (env.BLUESKY_APPVIEW_ORIGIN || process.env.BLUESKY_APPVIEW_ORIGIN || 'https://public.api.bsky.app').replace(/\/+$/, '')

  while (pages < maxPages) {
    const res = await http.get(`${origin}/xrpc/app.bsky.feed.getAuthorFeed`, {
      params: {
        actor: providerAccountId,
        limit: pageSize,
        filter: 'posts_no_replies',
        ...(cursor ? { cursor } : {}),
      },
      timeout: 20_000,
      maxRedirects: 0,
    })
    pages += 1
    const data = res.data as { feed?: Array<Record<string, unknown>>; cursor?: string } | null
    const rows = Array.isArray(data?.feed) ? data!.feed! : []
    for (const entry of rows) {
      if (entry.reason) continue // repost, not authored by this account
      const post = entry.post as Record<string, unknown> | undefined
      const author = post?.author as Record<string, unknown> | undefined
      const record = post?.record as Record<string, unknown> | undefined
      const uri = typeof post?.uri === 'string' ? post.uri : ''
      if (!uri || !/^at:\/\//.test(uri) || seen.has(uri)) continue
      if (author?.did && String(author.did) !== providerAccountId) continue
      if (record?.reply) continue // replies are not top-level publications
      seen.add(uri)
      const caption = typeof record?.text === 'string' ? record.text : null
      const publishedAt = isoFromProviderTimestamp(record?.createdAt ?? post?.indexedAt)
      const authorHandle = typeof author?.handle === 'string' ? author.handle : null
      const url = blueskyPostUrl(uri, handle || authorHandle)
      const { mediaIds, mediaType } = blueskyEmbedMedia(post?.embed ?? record?.embed)
      const linkUrls = new Set<string>()
      const facets = record?.facets
      if (Array.isArray(facets)) {
        for (const facet of facets) {
          const features = (facet as { features?: unknown })?.features
          if (!Array.isArray(features)) continue
          for (const feature of features) {
            const uriValue = (feature as { uri?: unknown })?.uri
            if (typeof uriValue === 'string' && /^https?:\/\//i.test(uriValue)) linkUrls.add(uriValue)
          }
        }
      }
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({
        providerPublicationId: uri, caption, publishedAt, url,
        mediaIds, mediaType: mediaType ?? (mediaIds.length ? 'media' : 'text'),
        ...(linkUrls.size ? { links: [...linkUrls] } : {}),
      })
    }
    if (stopAtId && rows.some(entry => {
      const post = entry.post as Record<string, unknown> | undefined
      return typeof post?.uri === 'string' && post.uri === stopAtId
    })) {
      stopAtIdFound = true
      break
    }
    const nextCursor = typeof data?.cursor === 'string' && data.cursor ? data.cursor : undefined
    if (rows.length === 0 || !nextCursor) break
    if (pages >= maxPages) { truncated = true; paginationComplete = false; break }
    cursor = nextCursor
  }
  return cursorHistoryResult({
    platform: 'bluesky', items, pages, pageSize, truncated, paginationComplete,
    incremental: Boolean(stopAtId), stopAtIdFound, missingFields: missing,
  })
}

export type TumblrClientLike = {
  blogPosts(
    blogIdentifier: string,
    params: { limit?: number; offset?: number; filter?: 'text' | 'raw' },
    callback: (err: unknown, data: unknown) => void,
  ): void
}

function callbackPromise<T>(invoke: (cb: (err: unknown, data: unknown) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    invoke((err, data) => {
      if (err) reject(err)
      else resolve(data as T)
    })
  })
}

function tumblrPostMedia(post: Record<string, unknown>): { mediaIds: string[]; mediaType: string | null } {
  const ids = new Set<string>()
  const push = (value: unknown) => {
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) ids.add(value)
  }
  if (Array.isArray(post.photos)) {
    for (const photo of post.photos) {
      const sizes = (photo as { alt_sizes?: Array<{ url?: unknown }> })?.alt_sizes
      if (Array.isArray(sizes)) for (const size of sizes) push(size?.url)
      else push((photo as { original_size?: { url?: unknown } })?.original_size?.url)
    }
  }
  if (Array.isArray(post.content)) {
    for (const block of post.content) {
      const record = block as Record<string, unknown>
      if (Array.isArray(record.media)) {
        for (const medium of record.media) push((medium as { url?: unknown })?.url)
      }
      push(record.url)
    }
  }
  const type = typeof post.type === 'string' ? post.type : null
  return {
    mediaIds: [...ids].slice(0, 10),
    mediaType: type ?? (ids.size ? 'media' : 'text'),
  }
}

/** Read a Tumblr blog's published posts using the stored OAuth 1.0a credentials. */
export async function fetchTumblrBlogHistory(
  accessToken: string,
  tokenSecret: string,
  providerAccountId: string,
  options: { maxPages?: number; stopAtId?: string; startOffset?: number } = {},
  env: Env = process.env,
  clientFactory?: (params: { consumerKey: string; consumerSecret: string; token: string; tokenSecret: string }) => TumblrClientLike,
): Promise<ProviderHistoryResult> {
  const consumerKey = env.TUMBLR_CONSUMER_KEY?.trim()
  const consumerSecret = env.TUMBLR_CONSUMER_SECRET?.trim()
  if (!consumerKey || !consumerSecret) throw new Error('tumblr_consumer_credentials_not_configured')
  if (!accessToken || !tokenSecret) throw new Error('tumblr_oauth_tokens_missing')
  let client: TumblrClientLike
  if (clientFactory) {
    client = clientFactory({ consumerKey, consumerSecret, token: accessToken, tokenSecret })
  } else {
    const { createClient } = await import('tumblr.js')
    client = createClient({
      consumer_key: consumerKey,
      consumer_secret: consumerSecret,
      token: accessToken,
      token_secret: tokenSecret,
    }) as unknown as TumblrClientLike
  }
  const maxPages = options.maxPages ?? 100
  const pageSize = 20
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let offset = 0
  let truncated = false
  let paginationComplete = true

  while (pages < maxPages) {
    const raw = await callbackPromise<unknown>(cb => client.blogPosts(providerAccountId, { limit: pageSize, offset }, cb))
    pages += 1
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const response = record.response && typeof record.response === 'object'
      ? record.response as Record<string, unknown>
      : record
    const rows = Array.isArray(response.posts) ? response.posts as Array<Record<string, unknown>> : []
    for (const post of rows) {
      const rawId = post.id_string ?? post.id
      if (typeof rawId !== 'string' && typeof rawId !== 'number') continue
      const id = String(rawId)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const summary = typeof post.summary === 'string' && post.summary.trim() ? post.summary : null
      const body = typeof post.body === 'string' && post.body.trim() ? post.body : null
      const title = typeof post.title === 'string' && post.title.trim() ? post.title : null
      const caption = summary ?? body ?? title
      const publishedAt = typeof post.timestamp === 'number' && post.timestamp > 0
        ? new Date(post.timestamp * 1000).toISOString()
        : isoFromProviderTimestamp(post.date)
      const url = typeof post.post_url === 'string' && post.post_url.startsWith('https://') ? post.post_url : null
      const { mediaIds, mediaType } = tumblrPostMedia(post)
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (!url) missing.url += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({ providerPublicationId: id, caption, publishedAt, url, mediaIds, mediaType })
    }
    if (stopAtId && rows.some(post => String(post.id_string ?? post.id ?? '') === stopAtId)) {
      stopAtIdFound = true
      break
    }
    const totalPosts = typeof response.total_posts === 'number' ? response.total_posts : null
    if (rows.length === 0) break
    offset += rows.length
    if (rows.length < pageSize) break
    if (totalPosts !== null && offset >= totalPosts) break
    if (pages >= maxPages) { truncated = true; paginationComplete = false; break }
  }
  return cursorHistoryResult({
    platform: 'tumblr', items, pages, pageSize, truncated, paginationComplete,
    incremental: Boolean(stopAtId), stopAtIdFound, missingFields: missing,
  })
}

function pinterestPinMedia(pin: Record<string, unknown>): { mediaIds: string[]; mediaType: string | null } {
  const ids = new Set<string>()
  const media = pin.media
  if (media && typeof media === 'object') {
    const record = media as Record<string, unknown>
    const images = record.images
    if (images && typeof images === 'object') {
      for (const image of Object.values(images as Record<string, unknown>)) {
        const url = image && typeof image === 'object' ? (image as { url?: unknown }).url : null
        if (typeof url === 'string' && /^https:\/\//i.test(url)) ids.add(url)
      }
    }
  }
  const mediaType = media && typeof media === 'object' && typeof (media as Record<string, unknown>).media_type === 'string'
    ? String((media as Record<string, unknown>).media_type).toLowerCase()
    : (ids.size ? 'image' : null)
  return { mediaIds: [...ids].slice(0, 4), mediaType }
}

/** Read a Pinterest board's Pins via the official v5 API. */
export async function fetchPinterestBoardHistory(
  accessToken: string,
  providerAccountId: string,
  options: { maxPages?: number; stopAtId?: string } = {},
  env: Env = process.env,
): Promise<ProviderHistoryResult> {
  const maxPages = options.maxPages ?? 100
  const pageSize = 100
  const stopAtId = options.stopAtId
  let stopAtIdFound = stopAtId ? false : null
  const items: HistoryItem[] = []
  const seen = new Set<string>()
  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  let pages = 0
  let truncated = false
  let paginationComplete = true
  let bookmark: string | undefined
  const origin = (env.PINTEREST_API_ORIGIN || process.env.PINTEREST_API_ORIGIN || 'https://api.pinterest.com/v5').replace(/\/+$/, '')

  while (pages < maxPages) {
    const res = await http.get(`${origin}/boards/${encodeURIComponent(providerAccountId)}/pins`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { page_size: pageSize, ...(bookmark ? { bookmark } : {}) },
      timeout: 20_000,
      maxRedirects: 0,
    })
    pages += 1
    const data = res.data as { items?: Array<Record<string, unknown>>; bookmark?: string | null } | null
    const rows = Array.isArray(data?.items) ? data!.items! : []
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : null
      const description = typeof row.description === 'string' && row.description.trim() ? row.description.trim() : null
      // Postify publishes the full approved caption as the Pin description.
      const caption = description ?? title
      const publishedAt = isoFromProviderTimestamp(row.created_at)
      const url = `https://www.pinterest.com/pin/${encodeURIComponent(id)}/`
      const link = typeof row.link === 'string' && /^https?:\/\//i.test(row.link) ? row.link : null
      const { mediaIds, mediaType } = pinterestPinMedia(row)
      if (!caption) missing.caption += 1
      if (!publishedAt) missing.publishedAt += 1
      if (mediaIds.length === 0) missing.media += 1
      items.push({
        providerPublicationId: id, caption, publishedAt, url, mediaIds,
        mediaType: mediaType ?? (mediaIds.length ? 'image' : 'text'),
        ...(link ? { links: [link] } : {}),
      })
    }
    if (stopAtId && rows.some(row => String(row.id ?? '') === stopAtId)) {
      stopAtIdFound = true
      break
    }
    const nextBookmark = typeof data?.bookmark === 'string' && data.bookmark ? data.bookmark : undefined
    if (rows.length === 0 || !nextBookmark) break
    if (pages >= maxPages) { truncated = true; paginationComplete = false; break }
    bookmark = nextBookmark
  }

  return cursorHistoryResult({
    platform: 'pinterest', items, pages, pageSize, truncated, paginationComplete,
    incremental: Boolean(stopAtId), stopAtIdFound, missingFields: missing,
  })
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
  // Bluesky history is read from the public AppView and does not need the
  // short-lived access JWT; publishing refreshes it just-in-time separately.
  if (platform !== 'bluesky' && account.tokenExpiry && new Date(account.tokenExpiry).getTime() <= nowMs) {
    return response(401, { ok: false, error: 'provider_token_expired', definitive: true })
  }

  let accessToken: string
  try {
    accessToken = decryptSecret(account.accessToken)
  } catch {
    return response(503, { ok: false, error: 'provider_credentials_unreadable', definitive: true })
  }
  let pageToken = accessToken
  if ((platform === 'facebook' || platform === 'instagram') && account.pageToken) {
    try {
      pageToken = decryptSecret(account.pageToken)
    } catch {
      return response(503, { ok: false, error: 'provider_credentials_unreadable', definitive: true })
    }
  }
  let tumblrTokenSecret = ''
  if (platform === 'tumblr') {
    try {
      tumblrTokenSecret = decryptSecret(account.refreshToken ?? '')
    } catch {
      return response(503, { ok: false, error: 'provider_credentials_unreadable', definitive: true })
    }
    if (!tumblrTokenSecret) return response(503, { ok: false, error: 'provider_credentials_unreadable', definitive: true })
  }

  try {
    const opts = { ...(maxPages ? { maxPages } : {}), ...(stopAtId ? { stopAtId } : {}), ...(typeof startOffset === 'number' ? { startOffset } : {}) }
    let result: ProviderHistoryResult
    if (platform === 'linkedin') {
      result = await (overrides.fetchLinkedInHistory ?? fetchLinkedInOrganizationHistory)(accessToken, providerAccountId, opts)
    } else if (platform === 'threads') {
      result = await (overrides.fetchThreadsHistory ?? fetchThreadsUserHistory)(accessToken, providerAccountId, opts)
    } else if (platform === 'telegram') {
      result = await (overrides.fetchTelegramHistory ?? fetchTelegramChannelHistory)({
        account: { ...account, platform: account.platform },
        botToken: accessToken,
        providerAccountId,
        options: opts,
        env,
        now: () => nowMs,
      })
    } else if (platform === 'facebook') {
      result = await (overrides.fetchFacebookHistory ?? fetchFacebookPageHistory)(pageToken, providerAccountId, opts, env)
    } else if (platform === 'instagram') {
      result = await (overrides.fetchInstagramHistory ?? fetchInstagramUserHistory)(pageToken, providerAccountId, opts, env)
    } else if (platform === 'bluesky') {
      result = await (overrides.fetchBlueskyHistory ?? fetchBlueskyAuthorHistory)(account.handle, providerAccountId, opts, env)
    } else if (platform === 'pinterest') {
      result = await (overrides.fetchPinterestHistory ?? fetchPinterestBoardHistory)(accessToken, providerAccountId, opts, env)
    } else {
      result = await (overrides.fetchTumblrHistory ?? fetchTumblrBlogHistory)(accessToken, tumblrTokenSecret, providerAccountId, opts, env)
    }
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
