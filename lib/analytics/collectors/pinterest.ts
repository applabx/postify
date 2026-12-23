import { decryptSecret } from '../../secrets'
import { isValidIsoDate, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { effectiveScopesForAccount, PROVIDER_CAPABILITIES } from '../providers'
import type {
  CollectorCollectionResult,
  CollectorSkipResult,
  NormalizedAccountSnapshot,
  NormalizedContentMetric,
  NormalizedContentRecord,
  NormalizedDailyMetric,
  ProviderAnalyticsKey,
} from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

const PINTEREST_REQUIRED_SCOPES = PROVIDER_CAPABILITIES.PINTEREST.requiredScopes
const PINTEREST_ACCOUNT_METRICS = ['IMPRESSION', 'ENGAGEMENT', 'OUTBOUND_CLICK', 'PIN_CLICK', 'SAVE'] as const
const PINTEREST_BASE_PIN_METRICS = [
  'IMPRESSION',
  'SAVE',
  'PIN_CLICK',
  'OUTBOUND_CLICK',
  'USER_FOLLOW',
  'PROFILE_VISIT',
  'TOTAL_COMMENTS',
  'TOTAL_REACTIONS',
] as const

interface PinterestBoard {
  id?: unknown
  name?: unknown
  pin_count?: unknown
}

interface PinterestPin {
  id?: unknown
  title?: unknown
  description?: unknown
  alt_text?: unknown
  link?: unknown
  created_at?: unknown
  creative_type?: unknown
  media?: { media_type?: unknown; images?: unknown }
  board_id?: unknown
}

interface PinterestDailyMetricRecord {
  date?: unknown
  data_status?: unknown
  metrics?: Record<string, unknown>
}

interface PinterestMetricsResponse {
  daily_metrics?: PinterestDailyMetricRecord[]
  summary_metrics?: Record<string, unknown>
  lifetime_metrics?: Record<string, unknown>
}

function pinterestOrigin(env: Record<string, string | undefined>): string {
  return (env.ANALYTICS_PINTEREST_ORIGIN || 'https://api.pinterest.com/v5').replace(/\/+$/, '')
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function isoFromProviderTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function mediaTypeOf(pin: PinterestPin): string | null {
  const creative = asString(pin.creative_type)
  if (creative) return creative.toLowerCase()
  const media = asString(pin.media?.media_type)
  if (media) return media.toLowerCase()
  if (pin.media && typeof pin.media === 'object' && Array.isArray(pin.media.images)) return 'image'
  return null
}

async function fetchPinterest(context: CollectorContext): Promise<CollectorCollectionResult | CollectorSkipResult> {
  const env = envOf(context)

  // Pinterest stores one SocialAccount row per board, all sharing the token
  // user-account. Account-level snapshots/analytics are collected once by a
  // canonical board row; sibling board rows are skipped to avoid double counting.
  const canonicalId = context.pinterestOwnerGroup?.canonicalAccountId ?? context.account.id
  if (context.pinterestOwnerGroup && context.account.id !== canonicalId) {
    return {
      skipped: true,
      reasonCode: 'pinterest_account_deduplicated',
      reasonMessage: `Pinterest account metrics are collected once on canonical board account ${canonicalId}; this sibling board row is skipped.`,
      httpRequests: 0,
      metadata: {
        canonicalAccountId: canonicalId,
        siblingAccountIds: context.pinterestOwnerGroup.accountIds,
      },
    }
  }

  const effectiveScopes = effectiveScopesForAccount('PINTEREST', context.account)
  const missingScopes = PINTEREST_REQUIRED_SCOPES.filter(scope => !effectiveScopes.includes(scope))
  if (missingScopes.length > 0) {
    return {
      skipped: true,
      reasonCode: `missing_scope:${missingScopes.join(',')}`,
      reasonMessage: `Pinterest account is missing required analytics scope(s): ${missingScopes.join(', ')}. No request was made.`,
      httpRequests: 0,
    }
  }

  const token = decryptSecret(context.account.accessToken)
  if (!token) {
    return {
      skipped: true,
      reasonCode: 'missing_pinterest_token',
      reasonMessage: 'Pinterest account has no stored access token. No request was made.',
      httpRequests: 0,
    }
  }

  const origin = pinterestOrigin(env)
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const dailyMetrics: NormalizedDailyMetric[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  const warningCodes = new Set<string>()
  let httpRequests = 0

  function addWarning(code: string, message: string): void {
    if (warningCodes.has(code)) return
    warningCodes.add(code)
    warnings.push({ code, message })
  }

  async function getJson<T>(path: string, warningCode: string, message: string): Promise<T | null> {
    httpRequests++
    try {
      const response = await analyticsFetchJson<T>(`${origin}${path}`, {
        provider: 'Pinterest',
        headers,
        fetchImpl: context.fetchImpl,
        timeoutMs: 20_000,
      })
      return response.data
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403) {
        addWarning(warningCode, message)
        return null
      }
      throw error
    }
  }

  // 1. User account snapshot (followers). This is token user-account scoped.
  const accountData = await getJson<PinterestAccountsResponse>(
    '/user_account',
    'pinterest_user_account_forbidden',
    'Pinterest denied access to user_account (HTTP 403).',
  )
  const followerSnapshot = mapProviderMetric('PINTEREST', 'userAccount.follower_count', accountData?.follower_count)
  if (followerSnapshot) {
    accountSnapshots.push({ ...followerSnapshot, snapshotDate, capturedAt: now.toISOString() })
  } else if (accountData) {
    addWarning('pinterest_followers_unavailable', 'Pinterest user_account did not include follower_count.')
  }

  // 2. Account-level daily analytics for the requested window.
  const analyticsParams = new URLSearchParams({
    start_date: context.window.startDate,
    end_date: context.window.endDate,
    metric_types: PINTEREST_ACCOUNT_METRICS.join(','),
  })
  const accountAnalytics = await getJson<Record<string, PinterestMetricsResponse>>(
    `/user_account/analytics?${analyticsParams.toString()}`,
    'pinterest_account_analytics_forbidden',
    'Pinterest denied access to user_account/analytics (HTTP 403).',
  )
  const dailySeen = new Set<string>()
  if (accountAnalytics && typeof accountAnalytics === 'object') {
    for (const [outerMetric, payload] of Object.entries(accountAnalytics)) {
      if (!payload || typeof payload !== 'object') continue
      const daily = Array.isArray(payload.daily_metrics) ? payload.daily_metrics : []
      for (const record of daily) {
        if (!record || typeof record !== 'object') continue
        const date = asString(record.date)
        if (!date || !isValidIsoDate(date)) continue
        const status = asString(record.data_status)
        if (status && status !== 'READY' && status !== 'ESTIMATE') continue
        const metrics = record.metrics && typeof record.metrics === 'object'
          ? record.metrics
          : { [outerMetric]: (record as Record<string, unknown>).value }
        for (const [metricName, value] of Object.entries(metrics)) {
          if (typeof value !== 'number' || !Number.isFinite(value)) continue
          // Provider rate rows are ignored in favour of Postify's compatible
          // denominator coverage rules; only flow metrics are stored.
          const mapped = mapProviderMetric('PINTEREST', `userAccountAnalytics.${metricName}`, value)
          if (!mapped) continue
          const key = `${date}|${mapped.metricKey}|${mapped.providerMetric}`
          if (dailySeen.has(key)) continue
          dailySeen.add(key)
          dailyMetrics.push({ ...mapped, metricDate: date })
        }
      }
    }
  }

  // 3. Historical Pin discovery across the token account's boards.
  const boards: PinterestBoard[] = []
  const seenBoards = new Set<string>()
  const maxBoardPages = envPositiveInt(env, 'ANALYTICS_PINTEREST_BOARD_PAGES', 3, 10)
  let boardBookmark: string | null = null
  for (let page = 0; page < maxBoardPages; page++) {
    const params = new URLSearchParams({ page_size: '100' })
    if (boardBookmark) params.set('bookmark', boardBookmark)
    const data = await getJson<{ items?: PinterestBoard[]; bookmark?: string | null }>(
      `/boards?${params.toString()}`,
      'pinterest_boards_forbidden',
      'Pinterest denied access to boards (HTTP 403).',
    )
    if (!data) break
    for (const board of Array.isArray(data.items) ? data.items : []) {
      const id = asString(board?.id)
      if (!id || seenBoards.has(id)) continue
      seenBoards.add(id)
      boards.push(board)
    }
    boardBookmark = asString(data.bookmark)
    if (!boardBookmark) break
  }
  // If the boards endpoint is unavailable, retain pin discovery for the row's
  // own board id so analytics still have a chance to work within permissions.
  if (boards.length === 0) {
    const ownBoardId = asString(context.account.externalId) ?? asString(context.account.pageId)
    if (ownBoardId && seenBoards.size === 0) {
      seenBoards.add(ownBoardId)
      boards.push({ id: ownBoardId, name: context.account.name })
    }
  }

  const maxPins = envPositiveInt(env, 'ANALYTICS_PINTEREST_MAX_PINS', 200, 1000)
  const maxPinPagesPerBoard = envPositiveInt(env, 'ANALYTICS_PINTEREST_PIN_PAGES_PER_BOARD', 2, 10)
  const discoveredPins = new Map<string, { pin: PinterestPin; boardId: string }>()
  for (const board of boards) {
    const boardId = asString(board.id)
    if (!boardId) continue
    let bookmark: string | null = null
    for (let page = 0; page < maxPinPagesPerBoard; page++) {
      if (discoveredPins.size >= maxPins) break
      const params = new URLSearchParams({ page_size: '100' })
      if (bookmark) params.set('bookmark', bookmark)
      const data = await getJson<{ items?: PinterestPin[]; bookmark?: string | null }>(
        `/boards/${encodeURIComponent(boardId)}/pins?${params.toString()}`,
        'pinterest_board_pins_forbidden',
        'Pinterest denied access to board pins (HTTP 403).',
      )
      if (!data) break
      const items = Array.isArray(data.items) ? data.items : []
      for (const pin of items) {
        const id = asString(pin?.id)
        if (!id || discoveredPins.has(id)) continue
        discoveredPins.set(id, { pin, boardId })
        if (discoveredPins.size >= maxPins) break
      }
      bookmark = asString(data.bookmark)
      if (!bookmark || items.length === 0) break
    }
  }

  for (const [id, { pin, boardId }] of discoveredPins) {
    const publishedAt = isoFromProviderTimestamp(pin.created_at)
    content.push({
      providerContentId: id,
      providerUrl: `https://www.pinterest.com/pin/${encodeURIComponent(id)}/`,
      caption: asString(pin.title) ?? asString(pin.description) ?? asString(pin.alt_text),
      mediaType: mediaTypeOf(pin),
      publishedAt,
      source: 'HISTORICAL',
      metadata: { boardId },
    })
  }

  // 4. Pin analytics for newest known pins + discovered pins within a bounded
  // per-sync budget (Pinterest Trial has a 1,000 requests/day cap).
  const analyticsCandidates: string[] = []
  const candidateSeen = new Set<string>()
  const addCandidate = (id: string | null) => {
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || candidateSeen.has(id)) return
    candidateSeen.add(id)
    analyticsCandidates.push(id)
  }
  for (const item of context.recentContent ?? []) addCandidate(item.providerContentId)
  for (const id of discoveredPins.keys()) addCandidate(id)
  const maxPinAnalytics = envPositiveInt(env, 'ANALYTICS_PINTEREST_MAX_PIN_ANALYTICS', 25, 100)
  const pinsForAnalytics = analyticsCandidates.slice(0, maxPinAnalytics)
  let pinAnalyticsReturned = 0
  let pinStatsForbidden = false

  for (const pinId of pinsForAnalytics) {
    if (pinStatsForbidden) break
    const discovered = discoveredPins.get(pinId)
    const pin = discovered?.pin
    const publishedAt = pin ? isoFromProviderTimestamp(pin.created_at) : null
    const publishedDate = publishedAt ? publishedAt.slice(0, 10) : null
    let startDate = context.window.startDate
    if (publishedDate && publishedDate > startDate) startDate = publishedDate
    if (startDate > context.window.endDate) continue
    if (discovered?.boardId) {
      const contentRecord = content.find(item => item.providerContentId === pinId)
      if (contentRecord) contentRecord.metadata = { ...(contentRecord.metadata ?? {}), boardId: discovered.boardId }
    }
    const metricTypes: string[] = [...PINTEREST_BASE_PIN_METRICS]
    if (pin && mediaTypeOf(pin)?.includes('video')) metricTypes.push('VIDEO_MRC_VIEW')
    const params = new URLSearchParams({
      start_date: startDate,
      end_date: context.window.endDate,
      metric_types: metricTypes.join(','),
    })
    httpRequests++
    let raw: Record<string, PinterestMetricsResponse> | PinterestMetricsResponse | null = null
    try {
      const response = await analyticsFetchJson<Record<string, PinterestMetricsResponse> | PinterestMetricsResponse>(
        `${origin}/pins/${encodeURIComponent(pinId)}/analytics?${params.toString()}`,
        {
          provider: 'Pinterest',
          headers,
          fetchImpl: context.fetchImpl,
          timeoutMs: 20_000,
        },
      )
      raw = response.data
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403) {
        addWarning('pinterest_pin_analytics_forbidden', 'Pinterest denied access to Pin analytics (HTTP 403).')
        pinStatsForbidden = true
        continue
      }
      if (status === 400 || status === 404) {
        addWarning('pinterest_pin_analytics_unavailable', 'Pinterest rejected analytics for one or more Pins (HTTP 400/404).')
        continue
      }
      throw error
    }
    if (!raw || typeof raw !== 'object') continue
    const keyed = (raw as Record<string, PinterestMetricsResponse>)[pinId]
    const payload: PinterestMetricsResponse | null =
      keyed && typeof keyed === 'object' ? keyed : (raw as PinterestMetricsResponse)
    const summary = payload?.summary_metrics && typeof payload.summary_metrics === 'object'
      ? payload.summary_metrics
      : {}
    const lifetime = payload?.lifetime_metrics && typeof payload.lifetime_metrics === 'object'
      ? payload.lifetime_metrics
      : {}
    let emitted = 0
    const keys = new Set([...Object.keys(summary), ...Object.keys(lifetime)])
    for (const metricName of keys) {
      const fromSummary = Object.prototype.hasOwnProperty.call(summary, metricName)
      const value = fromSummary ? summary[metricName] : lifetime[metricName]
      const mapped = mapProviderMetric('PINTEREST', `pinAnalytics.${metricName}`, value)
      if (!mapped) continue
      contentMetrics.push({
        ...mapped,
        providerContentId: pinId,
        snapshotDate,
        ...(fromSummary
          ? { periodStart: startDate, periodEnd: context.window.endDate }
          : {}),
        metadata: {
          ...(mapped.metadata ?? {}),
          metricScope: fromSummary ? 'window_summary' : 'lifetime',
        },
      })
      emitted++
    }
    if (emitted > 0) pinAnalyticsReturned++
  }

  return {
    accountSnapshots,
    dailyMetrics,
    content,
    contentMetrics,
    cursorAfter: null,
    httpRequests,
    warnings,
    metadata: {
      canonicalAccountId: canonicalId,
      boardCount: boards.length,
      discoveredPins: discoveredPins.size,
      pinAnalyticsRequested: pinsForAnalytics.length,
      pinAnalyticsReturned,
      collectedAt: snapshotDate,
    },
  }
}

interface PinterestAccountsResponse {
  id?: string
  username?: string
  follower_count?: number
  following_count?: number
  pin_count?: number
  board_count?: number
}

export const pinterestCollector: AnalyticsCollector = {
  id: 'pinterest',
  providerKey: 'PINTEREST' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchPinterest(context)
  },
}
