import { decryptSecret } from '../../secrets'
import { DAY_MS, dateAtUtcMidnight, isValidIsoDate, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { normalizeScopes, PROVIDER_CAPABILITIES } from '../providers'
import type {
  CollectorCollectionResult,
  NormalizedAccountSnapshot,
  NormalizedContentMetric,
  NormalizedContentRecord,
  NormalizedDailyMetric,
  ProviderAnalyticsKey,
} from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

const LEGACY_SCOPES = ['instagram_basic', 'instagram_manage_insights']
const INSTAGRAM_LOGIN_SCOPES = ['instagram_business_basic', 'instagram_business_manage_insights']
const ACCOUNT_INSIGHT_METRICS = [
  'reach', 'views', 'accounts_engaged', 'likes', 'comments', 'saves', 'shares',
  'replies', 'reposts', 'profile_views', 'website_clicks',
] as const
const MEDIA_INSIGHT_METRICS = ['views', 'reach', 'likes', 'comments', 'saves', 'shares', 'total_interactions'] as const

interface IgInsightEntry {
  name?: unknown
  period?: unknown
  values?: Array<{ value?: unknown; end_time?: unknown }>
  total_value?: { value?: unknown }
}

interface IgInsightsResponse {
  data?: IgInsightEntry[]
}

interface IgProfileResponse {
  id?: unknown
  username?: unknown
  name?: unknown
  followers_count?: unknown
  follows_count?: unknown
  media_count?: unknown
}

interface IgMediaItem {
  id?: unknown
  caption?: unknown
  media_type?: unknown
  media_product_type?: unknown
  permalink?: unknown
  timestamp?: unknown
  thumbnail_url?: unknown
  media_url?: unknown
}

interface IgMediaListResponse {
  data?: IgMediaItem[]
  paging?: { cursors?: { after?: string }; next?: string }
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function parseDate(value: unknown): string | null {
  if (typeof value === 'string' || typeof value === 'number') {
    const date = typeof value === 'number'
      ? new Date(value > 1e11 ? value : value * 1000)
      : new Date(value)
    if (Number.isFinite(date.getTime())) {
      const iso = date.toISOString().slice(0, 10)
      if (isValidIsoDate(iso)) return iso
    }
  }
  return null
}

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

async function fetchInstagram(context: CollectorContext): Promise<CollectorCollectionResult | {
  skipped: true
  reasonCode: string
  reasonMessage: string
  httpRequests: number
}> {
  const env = envOf(context)
  const capability = PROVIDER_CAPABILITIES.INSTAGRAM
  const ownScopes = normalizeScopes(context.account.scopes)
  const loginFlow = ownScopes.some(scope => scope.startsWith('instagram_business_'))
  const requiredScopes = loginFlow ? INSTAGRAM_LOGIN_SCOPES : LEGACY_SCOPES
  const effectiveScopes = ownScopes.length > 0 ? ownScopes : capability.existingAppScopes
  const missingScopes = requiredScopes.filter(scope => !effectiveScopes.includes(scope))
  if (missingScopes.length > 0) {
    return {
      skipped: true,
      reasonCode: `missing_scope:${missingScopes.join(',')}`,
      reasonMessage: `Instagram analytics requires ${missingScopes.join(', ')} for the ${loginFlow ? 'Instagram Login' : 'Facebook Login'} flow; no request was made.`,
      httpRequests: 0,
    }
  }
  const userId = context.account.externalId?.trim()
  if (!userId) {
    return {
      skipped: true,
      reasonCode: 'missing_instagram_user_id',
      reasonMessage: 'Instagram account has no professional account id.',
      httpRequests: 0,
    }
  }
  const credential = loginFlow
    ? context.account.accessToken
    : (context.account.pageToken?.trim() ? context.account.pageToken : context.account.accessToken)
  const token = decryptSecret(credential)
  const version = env.INSTAGRAM_GRAPH_VERSION || env.META_GRAPH_VERSION || 'v23.0'
  const baseOrigin = loginFlow
    ? (env.ANALYTICS_INSTAGRAM_LOGIN_ORIGIN || env.INSTAGRAM_GRAPH_ORIGIN || 'https://graph.instagram.com')
    : (env.ANALYTICS_INSTAGRAM_ORIGIN || env.META_GRAPH_ORIGIN || 'https://graph.facebook.com')
  const origin = `${baseOrigin.replace(/\/+$/, '')}/${version}`
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const dailyMetrics: NormalizedDailyMetric[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  const warningCodes = new Set<string>()
  let httpRequests = 0
  function addWarning(code: string, message: string) {
    if (warningCodes.has(code)) return
    warningCodes.add(code)
    warnings.push({ code, message })
  }
  async function getJson<T>(path: string, warningCode: string, allow400 = false): Promise<T | null> {
    httpRequests++
    try {
      const res = await analyticsFetchJson<T>(`${origin}${path}`, {
        provider: 'Instagram',
        headers,
        fetchImpl: context.fetchImpl,
        timeoutMs: 20_000,
      })
      return res.data
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403) {
        addWarning(warningCode, 'Instagram denied access to an insights endpoint (HTTP 403).')
        return null
      }
      if (status === 400 && allow400) {
        addWarning(`${warningCode}_400`, 'Instagram rejected an insights metric query (HTTP 400).')
        return null
      }
      throw error
    }
  }

  const profile = await getJson<IgProfileResponse>(
    `/${encodeURIComponent(userId)}?fields=id,username,name,followers_count,follows_count,media_count`,
    'instagram_profile_forbidden',
  )
  if (profile?.id !== undefined && String(profile.id) !== userId) {
    addWarning('instagram_identity_mismatch', 'Instagram profile id does not match the stored account id.')
  }
  const followers = mapProviderMetric('INSTAGRAM', 'profile.followers_count', profile?.followers_count)
  if (followers) {
    accountSnapshots.push({ ...followers, snapshotDate, capturedAt: now.toISOString() })
  }

  // Account insights: request daily time series where supported. If Meta
  // rejects the combined metric set as not all time-series-capable, retry the
  // documented time-series metric (reach) alone and warn for the rest.
  const startDate = context.window.startDate
  const endDate = context.window.endDate
  if (startDate <= endDate) {
    const since = Math.floor(dateAtUtcMidnight(startDate).getTime() / 1000)
    const until = Math.floor((dateAtUtcMidnight(endDate).getTime() + DAY_MS) / 1000)
    async function requestAccountInsights(metrics: readonly string[], warningCode: string): Promise<IgInsightsResponse | null> {
      const params = new URLSearchParams({
        metric: metrics.join(','),
        period: 'day',
        metric_type: 'time_series',
        since: String(since),
        until: String(until),
      })
      return getJson<IgInsightsResponse>(
        `/${encodeURIComponent(userId)}/insights?${params.toString()}`,
        warningCode,
        true,
      )
    }
    let accountInsights = await requestAccountInsights(ACCOUNT_INSIGHT_METRICS, 'instagram_account_insights_forbidden')
    if (!accountInsights) {
      addWarning(
        'instagram_account_metric_subset',
        'Instagram rejected the combined time-series account insights request; retried reach alone. Other account-level metrics need per-metric/period handling.',
      )
      accountInsights = await requestAccountInsights(['reach'], 'instagram_account_reach_forbidden')
    }
    for (const entry of accountInsights?.data ?? []) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (!name) continue
      for (const point of entry.values ?? []) {
        const value = numeric(point.value)
        const metricDate = parseDate(point.end_time)
        if (value === null || !metricDate) continue
        const mapped = mapProviderMetric('INSTAGRAM', `account.${name}`, value)
        if (mapped) dailyMetrics.push({ ...mapped, metricDate })
      }
      const total = numeric(entry.total_value?.value)
      if (total !== null && entry.period === 'day') {
        // A total_value response without per-day end_time is a period total,
        // not a daily flow; store on the window end date only when the range is
        // a single day so it cannot be mistaken for a daily series.
        if (startDate === endDate) {
          const mapped = mapProviderMetric('INSTAGRAM', `account.${name}`, total)
          if (mapped) dailyMetrics.push({ ...mapped, metricDate: endDate })
        } else {
          addWarning('instagram_total_value_not_daily', 'Instagram returned total_value for multi-day account insights; not converted into fabricated daily values.')
        }
      }
    }
  }

  // Media discovery (historical, cursor-paginated on backfill).
  const maxMedia = envPositiveInt(env, 'ANALYTICS_INSTAGRAM_MAX_MEDIA', 100, 500)
  const maxPages = envPositiveInt(env, 'ANALYTICS_INSTAGRAM_MEDIA_PAGES', context.mode === 'BACKFILL' ? 4 : 1, 10)
  const discovered = new Map<string, IgMediaItem>()
  let after = context.mode === 'BACKFILL' && context.cursor ? context.cursor : undefined
  let nextAfter: string | null = null
  for (let page = 0; page < maxPages; page++) {
    if (discovered.size >= maxMedia) break
    const params = new URLSearchParams({
      fields: 'id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url',
      limit: '25',
    })
    if (after) params.set('after', after)
    const data = await getJson<IgMediaListResponse>(
      `/${encodeURIComponent(userId)}/media?${params.toString()}`,
      'instagram_media_forbidden',
    )
    if (!data) break
    const items = Array.isArray(data.data) ? data.data : []
    for (const item of items) {
      const id = typeof item.id === 'string' || typeof item.id === 'number' ? String(item.id) : ''
      if (!id || discovered.has(id)) continue
      discovered.set(id, item)
      if (discovered.size >= maxMedia) break
    }
    const cursor = typeof data.paging?.cursors?.after === 'string' && data.paging.cursors.after ? data.paging.cursors.after : null
    nextAfter = data.paging?.next && cursor ? cursor : null
    if (!nextAfter || items.length === 0) {
      nextAfter = null
      break
    }
    after = nextAfter
  }
  for (const [id, item] of discovered) {
    const productType = typeof item.media_product_type === 'string' ? item.media_product_type.toLowerCase() : null
    const mediaType = productType ?? (typeof item.media_type === 'string' ? item.media_type.toLowerCase() : null)
    content.push({
      providerContentId: id,
      providerUrl: typeof item.permalink === 'string' ? item.permalink : null,
      caption: typeof item.caption === 'string' ? item.caption : null,
      mediaType,
      publishedAt: parseDate(item.timestamp),
      source: 'HISTORICAL',
    })
  }

  const candidates: string[] = []
  const seen = new Set<string>()
  const addCandidate = (id: string | null | undefined) => {
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || seen.has(id)) return
    seen.add(id)
    candidates.push(id)
  }
  for (const item of context.recentContent ?? []) addCandidate(item.providerContentId)
  for (const id of discovered.keys()) addCandidate(id)
  const maxMediaInsights = envPositiveInt(env, 'ANALYTICS_INSTAGRAM_MAX_MEDIA_INSIGHTS', 20, 100)
  for (const mediaId of candidates.slice(0, maxMediaInsights)) {
    const params = new URLSearchParams({ metric: MEDIA_INSIGHT_METRICS.join(',') })
    const data = await getJson<IgInsightsResponse>(
      `/${encodeURIComponent(mediaId)}/insights?${params.toString()}`,
      'instagram_media_insights_forbidden',
      true,
    )
    if (!data) continue
    for (const entry of data.data ?? []) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (!name) continue
      const value = numeric(entry.values?.[0]?.value) ?? numeric(entry.total_value?.value)
      if (value === null) continue
      const mapped = mapProviderMetric('INSTAGRAM', `media.${name}`, value)
      if (!mapped) continue
      contentMetrics.push({
        ...mapped,
        providerContentId: mediaId,
        snapshotDate,
        metadata: { ...(mapped.metadata ?? {}), metricScope: 'lifetime' },
      })
    }
  }

  return {
    accountSnapshots,
    dailyMetrics,
    content,
    contentMetrics,
    ...(context.mode === 'BACKFILL' ? { cursorAfter: nextAfter } : {}),
    httpRequests,
    warnings,
    metadata: {
      userId,
      authFlow: loginFlow ? 'instagram_login' : 'facebook_login',
      graphHost: baseOrigin,
      graphVersion: version,
      collectedAt: snapshotDate,
      mediaDiscovered: content.length,
      mediaInsightsRequested: Math.min(candidates.length, maxMediaInsights),
    },
  }
}

export const instagramCollector: AnalyticsCollector = {
  id: 'instagram',
  providerKey: 'INSTAGRAM' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchInstagram(context)
  },
}
