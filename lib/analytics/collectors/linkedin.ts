import { decryptSecret } from '../../secrets'
import { linkedInApiVersion } from '../../oauth/linkedin'
import { DAY_MS, dateAtUtcMidnight, isoDate, isoDateFromProviderTimestamp, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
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

function timeRangeParams(startDate: string, endDate: string): URLSearchParams {
  const start = dateAtUtcMidnight(startDate).getTime()
  const end = dateAtUtcMidnight(endDate).getTime() + DAY_MS
  return new URLSearchParams({
    'timeIntervals.timeGranularityType': 'DAY',
    'timeIntervals.timeRange.start': String(start),
    'timeIntervals.timeRange.end': String(end),
  })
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
  }
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const dailyMetrics: NormalizedDailyMetric[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  let httpRequests = 0

  async function getElement(url: string, warningCode: string): Promise<unknown | null> {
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
      // A missing reporting permission on one endpoint should still allow other
      // permitted endpoints to sync, but 401/429/5xx must propagate.
      if (status === 403) {
        warnings.push({ code: warningCode, message: 'LinkedIn denied access to one reporting endpoint (HTTP 403).' })
        return null
      }
      throw error
    }
  }

  const network = await getElement(
    `${origin}/v2/networkSizes/${encodeURIComponent(urn)}?edgeType=CompanyFollowedByMember`,
    'network_size_forbidden',
  )
  const networkSize = network && typeof network === 'object' ? (network as { firstDegreeSize?: unknown }).firstDegreeSize : undefined
  const followerMetric = mapProviderMetric('LINKEDIN_PAGE', 'networkSizes.firstDegreeSize', networkSize)
  if (followerMetric) {
    accountSnapshots.push({ ...followerMetric, snapshotDate, capturedAt: now.toISOString() })
  }

  const range = timeRangeParams(context.window.startDate, context.window.endDate)
  const followerQuery = new URLSearchParams({
    q: 'organizationalEntity',
    organizationalEntity: urn,
  })
  for (const [key, value] of range) followerQuery.set(key, value)
  const followerData = await getElement(
    `${origin}/rest/organizationalEntityFollowerStatistics?${followerQuery.toString()}`,
    'follower_statistics_forbidden',
  ) as LinkedInCollection | null
  for (const element of followerData?.elements ?? []) {
    if (element && typeof element === 'object') mapFollowerStatistics(element as Record<string, unknown>, dailyMetrics)
  }

  const shareQuery = new URLSearchParams({
    q: 'organizationalEntity',
    organizationalEntity: urn,
  })
  for (const [key, value] of range) shareQuery.set(key, value)
  const shareData = await getElement(
    `${origin}/rest/organizationalEntityShareStatistics?${shareQuery.toString()}`,
    'share_statistics_forbidden',
  ) as LinkedInCollection | null
  for (const element of shareData?.elements ?? []) {
    if (element && typeof element === 'object') mapShareStatistics(element as Record<string, unknown>, dailyMetrics)
  }

  const pageQuery = new URLSearchParams({
    q: 'organization',
    organization: urn,
  })
  for (const [key, value] of range) pageQuery.set(key, value)
  const pageData = await getElement(
    `${origin}/rest/organizationPageStatistics?${pageQuery.toString()}`,
    'page_statistics_forbidden',
  ) as LinkedInCollection | null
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

  async function fetchPostStatsBatch(batch: string[], kind: 'shares' | 'ugcPosts'): Promise<void> {
    const query = new URLSearchParams({
      q: 'organizationalEntity',
      organizationalEntity: urn!,
    })
    if (kind === 'shares') {
      query.set('shares', `List(${batch.join(',')})`)
    } else {
      batch.forEach((id, index) => query.set(`ugcPosts[${index}]`, id))
    }
    const data = await getElement(
      `${origin}/rest/organizationalEntityShareStatistics?${query.toString()}`,
      'post_statistics_forbidden',
    ) as LinkedInCollection | null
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

export const linkedInPersonalCollector: AnalyticsCollector = {
  id: 'linkedin-personal',
  providerKey: 'LINKEDIN_PERSONAL',
  async collect(context) {
    const scopes = context.account.scopes ?? []
    if (!scopes.includes('r_member_postAnalytics')) {
      return {
        skipped: true,
        reasonCode: 'missing_scope:r_member_postAnalytics',
        reasonMessage: 'LinkedIn personal post analytics requires r_member_postAnalytics; no request was made.',
        httpRequests: 0,
      }
    }
    return {
      skipped: true,
      reasonCode: 'collector_not_verified_live',
      reasonMessage: 'r_member_postAnalytics is present but the personal analytics collector is not enabled without a live canary.',
      httpRequests: 0,
    }
  },
}
