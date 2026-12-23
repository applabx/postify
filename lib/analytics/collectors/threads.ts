import { decryptSecret } from '../../secrets'
import { DAY_MS, dateAtUtcMidnight, isoDate, isValidIsoDate, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { effectiveScopesForAccount, PROVIDER_CAPABILITIES } from '../providers'
import type {
  CollectorCollectionResult,
  NormalizedAccountSnapshot,
  NormalizedContentMetric,
  NormalizedContentRecord,
  NormalizedDailyMetric,
  ProviderAnalyticsKey,
} from '../types'
import type { AnalyticsCollector, CollectorContext, ThreadsHistoryFetcher } from './shared'
import { envOf } from './shared'

const THREADS_MIN_INSIGHTS_DATE = '2024-04-13'

interface ThreadsInsightEntry {
  name?: unknown
  period?: unknown
  values?: Array<{ value?: unknown; end_time?: unknown }>
  total_value?: { value?: unknown }
  link_total_values?: Array<{ value?: unknown }>
}

interface ThreadsInsightsResponse {
  data?: ThreadsInsightEntry[]
}

interface ThreadsProfileResponse {
  id?: unknown
  username?: unknown
  name?: unknown
}

function threadsOrigin(env: Record<string, string | undefined>): string {
  return (env.ANALYTICS_THREADS_ORIGIN || env.THREADS_API_ORIGIN || 'https://graph.threads.net/v1.0').replace(/\/+$/, '')
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function endTimeDate(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const date = typeof value === 'number'
    ? new Date(value > 1e11 ? value : value * 1000)
    : new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  const iso = isoDate(date)
  return isValidIsoDate(iso) ? iso : null
}

function numericValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

async function fetchThreads(context: CollectorContext): Promise<CollectorCollectionResult | {
  skipped: true
  reasonCode: string
  reasonMessage: string
  httpRequests: number
}> {
  const env = envOf(context)
  const capability = PROVIDER_CAPABILITIES.THREADS
  const effectiveScopes = effectiveScopesForAccount('THREADS', context.account)
  const missingScopes = capability.requiredScopes.filter(scope => !effectiveScopes.includes(scope))
  if (missingScopes.length > 0) {
    return {
      skipped: true,
      reasonCode: `missing_scope:${missingScopes.join(',')}`,
      reasonMessage: `Threads analytics requires ${missingScopes.join(', ')}; no request was made.`,
      httpRequests: 0,
    }
  }
  const userId = context.account.externalId?.trim()
  if (!userId) {
    return {
      skipped: true,
      reasonCode: 'missing_threads_user_id',
      reasonMessage: 'Threads account has no user id.',
      httpRequests: 0,
    }
  }
  const token = decryptSecret(context.account.accessToken)
  const origin = threadsOrigin(env)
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
        provider: 'Threads',
        headers,
        fetchImpl: context.fetchImpl,
        timeoutMs: 20_000,
      })
      return res.data
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403) {
        addWarning(warningCode, 'Threads denied access to an insights endpoint (HTTP 403).')
        return null
      }
      if (status === 400 && allow400) {
        addWarning(`${warningCode}_400`, 'Threads rejected an insights metric query (HTTP 400).')
        return null
      }
      throw error
    }
  }

  // Identity/profile check (optional but useful for live verification).
  const profile = await getJson<ThreadsProfileResponse>(
    `/${encodeURIComponent(userId)}?fields=id,username,name`,
    'threads_profile_forbidden',
  )
  if (profile?.id !== undefined && String(profile.id) !== userId) {
    addWarning('threads_identity_mismatch', 'Threads profile id does not match the stored account id.')
  }

  // User insights: views is a daily time series; followers_count is a total snapshot.
  const startDate = context.window.startDate < THREADS_MIN_INSIGHTS_DATE ? THREADS_MIN_INSIGHTS_DATE : context.window.startDate
  if (startDate <= context.window.endDate) {
    const since = Math.floor(dateAtUtcMidnight(startDate).getTime() / 1000)
    const until = Math.floor((dateAtUtcMidnight(context.window.endDate).getTime() + DAY_MS) / 1000)
    const viewsQuery = new URLSearchParams({ metric: 'views', since: String(since), until: String(until) })
    const viewsData = await getJson<ThreadsInsightsResponse>(
      `/${encodeURIComponent(userId)}/threads_insights?${viewsQuery.toString()}`,
      'threads_user_insights_forbidden',
      true,
    )
    for (const entry of viewsData?.data ?? []) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (name !== 'views') continue
      for (const point of entry.values ?? []) {
        const value = numericValue(point.value)
        const date = endTimeDate(point.end_time)
        if (value === null || !date) continue
        const mapped = mapProviderMetric('THREADS', `user.${name}`, value)
        if (mapped) dailyMetrics.push({ ...mapped, metricDate: date })
      }
    }
  } else {
    addWarning('threads_user_insights_before_floor', 'Threads user insights cannot be fetched before 2024-04-13.')
  }

  const followersData = await getJson<ThreadsInsightsResponse>(
    `/${encodeURIComponent(userId)}/threads_insights?metric=followers_count`,
    'threads_followers_forbidden',
    true,
  )
  for (const entry of followersData?.data ?? []) {
    if (entry.name !== 'followers_count') continue
    const value = numericValue(entry.total_value?.value) ?? numericValue(entry.values?.[0]?.value)
    const mapped = mapProviderMetric('THREADS', 'user.followers_count', value)
    if (mapped) accountSnapshots.push({ ...mapped, snapshotDate, capturedAt: now.toISOString() })
  }

  // Historical media discovery via shared Threads history helper.
  let historyFetcher: ThreadsHistoryFetcher | null = context.threadsHistoryFetcher ?? null
  if (!historyFetcher && !context.fetchImpl) {
    const mod = await import('../../internal-history')
    historyFetcher = mod.fetchThreadsUserHistory
  }
  if (historyFetcher) {
    const maxPages = envPositiveInt(env, 'ANALYTICS_THREADS_HISTORY_MAX_PAGES', context.mode === 'BACKFILL' ? 5 : 2, 20)
    const stopAtId = context.mode !== 'BACKFILL' ? context.recentContent?.[0]?.providerContentId : undefined
    try {
      const history = await historyFetcher(token, userId, {
        maxPages,
        ...(stopAtId ? { stopAtId } : {}),
      })
      const pages = Number((history.coverage as { pages?: unknown } | null)?.pages)
      if (Number.isFinite(pages) && pages > 0) httpRequests += pages
      for (const item of history.items ?? []) {
        if (!item?.providerPublicationId) continue
        content.push({
          providerContentId: item.providerPublicationId,
          providerUrl: item.url ?? null,
          caption: item.caption ?? null,
          mediaType: item.mediaType ?? null,
          publishedAt: item.publishedAt ?? null,
          source: 'HISTORICAL',
        })
      }
    } catch (error) {
      const status = (error as { status?: number; response?: { status?: number } }).status
        ?? (error as { response?: { status?: number } }).response?.status
      if (status === 403) addWarning('threads_history_forbidden', 'Threads denied access to the media list (HTTP 403).')
      else throw error
    }
  }

  const candidateIds: string[] = []
  const candidateSeen = new Set<string>()
  const addCandidate = (id: string | null | undefined) => {
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || candidateSeen.has(id)) return
    candidateSeen.add(id)
    candidateIds.push(id)
  }
  for (const item of context.recentContent ?? []) addCandidate(item.providerContentId)
  for (const item of content) addCandidate(item.providerContentId)
  const maxMediaInsights = envPositiveInt(env, 'ANALYTICS_THREADS_MAX_MEDIA_INSIGHTS', 20, 100)
  for (const mediaId of candidateIds.slice(0, maxMediaInsights)) {
    const data = await getJson<ThreadsInsightsResponse>(
      `/${encodeURIComponent(mediaId)}/insights?metric=views,likes,replies,reposts,quotes,shares`,
      'threads_media_insights_forbidden',
      true,
    )
    if (!data) continue
    for (const entry of data.data ?? []) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (!name) continue
      const value = numericValue(entry.values?.[0]?.value) ?? numericValue(entry.total_value?.value)
      if (value === null) continue
      const mapped = mapProviderMetric('THREADS', `media.${name}`, value)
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
    httpRequests,
    warnings,
    metadata: {
      userId,
      profileId: profile?.id ?? null,
      profileUsername: profile?.username ?? null,
      collectedAt: snapshotDate,
      mediaDiscovered: content.length,
      mediaInsightsRequested: Math.min(candidateIds.length, maxMediaInsights),
    },
  }
}

export const threadsCollector: AnalyticsCollector = {
  id: 'threads',
  providerKey: 'THREADS' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchThreads(context)
  },
}
