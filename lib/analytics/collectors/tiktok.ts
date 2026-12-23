import { decryptSecret } from '../../secrets'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { effectiveScopesForAccount, PROVIDER_CAPABILITIES } from '../providers'
import { AnalyticsProviderError, type CollectorCollectionResult, type NormalizedAccountSnapshot, type NormalizedContentMetric, type NormalizedContentRecord, type ProviderAnalyticsKey } from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

interface TikTokEnvelope<T> {
  data?: T
  error?: { code?: string; message?: string; log_id?: string }
}

interface TikTokUserInfoData {
  user?: {
    open_id?: string
    union_id?: string
    avatar_url?: string
    display_name?: string
    username?: string
    follower_count?: number
    following_count?: number
    likes_count?: number
    video_count?: number
  }
}

interface TikTokVideo {
  id?: string
  title?: string
  video_description?: string
  create_time?: number
  share_url?: string
  cover_image_url?: string
  duration?: number
  height?: number
  width?: number
  like_count?: number
  comment_count?: number
  share_count?: number
  view_count?: number
}

interface TikTokVideoListData {
  videos?: TikTokVideo[]
  cursor?: number
  has_more?: boolean
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function tiktokOrigin(env: Record<string, string | undefined>): string {
  return (env.ANALYTICS_TIKTOK_ORIGIN || env.TIKTOK_API_ORIGIN || 'https://open.tiktokapis.com').replace(/\/+$/, '')
}

function checkTikTokError(payload: TikTokEnvelope<unknown>, httpStatus: number): void {
  const code = payload?.error?.code
  if (!code || code === 'ok') return
  const message = String(payload.error?.message || code)
  const lower = code.toLowerCase()
  if (lower.includes('rate_limit')) {
    throw new AnalyticsProviderError(`TikTok rate limit: ${message}`, { status: 429, code, retryAfterMs: 60_000 })
  }
  if (lower.includes('scope') || lower.includes('access') || lower.includes('token') || httpStatus === 401 || httpStatus === 403) {
    throw new AnalyticsProviderError(`TikTok authorization/scope error: ${message}`, { status: httpStatus === 200 ? 403 : httpStatus, code, definitive: true })
  }
  throw new AnalyticsProviderError(`TikTok API error: ${message}`, { status: httpStatus >= 400 ? httpStatus : 400, code, definitive: true })
}

async function fetchTikTok(context: CollectorContext): Promise<CollectorCollectionResult | {
  skipped: true
  reasonCode: string
  reasonMessage: string
  httpRequests: number
}> {
  const env = envOf(context)
  const capability = PROVIDER_CAPABILITIES.TIKTOK
  const effectiveScopes = effectiveScopesForAccount('TIKTOK', context.account)
  const missingScopes = capability.requiredScopes.filter(scope => !effectiveScopes.includes(scope))
  if (missingScopes.length > 0) {
    return {
      skipped: true,
      reasonCode: `missing_scope:${missingScopes.join(',')}`,
      reasonMessage: `TikTok analytics requires ${missingScopes.join(', ')}; no request was made.`,
      httpRequests: 0,
    }
  }
  const token = decryptSecret(context.account.accessToken)
  const origin = tiktokOrigin(env)
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }
  const now = context.now ?? new Date()
  const snapshotDate = now.toISOString().slice(0, 10)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  let httpRequests = 0

