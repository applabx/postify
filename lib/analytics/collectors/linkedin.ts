import { decryptSecret } from '../../secrets'
import { linkedInApiVersion } from '../../oauth/linkedin'
import { DAY_MS, dateAtUtcMidnight, isoDate, isoDateFromProviderTimestamp, todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import type {
  CollectorCollectionResult,
  NormalizedAccountSnapshot,
  NormalizedDailyMetric,
} from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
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

  return {
    accountSnapshots,
    dailyMetrics,
    content: [],
    contentMetrics: [],
    httpRequests,
    warnings,
    metadata: { pageUrn: urn, window: context.window, collectedAt: isoDate(now) },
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
