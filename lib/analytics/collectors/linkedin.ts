import { decryptSecret } from '../../secrets'
import { linkedInApiVersion } from '../../oauth/linkedin'
import { DAY_MS, dateAtUtcMidnight, isoDate, isoDateFromProviderTimestamp, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { effectiveScopesForAccount } from '../providers'
import type {
  CollectorCollectionResult,
  NormalizedAccountSnapshot,
  NormalizedContentMetric,
  NormalizedContentRecord,
  NormalizedDailyMetric,
} from '../types'
import type { AnalyticsCollector, CollectorContext, LinkedInHistoryFetcher } from './shared'
import { envOf } from './shared'

interface LinkedInCollection {
  elements?: Array<Record<string, unknown>>
}

function organizationUrn(account: { pageId?: string | null; externalId?: string }): string | null {
  const pageId = account.pageId?.trim()
  if (pageId?.startsWith('urn:li:organization:')) return pageId
  const externalId = account.externalId?.trim()
  if (externalId?.startsWith('urn:li:organization:')) return externalId
  if (externalId && /^\d+$/.test(externalId)) return `urn:li:organization:${externalId}`
  return null
}

function linkedinOrigin(env: Record<string, string | undefined>): string {
  return (env.ANALYTICS_LINKEDIN_ORIGIN || 'https://api.linkedin.com').replace(/\/+$/, '')
}

function timeRangeBounds(startDate: string, endDate: string): { start: number; end: number } {
  return {
    start: dateAtUtcMidnight(startDate).getTime(),
    end: dateAtUtcMidnight(endDate).getTime() + DAY_MS,
  }
}

function timeRangeDotted(startDate: string, endDate: string): Record<string, string> {
  const { start, end } = timeRangeBounds(startDate, endDate)
  return {
    'timeIntervals.timeGranularityType': 'DAY',
    'timeIntervals.timeRange.start': String(start),
    'timeIntervals.timeRange.end': String(end),
  }
}

function restliQuery(parts: Array<[string, string]>): string {
  return parts.map(([key, value]) => `${key}=${value}`).join('&')
}

function tupleValue(startDate: string, endDate: string): string {
  const { start, end } = timeRangeBounds(startDate, endDate)
  return `(timeRange:(start:${start},end:${end}),timeGranularityType:DAY)`
}

function pushMetric(
  target: NormalizedDailyMetric[],
  providerMetric: string,
  value: unknown,
  metricDate: string | null,
): void {
  if (!metricDate) return
  const mapped = mapProviderMetric('LINKEDIN_PAGE', providerMetric, value)
  if (!mapped) return
  target.push({ ...mapped, metricDate })
}

function mapShareStatistics(
  element: Record<string, unknown>,
  daily: NormalizedDailyMetric[],
): void {
  const range = element.timeRange as { start?: unknown } | undefined
  const metricDate = isoDateFromProviderTimestamp(range?.start)
  const stats = element.totalShareStatistics as Record<string, unknown> | undefined
  if (!stats || !metricDate) return
  pushMetric(daily, 'organizationalEntityShareStatistics.impressionCount', stats.impressionCount, metricDate)
  pushMetric(daily, 'organizationalEntityShareStatistics.uniqueImpressionsCount',
    stats.uniqueImpressionsCount ?? stats.uniqueImpressionsCounts,
    metricDate,
  )
  pushMetric(daily, 'organizationalEntityShareStatistics.likeCount', stats.likeCount, metricDate)
  pushMetric(daily, 'organizationalEntityShareStatistics.commentCount', stats.commentCount, metricDate)
  pushMetric(daily, 'organizationalEntityShareStatistics.shareCount', stats.shareCount, metricDate)
  pushMetric(daily, 'organizationalEntityShareStatistics.clickCount', stats.clickCount, metricDate)

  const components = {
    clickCount: stats.clickCount,
    likeCount: stats.likeCount,
    commentCount: stats.commentCount,
    shareCount: stats.shareCount,
  }
  if (Object.values(components).every(value => typeof value === 'number' && Number.isFinite(value))) {
    const engagement = Object.values(components as Record<string, number>).reduce((sum, value) => sum + value, 0)
    const mapped = mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.derivedEngagement', engagement)
    if (mapped) {
      daily.push({
        ...mapped,
        metricDate,
        source: 'DERIVED',
        metadata: {
          ...(mapped.metadata ?? {}),
          components,
          providerEngagementRatio: typeof stats.engagement === 'number' ? stats.engagement : undefined,
        },
      })
    }
  }
}

function mapFollowerStatistics(element: Record<string, unknown>, daily: NormalizedDailyMetric[]): void {
  const range = element.timeRange as { start?: unknown } | undefined
  const metricDate = isoDateFromProviderTimestamp(range?.start)
  const gains = element.followerGains as Record<string, unknown> | undefined
  if (!gains || !metricDate) return
  pushMetric(daily, 'organizationalEntityFollowerStatistics.followerGains.organicFollowerGain', gains.organicFollowerGain, metricDate)
  pushMetric(daily, 'organizationalEntityFollowerStatistics.followerGains.paidFollowerGain', gains.paidFollowerGain, metricDate)
}

function mapPageStatistics(element: Record<string, unknown>, daily: NormalizedDailyMetric[]): void {
  const range = element.timeRange as { start?: unknown } | undefined
  const metricDate = isoDateFromProviderTimestamp(range?.start)
  const total = element.totalPageStatistics as { views?: { allPageViews?: { pageViews?: unknown } } } | undefined
  if (!metricDate) return
  pushMetric(daily, 'organizationPageStatistics.views.allPageViews.pageViews',
    total?.views?.allPageViews?.pageViews,
    metricDate,
  )
}


function organizationNumericId(account: { pageId?: string | null; externalId?: string }): string | null {
  for (const candidate of [account.pageId, account.externalId]) {
    const value = candidate?.trim()
    if (!value) continue
    const match = value.match(/^urn:li:organization:(\d+)$/)
    if (match) return match[1]
    if (/^\d+$/.test(value)) return value
  }
  return null
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function pushContentMetric(
  target: NormalizedContentMetric[],
  providerContentId: string,
  providerMetric: string,
  value: unknown,
  snapshotDate: string,
): void {
  const mapped = mapProviderMetric('LINKEDIN_PAGE', providerMetric, value)
  if (!mapped) return
  target.push({ ...mapped, providerContentId, snapshotDate })
}

function mapPostShareStatistics(
  providerContentId: string,
  stats: Record<string, unknown>,
  snapshotDate: string,
  contentMetrics: NormalizedContentMetric[],
): boolean {
  let emitted = 0
  const before = contentMetrics.length
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.impressionCount', stats.impressionCount, snapshotDate)
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.uniqueImpressionsCount',
    stats.uniqueImpressionsCount ?? stats.uniqueImpressionsCounts,
    snapshotDate,
  )
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.likeCount', stats.likeCount, snapshotDate)
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.commentCount', stats.commentCount, snapshotDate)
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.shareCount', stats.shareCount, snapshotDate)
  pushContentMetric(contentMetrics, providerContentId, 'postShareStatistics.clickCount', stats.clickCount, snapshotDate)
  emitted += contentMetrics.length - before

  const components = {
    clickCount: stats.clickCount,
    likeCount: stats.likeCount,
    commentCount: stats.commentCount,
    shareCount: stats.shareCount,
  }
  const completeComponents = Object.values(components).every(
    value => typeof value === 'number' && Number.isFinite(value),
  )
  if (completeComponents) {
    const engagement = Object.values(components as Record<string, number>).reduce((sum, value) => sum + value, 0)
    const mapped = mapProviderMetric('LINKEDIN_PAGE', 'postShareStatistics.derivedEngagement', engagement)
    if (mapped) {
      contentMetrics.push({
        ...mapped,
        providerContentId,
        snapshotDate,
        source: 'DERIVED',
        metadata: {
          ...(mapped.metadata ?? {}),
          components,
          providerEngagementRatio: typeof stats.engagement === 'number' ? stats.engagement : undefined,
        },
      })
      emitted++
    }
  }
  if (typeof stats.engagement === 'number' && Number.isFinite(stats.engagement)) {
    const mapped = mapProviderMetric('LINKEDIN_PAGE', 'postShareStatistics.engagement', stats.engagement)
    if (mapped) {
      contentMetrics.push({ ...mapped, providerContentId, snapshotDate })
      emitted++
    }
  } else if (
    completeComponents &&
    typeof stats.impressionCount === 'number' &&
    Number.isFinite(stats.impressionCount) &&
    stats.impressionCount > 0
  ) {
    const engagement = Object.values(components as Record<string, number>).reduce((sum, value) => sum + value, 0)
    const rate = engagement / stats.impressionCount
    const mapped = mapProviderMetric('LINKEDIN_PAGE', 'derived:postShareStatistics.engagement', rate)
    if (mapped) {
      contentMetrics.push({
        ...mapped,
        providerContentId,
        snapshotDate,
        source: 'DERIVED',
        metadata: {
          ...(mapped.metadata ?? {}),
          numerator: engagement,
          denominator: stats.impressionCount,
        },
      })
      emitted++
    }
  }
  return emitted > 0
}

async function fetchLinkedInPage(context: CollectorContext): Promise<CollectorCollectionResult> {
  const env = envOf(context)
  const urn = organizationUrn(context.account)
  if (!urn) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_organization_urn', message: 'LinkedIn Page account has no organization URN.' }],
    }
  }
  const token = decryptSecret(context.account.accessToken)
  const origin = linkedinOrigin(env)
  const headers = {
    Authorization: `Bearer ${token}`,
    'Linkedin-Version': linkedInApiVersion(env.LINKEDIN_API_VERSION),
    'X-Restli-Protocol-Version': '2.0.0',
    'Content-Type': 'application/json',
  }
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const dailyMetrics: NormalizedDailyMetric[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  let httpRequests = 0

  async function getElement(url: string, warningCode: string, allow400 = false): Promise<unknown | null> {
    httpRequests++
    try {
      const res = await analyticsFetchJson<unknown>(url, {
        provider: 'LinkedIn',
        headers,
        fetchImpl: context.fetchImpl,
        timeoutMs: 20_000,
      })
      return res.data
    } catch (error) {
      const status = (error as { status?: number }).status
      // A missing reporting permission or rejected optional endpoint should
      // still allow other permitted endpoints to sync, but 401/429/5xx must propagate.
      if (status === 403) {
        warnings.push({ code: warningCode, message: 'LinkedIn denied access to one reporting endpoint (HTTP 403).' })
        return null
      }
      if (status === 400 && allow400) {
        warnings.push({ code: `${warningCode}_400`, message: 'LinkedIn rejected one reporting endpoint query (HTTP 400 param validation); endpoint skipped.' })
        return null
      }
      throw error
    }
  }

  async function getTimeBoundCollection(
    path: string,
    identityParams: Record<string, string>,
    warningCode: string,
  ): Promise<LinkedInCollection | null> {
    const startDate = context.window.startDate
    const endDate = context.window.endDate
    async function attempt(query: string): Promise<{ data: unknown | null; badRequest: boolean }> {
      httpRequests++
      try {
        const res = await analyticsFetchJson<unknown>(`${origin}${path}?${query}`, {
          provider: 'LinkedIn',
          headers,
          fetchImpl: context.fetchImpl,
          timeoutMs: 20_000,
        })
        return { data: res.data, badRequest: false }
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status === 403) {
          warnings.push({ code: warningCode, message: 'LinkedIn denied access to one reporting endpoint (HTTP 403).' })
          return { data: null, badRequest: false }
        }
        if (status === 400) return { data: null, badRequest: true }
        throw error
      }
    }
    const identityPairs = Object.entries(identityParams).map(
      ([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)] as [string, string],
    )
    // Rest.li 2.0 requires the tuple punctuation to stay unescaped in the
    // query string; URLSearchParams percent-encodes parentheses/commas/colons.
    const tupleQuery = restliQuery([
      ...identityPairs,
      ['timeIntervals', tupleValue(startDate, endDate)],
    ])
    let result = await attempt(tupleQuery)
    if (result.badRequest) {
      // Compatibility fallback for older query-param validation modes.
      const dotted = timeRangeDotted(startDate, endDate)
      const dottedQuery = restliQuery([
        ...identityPairs,
        ...Object.entries(dotted) as Array<[string, string]>,
      ])
      result = await attempt(dottedQuery)
    }
    if (result.badRequest) {
      warnings.push({
        code: `${warningCode}_400`,
        message: 'LinkedIn rejected the time-bound statistics query (HTTP 400 param validation); endpoint skipped.',
      })
      return null
    }
    return (result.data as LinkedInCollection | null) ?? null
  }

  const network = await getElement(
    `${origin}/v2/networkSizes/${encodeURIComponent(urn)}?edgeType=CompanyFollowedByMember`,
    'network_size_forbidden',
    true,
  )
  const networkSize = network && typeof network === 'object' ? (network as { firstDegreeSize?: unknown }).firstDegreeSize : undefined
  const followerMetric = mapProviderMetric('LINKEDIN_PAGE', 'networkSizes.firstDegreeSize', networkSize)
  if (followerMetric) {
    accountSnapshots.push({ ...followerMetric, snapshotDate, capturedAt: now.toISOString() })
  }

  const followerData = await getTimeBoundCollection(
    '/rest/organizationalEntityFollowerStatistics',
    { q: 'organizationalEntity', organizationalEntity: urn },
    'follower_statistics_forbidden',
  )
  for (const element of followerData?.elements ?? []) {
    if (element && typeof element === 'object') mapFollowerStatistics(element as Record<string, unknown>, dailyMetrics)
  }

  const shareData = await getTimeBoundCollection(
    '/rest/organizationalEntityShareStatistics',
    { q: 'organizationalEntity', organizationalEntity: urn },
    'share_statistics_forbidden',
  )
  for (const element of shareData?.elements ?? []) {
    if (element && typeof element === 'object') mapShareStatistics(element as Record<string, unknown>, dailyMetrics)
  }

  const pageData = await getTimeBoundCollection(
    '/rest/organizationPageStatistics',
    { q: 'organization', organization: urn },
    'page_statistics_forbidden',
  )
  for (const element of pageData?.elements ?? []) {
    if (element && typeof element === 'object') mapPageStatistics(element as Record<string, unknown>, dailyMetrics)
  }

  // Post-level and historical content analytics. Reuses the shared LinkedIn
  // organization posts finder (read-only) and requests lifetime per-post
  // statistics in batches. Content snapshots live separately from org daily
  // aggregates so org-level and post-level metrics are never double counted.
  const providerAccountId = organizationNumericId(context.account)
  let historyFetcher: LinkedInHistoryFetcher | null = context.linkedInHistoryFetcher ?? null
  if (!historyFetcher && !context.fetchImpl && providerAccountId) {
    // Lazy import avoids pulling the publishing/OAuth graph into the collector
    // module at import time (and keeps tests fetch-injectable).
    const mod = await import('../../internal-history')
    historyFetcher = mod.fetchLinkedInOrganizationHistory
  }
  const historyItems: Array<Record<string, unknown>> = []
  let historyCoverage: unknown = null
  let historyAttempted = false
  let historyNextOffset: number | null = null
  if (historyFetcher && providerAccountId) {
    historyAttempted = true
    const backfill = context.mode === 'BACKFILL'
    const maxPages = envPositiveInt(
      env,
      'ANALYTICS_LINKEDIN_HISTORY_MAX_PAGES',
      backfill ? 5 : 2,
      20,
    )
    const stopAtId = !backfill ? context.recentContent?.[0]?.providerContentId : undefined
    const rawCursorOffset = backfill && context.cursor ? Number(context.cursor) : 0
    const startOffset = Number.isFinite(rawCursorOffset) && rawCursorOffset >= 0 ? Math.floor(rawCursorOffset) : 0
    try {
      const history = await historyFetcher(token, providerAccountId, {
        maxPages,
        ...(stopAtId ? { stopAtId } : {}),
        ...(backfill && startOffset > 0 ? { startOffset } : {}),
      })
      const coverage = history.coverage as { pages?: unknown; nextStart?: unknown } | null
      const pages = Number(coverage?.pages)
      if (Number.isFinite(pages) && pages > 0) httpRequests += pages
      const nextStart = Number(coverage?.nextStart)
      if (Number.isFinite(nextStart) && nextStart > 0) historyNextOffset = Math.floor(nextStart)
      historyCoverage = history.coverage
      for (const item of history.items ?? []) {
        if (!item || typeof item.providerPublicationId !== 'string' || !item.providerPublicationId.trim()) continue
        historyItems.push({
          providerContentId: item.providerPublicationId,
          providerUrl: item.url ?? null,
          caption: item.caption ?? null,
          mediaType: item.mediaType ?? null,
          publishedAt: item.publishedAt ?? null,
        })
      }
    } catch (error) {
      const status = (error as { status?: number; response?: { status?: number } }).status
        ?? (error as { response?: { status?: number } }).response?.status
      if (status === 403) {
        warnings.push({ code: 'posts_history_forbidden', message: 'LinkedIn denied access to the organization posts finder (HTTP 403).' })
      } else if (status === 400 || status === 404 || status === 422) {
        warnings.push({ code: 'posts_history_unavailable', message: `LinkedIn organization posts finder was unavailable (HTTP ${status}); history skipped.` })
      } else {
        throw error
      }
    }
  }

  const seenContent = new Set<string>()
  for (const item of historyItems) {
    const id = String(item.providerContentId)
    if (seenContent.has(id)) continue
    seenContent.add(id)
    content.push({
      providerContentId: id,
      providerUrl: (item.providerUrl as string | null | undefined) ?? null,
      caption: (item.caption as string | null | undefined) ?? null,
      mediaType: (item.mediaType as string | null | undefined) ?? null,
      publishedAt: (item.publishedAt as string | null | undefined) ?? null,
      source: 'HISTORICAL',
      metadata: { discoveredVia: 'linkedin_organization_posts' },
    })
  }

  const recentIds = (context.recentContent ?? [])
    .map(item => item.providerContentId)
    .filter(id => typeof id === 'string' && id.trim().length > 0)
  const candidateIds: string[] = []
  const candidateSet = new Set<string>()
  const addCandidate = (id: string) => {
    if (!id || candidateSet.has(id)) return
    if (!/^urn:li:(share|ugcPost):.+/.test(id)) return
    candidateSet.add(id)
    candidateIds.push(id)
  }
  // Refresh the newest known posts first, then newly discovered historical posts.
  for (const id of recentIds) addCandidate(id)
  for (const item of historyItems) addCandidate(String(item.providerContentId))
  const statsLimit = envPositiveInt(env, 'ANALYTICS_LINKEDIN_POST_STATS_LIMIT', 150, 500)
  const statsIds = candidateIds.slice(0, statsLimit)
  const shares = statsIds.filter(id => id.startsWith('urn:li:share:'))
  const ugcPosts = statsIds.filter(id => id.startsWith('urn:li:ugcPost:'))
  const batchSize = envPositiveInt(env, 'ANALYTICS_LINKEDIN_POST_STATS_BATCH', 50, 100)
  let statsReturned = 0

  function sharesStatsQuery(batch: string[], encodeIds: boolean): string {
    return restliQuery([
      ['q', 'organizationalEntity'],
      ['organizationalEntity', encodeURIComponent(urn!)],
      ['shares', `List(${batch.map(id => (encodeIds ? encodeURIComponent(id) : id)).join(',')})`],
    ])
  }

  async function fetchPostStatsBatch(batch: string[], kind: 'shares' | 'ugcPosts'): Promise<void> {
    if (kind === 'ugcPosts') {
      // LinkedIn's organization share statistics endpoint only accepts share
      // URNs; the documented ugcPosts query parameter is rejected with HTTP
      // 400 param validation. Leave legacy UGC posts without metrics rather
      // than fabricating zeroes or burning provider calls on a known 400.
      warnings.push({
        code: 'post_statistics_ugc_unsupported',
        message: `LinkedIn share statistics does not support ugcPost URNs (${batch.length} legacy UGC post${batch.length === 1 ? '' : 's'} skipped; metrics remain unavailable, not zero).`,
      })
      return
    }
    async function attempt(query: string): Promise<LinkedInCollection | null | 'bad_request'> {
      httpRequests++
      try {
        const res = await analyticsFetchJson<LinkedInCollection>(`${origin}/rest/organizationalEntityShareStatistics?${query}`, {
          provider: 'LinkedIn',
          headers,
          fetchImpl: context.fetchImpl,
          timeoutMs: 20_000,
        })
        return res.data
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status === 403) {
          warnings.push({ code: 'post_statistics_forbidden', message: 'LinkedIn denied access to post-level share statistics (HTTP 403).' })
          return null
        }
        if (status === 400) return 'bad_request'
        throw error
      }
    }
    // LinkedIn accepts percent-encoded URNs for share lists; retry raw URNs
    // on HTTP 400 before degrading to a warning.
    let data = await attempt(sharesStatsQuery(batch, true))
    if (data === 'bad_request') {
      data = await attempt(sharesStatsQuery(batch, false))
    }
    if (data === 'bad_request') {
      warnings.push({
        code: 'post_statistics_shares_400',
        message: 'LinkedIn rejected the shares post statistics batch query (HTTP 400 param validation); batch skipped.',
      })
      return
    }
    const elements = Array.isArray(data?.elements) ? data!.elements! : []
    for (const element of elements) {
      if (!element || typeof element !== 'object') continue
      const record = element as Record<string, unknown>
      const id = typeof record.share === 'string'
        ? record.share
        : (typeof record.ugcPost === 'string' ? record.ugcPost : null)
      if (!id) continue
      const stats = record.totalShareStatistics as Record<string, unknown> | undefined
      if (!stats) continue
      if (mapPostShareStatistics(id, stats, snapshotDate, contentMetrics)) statsReturned++
    }
  }

  for (let offset = 0; offset < shares.length; offset += batchSize) {
    await fetchPostStatsBatch(shares.slice(offset, offset + batchSize), 'shares')
  }
  for (let offset = 0; offset < ugcPosts.length; offset += batchSize) {
    await fetchPostStatsBatch(ugcPosts.slice(offset, offset + batchSize), 'ugcPosts')
  }

  return {
    accountSnapshots,
    dailyMetrics,
    content,
    contentMetrics,
    ...(context.mode === 'BACKFILL' ? { cursorAfter: historyNextOffset !== null ? String(historyNextOffset) : null } : {}),
    httpRequests,
    warnings,
    metadata: {
      pageUrn: urn,
      window: context.window,
      collectedAt: isoDate(now),
      posts: {
        historyAttempted,
        historyCoverage,
        discovered: content.length,
        statsCandidates: statsIds.length,
        statsReturned,
      },
    },
  }
}