  async function request<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    httpRequests++
    const response = await analyticsFetchJson<TikTokEnvelope<T>>(`${origin}${path}`, {
      provider: 'TikTok',
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      fetchImpl: context.fetchImpl,
      timeoutMs: 20_000,
    })
    checkTikTokError(response.data as TikTokEnvelope<unknown>, response.status)
    if (!response.data?.data) {
      throw new AnalyticsProviderError('TikTok returned no data envelope', { status: 502, code: 'tiktok_empty_response' })
    }
    return response.data.data
  }

  const userFields = 'open_id,display_name,username,avatar_url,follower_count,following_count,likes_count,video_count'
  const userData = await request<TikTokUserInfoData>(`/v2/user/info/?fields=${encodeURIComponent(userFields)}`, 'GET')
  const user = userData.user
  const storedOpenId = context.account.externalId?.trim()
  if (storedOpenId && user?.open_id && String(user.open_id) !== storedOpenId) {
    throw new AnalyticsProviderError('TikTok identity mismatch: token user open_id differs from stored account.', {
      status: 409,
      code: 'identity_mismatch',
      definitive: true,
    })
  }
  const follower = mapProviderMetric('TIKTOK', 'user.follower_count', user?.follower_count)
  if (follower) accountSnapshots.push({ ...follower, snapshotDate, capturedAt: now.toISOString() })

  const maxPages = envPositiveInt(env, 'ANALYTICS_TIKTOK_MAX_PAGES', context.mode === 'BACKFILL' ? 5 : 1, 20)
  const maxVideos = envPositiveInt(env, 'ANALYTICS_TIKTOK_MAX_VIDEOS', 100, 500)
  const fields = 'id,title,video_description,create_time,share_url,cover_image_url,duration,height,width,like_count,comment_count,share_count,view_count'
  let cursor: number | undefined
  if (context.mode === 'BACKFILL' && context.cursor) {
    const parsed = Number(context.cursor)
    if (Number.isFinite(parsed) && parsed > 0) cursor = Math.floor(parsed)
  }
  let cursorAfter: string | null = null
  const discovered = new Set<string>()
  for (let page = 0; page < maxPages; page++) {
    if (discovered.size >= maxVideos) break
    const body = { max_count: 20, ...(cursor ? { cursor } : {}) }
    const data = await request<TikTokVideoListData>(
      `/v2/video/list/?fields=${encodeURIComponent(fields)}`,
      'POST',
      body,
    )
    const videos = Array.isArray(data.videos) ? data.videos : []
    for (const video of videos) {
      const id = video.id ? String(video.id) : ''
      if (!id || discovered.has(id)) continue
      discovered.add(id)
      const publishedAt = typeof video.create_time === 'number' && Number.isFinite(video.create_time) && video.create_time > 0
        ? new Date(video.create_time * 1000).toISOString()
        : null
      const username = user?.username ? String(user.username) : context.account.handle?.replace(/^@/, '')
      content.push({
        providerContentId: id,
        providerUrl: typeof video.share_url === 'string' && video.share_url
          ? video.share_url
          : (username ? `https://www.tiktok.com/@${encodeURIComponent(username)}/video/${encodeURIComponent(id)}` : null),
        caption: (typeof video.title === 'string' && video.title) || (typeof video.video_description === 'string' ? video.video_description : null),
        mediaType: 'video',
        publishedAt,
        source: 'HISTORICAL',
        metadata: { duration: video.duration ?? null, width: video.width ?? null, height: video.height ?? null },
      })
      const stats: Array<[string, unknown]> = [
        ['like_count', video.like_count],
        ['comment_count', video.comment_count],
        ['share_count', video.share_count],
        ['view_count', video.view_count],
      ]
      for (const [field, value] of stats) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        const mapped = mapProviderMetric('TIKTOK', `video.${field}`, value)
        if (!mapped) continue
        contentMetrics.push({
          ...mapped,
          providerContentId: id,
          snapshotDate,
          metadata: { ...(mapped.metadata ?? {}), metricScope: 'lifetime' },
        })
      }
      if (discovered.size >= maxVideos) break
    }
    const nextCursor = typeof data.cursor === 'number' && Number.isFinite(data.cursor) ? data.cursor : null
    if (data.has_more === true && nextCursor !== null && nextCursor > 0) {
      cursor = nextCursor
      cursorAfter = String(nextCursor)
    } else {
      cursorAfter = null
      break
    }
    if (videos.length === 0) break
  }

  return {
    accountSnapshots,
    dailyMetrics: [],
    content,
    contentMetrics,
    ...(context.mode === 'BACKFILL' ? { cursorAfter } : {}),
    httpRequests,
    warnings: [],
    metadata: {
      openId: user?.open_id ?? storedOpenId,
      username: user?.username ?? null,
      collectedAt: snapshotDate,
      videosDiscovered: content.length,
      noTimeSeries: true,
    },
  }
}

export const tiktokCollector: AnalyticsCollector = {
  id: 'tiktok',
  providerKey: 'TIKTOK' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchTikTok(context)
  },
}