export const linkedInPageCollector: AnalyticsCollector = {
  id: 'linkedin-page',
  providerKey: 'LINKEDIN_PAGE',
  async collect(context) {
    const result = await fetchLinkedInPage(context)
    return result
  },
}

function linkedInDateRange(startDate: string, endDate: string, inclusiveEnd = false): string {
  const start = dateAtUtcMidnight(startDate)
  const end = dateAtUtcMidnight(endDate)
  if (inclusiveEnd) end.setUTCDate(end.getUTCDate() + 1)
  const part = (date: Date) => `(day:${date.getUTCDate()},month:${date.getUTCMonth() + 1},year:${date.getUTCFullYear()})`
  return `(start:${part(start)},end:${part(end)})`
}

function linkedInDateRangeDate(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const range = value as { start?: Record<string, unknown> }
  const start = range.start
  if (!start) return null
  const year = Number(start.year)
  const month = Number(start.month)
  const day = Number(start.day)
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  return Number.isFinite(date.getTime()) ? isoDate(date) : null
}

function linkedInPersonalMetricType(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const values = Object.values(value as Record<string, unknown>)
    const stringValue = values.find(item => typeof item === 'string')
    return typeof stringValue === 'string' ? stringValue : null
  }
  return null
}

export const linkedInPersonalCollector: AnalyticsCollector = {
  id: 'linkedin-personal',
  providerKey: 'LINKEDIN_PERSONAL',
  async collect(context): Promise<CollectorCollectionResult | { skipped: true; reasonCode: string; reasonMessage: string; httpRequests: number }> {
    const env = envOf(context)
    const effectiveScopes = effectiveScopesForAccount('LINKEDIN_PERSONAL', context.account)
    if (!effectiveScopes.includes('r_member_postAnalytics')) {
      return {
        skipped: true,
        reasonCode: 'missing_scope:r_member_postAnalytics',
        reasonMessage: 'LinkedIn personal post analytics requires r_member_postAnalytics; no request was made.',
        httpRequests: 0,
      }
    }
    const token = decryptSecret(context.account.accessToken)
    const origin = linkedinOrigin(env)
    const headers = {
      Authorization: `Bearer ${token}`,
      'Linkedin-Version': linkedInApiVersion(env.LINKEDIN_API_VERSION),
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    const now = context.now ?? new Date()
    const snapshotDate = todayUtc(now)
    const dailyMetrics: NormalizedDailyMetric[] = []
    const content: NormalizedContentRecord[] = []
    const contentMetrics: NormalizedContentMetric[] = []
    const warnings: Array<{ code: string; message: string }> = []
    const warningCodes = new Set<string>()
    let httpRequests = 0
    const addWarning = (code: string, message: string) => {
      if (warningCodes.has(code)) return
      warningCodes.add(code)
      warnings.push({ code, message })
    }
    async function getJson(url: string, warningCode: string): Promise<unknown | null> {
      httpRequests++
      try {
        const res = await analyticsFetchJson<unknown>(url, {
          provider: 'LinkedIn',
          headers,
          fetchImpl: context.fetchImpl,
          timeoutMs: 20_000,
        })
        return res.data
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status === 403) {
          addWarning(warningCode, 'LinkedIn denied access to a member analytics endpoint (HTTP 403).')
          return null
        }
        if (status === 400) {
          addWarning(`${warningCode}_400`, 'LinkedIn rejected a member analytics query (HTTP 400); its metric may be unavailable for this API version/app.')
          return null
        }
        throw error
      }
    }

    const range = linkedInDateRange(context.window.startDate, context.window.endDate, true)
    // Daily member aggregate metrics supported with aggregation=DAILY.
    const dailyMetricTypes = ['IMPRESSION', 'REACTION', 'COMMENT', 'RESHARE', 'POST_SAVE'] as const
    for (const metricType of dailyMetricTypes) {
      const dailyQuery = restliQuery([
        ['q', 'me'],
        ['queryType', metricType],
        ['aggregation', 'DAILY'],
        ['dateRange', range],
      ])
      const data = await getJson(
        `${origin}/rest/memberCreatorPostAnalytics?${dailyQuery}`,
        'member_analytics_forbidden',
      ) as LinkedInCollection | null
      for (const element of data?.elements ?? []) {
        if (!element || typeof element !== 'object') continue
        const record = element as Record<string, unknown>
        const count = typeof record.count === 'number' && Number.isFinite(record.count) ? record.count : null
        const metricDate = linkedInDateRangeDate(record.dateRange) ?? snapshotDate
        const returnedType = linkedInPersonalMetricType(record.metricType) ?? metricType
        if (count === null) continue
        const mapped = mapProviderMetric('LINKEDIN_PERSONAL', `memberCreatorPostAnalytics.${returnedType}`, count)
        if (mapped) dailyMetrics.push({ ...mapped, metricDate })
      }
    }

    // Optional post-level historical retrieval when a member id is available.
    const memberId = context.account.externalId?.trim()
      ? context.account.externalId.trim().replace(/^urn:li:person:/, '')
      : null
    const numericId = memberId
    if (memberId) {
      const postsUrl = `${origin}/rest/posts?${new URLSearchParams({
        q: 'author',
        author: `urn:li:person:${memberId}`,
        count: '20',
        sortBy: 'LAST_MODIFIED',
      }).toString()}`
      const postsData = await getJson(postsUrl, 'member_posts_forbidden') as LinkedInCollection | null
      const items = (postsData?.elements ?? []).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      const maxPosts = envPositiveInt(env, 'ANALYTICS_LINKEDIN_PERSONAL_MAX_POSTS', 10, 50)
      for (const item of items.slice(0, maxPosts)) {
        const id = typeof item.id === 'string' ? item.id : ''
        if (!id || !/^urn:li:(share|ugcPost):/.test(id)) continue
        const caption = typeof item.commentary === 'string' ? item.commentary : null
        const publishedAt = typeof item.publishedAt === 'number'
          ? new Date(item.publishedAt > 1e11 ? item.publishedAt : item.publishedAt * 1000).toISOString()
          : (typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt)) ? new Date(item.publishedAt).toISOString() : null)
        content.push({
          providerContentId: id,
          providerUrl: /^urn:li:(share|ugcPost):\d+$/.test(id) ? `https://www.linkedin.com/feed/update/${id}` : null,
          caption,
          mediaType: item.content ? 'media' : 'text',
          publishedAt,
          source: 'HISTORICAL',
          metadata: { discoveredVia: 'linkedin_member_posts' },
        })
        const entityParam = id.startsWith('urn:li:share:')
          ? `(share:${encodeURIComponent(id)})`
          : `(ugc:${encodeURIComponent(id)})`
        const totalMetrics: Array<[string, string]> = [
          ['IMPRESSION', 'memberCreatorPostAnalytics.IMPRESSION'],
          ['REACTION', 'memberCreatorPostAnalytics.REACTION'],
          ['COMMENT', 'memberCreatorPostAnalytics.COMMENT'],
          ['RESHARE', 'memberCreatorPostAnalytics.RESHARE'],
          ['POST_SAVE', 'memberCreatorPostAnalytics.POST_SAVE'],
          ['LINK_CLICKS', 'memberCreatorPostAnalytics.LINK_CLICKS'],
          ['FOLLOWER_GAINED_FROM_CONTENT', 'memberCreatorPostAnalytics.FOLLOWER_GAINED_FROM_CONTENT'],
          ['PROFILE_VIEW_FROM_CONTENT', 'memberCreatorPostAnalytics.PROFILE_VIEW_FROM_CONTENT'],
        ]
        const values: Record<string, number> = {}
        for (const [queryType, providerMetric] of totalMetrics) {
          const entityQuery = restliQuery([
            ['q', 'entity'],
            ['entity', entityParam],
            ['queryType', queryType],
            ['aggregation', 'TOTAL'],
          ])
          const statsData = await getJson(
            `${origin}/rest/memberCreatorPostAnalytics?${entityQuery}`,
            'member_post_stats_forbidden',
          ) as LinkedInCollection | null
          for (const stat of statsData?.elements ?? []) {
            if (!stat || typeof stat !== 'object') continue
            const count = (stat as Record<string, unknown>).count
            if (typeof count !== 'number' || !Number.isFinite(count)) continue
            values[queryType] = count
            const mapped = mapProviderMetric('LINKEDIN_PERSONAL', providerMetric, count)
            if (mapped) {
              contentMetrics.push({
                ...mapped,
                providerContentId: id,
                snapshotDate,
                metadata: { ...(mapped.metadata ?? {}), metricScope: 'lifetime' },
              })
            }
            break
          }
        }
        if (['REACTION', 'COMMENT', 'RESHARE'].every(key => typeof values[key] === 'number' && Number.isFinite(values[key]))) {
          const engagement = values.REACTION + values.COMMENT + values.RESHARE
          const mapped = mapProviderMetric('LINKEDIN_PERSONAL', 'memberCreatorPostAnalytics.derivedEngagement', engagement)
          if (mapped) {
            contentMetrics.push({
              ...mapped,
              providerContentId: id,
              snapshotDate,
              source: 'DERIVED',
              metadata: { ...(mapped.metadata ?? {}), metricScope: 'lifetime', components: { reaction: values.REACTION, comment: values.COMMENT, reshare: values.RESHARE } },
            })
          }
        }
      }
    }

    return {
      accountSnapshots: [],
      dailyMetrics,
      content,
      contentMetrics,
      httpRequests,
      warnings,
      metadata: { memberId: numericId, collectedAt: snapshotDate, window: context.window, dailyMetricTypes },
    }
  },
}
