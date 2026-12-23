import { decryptSecret } from '../../secrets'
import { isoDateFromProviderValue, todayUtc } from '../dates'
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
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

interface YouTubeChannelResponse {
  items?: Array<{
    id?: string
    snippet?: { title?: string }
    statistics?: { subscriberCount?: unknown; hiddenSubscriberCount?: unknown; videoCount?: unknown }
    contentDetails?: { relatedPlaylists?: { uploads?: string } }
  }>
}

interface YouTubePlaylistResponse {
  items?: Array<{
    contentDetails?: { videoId?: string }
    snippet?: { title?: string; publishedAt?: string; description?: string; videoOwnerChannelTitle?: string }
  }>
  nextPageToken?: string
}

interface YouTubeVideosResponse {
  items?: Array<{
    id?: string
    snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: unknown }
    statistics?: {
      viewCount?: unknown
      likeCount?: unknown
      commentCount?: unknown
    }
    contentDetails?: { duration?: string }
  }>
}

interface YouTubeAnalyticsResponse {
  columnHeaders?: Array<{ name?: string; columnType?: string; dataType?: string }>
  rows?: Array<Array<string | number | null>>
}

function envPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, max: number): number {
  const value = Number(env[key])
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(max, Math.floor(value))
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

async function fetchYouTube(context: CollectorContext): Promise<CollectorCollectionResult | {
  skipped: true
  reasonCode: string
  reasonMessage: string
  httpRequests: number
}> {
  const env = envOf(context)
  const capability = PROVIDER_CAPABILITIES.YOUTUBE
  const effectiveScopes = effectiveScopesForAccount('YOUTUBE', context.account)
  const missingScopes = capability.requiredScopes.filter(scope => !effectiveScopes.includes(scope))
  if (missingScopes.length > 0) {
    return {
      skipped: true,
      reasonCode: `missing_scope:${missingScopes.join(',')}`,
      reasonMessage: `YouTube analytics requires ${missingScopes.join(', ')}; no request was made.`,
      httpRequests: 0,
    }
  }
  const token = decryptSecret(context.account.accessToken)
  const dataOrigin = (env.ANALYTICS_YOUTUBE_ORIGIN || env.YOUTUBE_API_ORIGIN || 'https://www.googleapis.com').replace(/\/+$/, '')
  const analyticsOrigin = (env.ANALYTICS_YOUTUBE_ANALYTICS_ORIGIN || 'https://youtubeanalytics.googleapis.com').replace(/\/+$/, '')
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
  async function getJson<T>(url: string, warningCode: string, allow400 = false): Promise<T | null> {
    httpRequests++
    try {
      const res = await analyticsFetchJson<T>(url, {
        provider: 'YouTube',
        headers,
        fetchImpl: context.fetchImpl,
        timeoutMs: 20_000,
      })
      return res.data
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403) {
        addWarning(warningCode, 'YouTube denied access to an analytics endpoint (HTTP 403).')
        return null
      }
      if (status === 400 && allow400) {
        addWarning(`${warningCode}_400`, 'YouTube rejected an analytics query (HTTP 400).')
        return null
      }
      throw error
    }
  }

  const storedChannelId = context.account.externalId?.trim() || ''
  const channelParams = new URLSearchParams({
    part: 'id,snippet,statistics,contentDetails',
    ...(storedChannelId ? { id: storedChannelId } : { mine: 'true' }),
  })
  const channelData = await getJson<YouTubeChannelResponse>(
    `${dataOrigin}/youtube/v3/channels?${channelParams.toString()}`,
    'youtube_data_channels_forbidden',
  )
  const channel = channelData?.items?.[0]
  if (channel?.id && storedChannelId && channel.id !== storedChannelId) {
    addWarning('youtube_identity_mismatch', 'YouTube channel id does not match the stored account id.')
  }
  if (!channel) {
    addWarning('youtube_channel_unavailable', 'YouTube channel metadata was not returned.')
  }
  const subscriberCount = numeric(channel?.statistics?.subscriberCount)
  const followerMetric = mapProviderMetric('YOUTUBE', 'channels.statistics.subscriberCount', subscriberCount)
  if (followerMetric) {
    accountSnapshots.push({ ...followerMetric, snapshotDate, capturedAt: now.toISOString() })
  }

  // Daily channel analytics report (quota-aware, bounded by the sync window).
  const reportParams = new URLSearchParams({
    ids: storedChannelId ? `channel==${storedChannelId}` : 'channel==MINE',
    startDate: context.window.startDate,
    endDate: context.window.endDate,
    metrics: 'views,estimatedMinutesWatched,likes,comments,shares,subscribersGained,subscribersLost',
    dimensions: 'day',
    sort: 'day',
  })
  const report = await getJson<YouTubeAnalyticsResponse>(
    `${analyticsOrigin}/v2/reports?${reportParams.toString()}`,
    'youtube_analytics_forbidden',
    true,
  )
  const headersList = (report?.columnHeaders ?? []).map(header => String(header.name ?? ''))
  const dateIndex = headersList.includes('day') ? headersList.indexOf('day') : 0
  for (const row of report?.rows ?? []) {
    const rawDate = String(row[dateIndex] ?? '')
    const metricDate = isoDateFromProviderValue(rawDate)
    if (!metricDate) continue
    for (let index = 0; index < headersList.length; index++) {
      const metricName = headersList[index]
      if (!metricName || metricName === 'day') continue
      const value = numeric(row[index])
      if (value === null) continue
      const normalizedValue = metricName === 'estimatedMinutesWatched' ? value * 60 : value
      const mapped = mapProviderMetric('YOUTUBE', `reports.${metricName}`, normalizedValue)
      if (!mapped) continue
      dailyMetrics.push({
        ...mapped,
        metricDate,
        ...(metricName === 'estimatedMinutesWatched' ? { metadata: { ...(mapped.metadata ?? {}), normalizedFrom: 'minutes', originalValue: value } } : {}),
      })
    }
  }

  // Historical/public video discovery via the channel uploads playlist.
  const uploadsPlaylist = channel?.contentDetails?.relatedPlaylists?.uploads
  if (uploadsPlaylist) {
    const maxPages = envPositiveInt(env, 'ANALYTICS_YOUTUBE_PLAYLIST_PAGES', context.mode === 'BACKFILL' ? 4 : 1, 10)
    const maxVideos = envPositiveInt(env, 'ANALYTICS_YOUTUBE_MAX_VIDEOS', 100, 300)
    const discovered = new Map<string, { title: string | null; publishedAt: string | null; description: string | null }>()
    let pageToken = context.mode === 'BACKFILL' && context.cursor ? context.cursor : undefined
    let nextPageToken: string | null = null
    for (let page = 0; page < maxPages; page++) {
      if (discovered.size >= maxVideos) break
      const params = new URLSearchParams({
        part: 'snippet,contentDetails',
        playlistId: uploadsPlaylist,
        maxResults: '50',
      })
      if (pageToken) params.set('pageToken', pageToken)
      const playlist = await getJson<YouTubePlaylistResponse>(
        `${dataOrigin}/youtube/v3/playlistItems?${params.toString()}`,
        'youtube_playlist_forbidden',
      )
      if (!playlist) break
      for (const item of playlist.items ?? []) {
        const videoId = item.contentDetails?.videoId
        if (!videoId || discovered.has(videoId)) continue
        discovered.set(videoId, {
          title: item.snippet?.title ?? null,
          publishedAt: item.snippet?.publishedAt ?? null,
          description: item.snippet?.description ?? null,
        })
        if (discovered.size >= maxVideos) break
      }
      nextPageToken = playlist.nextPageToken ?? null
      if (!nextPageToken) break
      pageToken = nextPageToken
    }
    for (const [videoId, meta] of discovered) {
      content.push({
        providerContentId: videoId,
        providerUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        caption: meta.title,
        mediaType: 'video',
        publishedAt: meta.publishedAt && Number.isFinite(Date.parse(meta.publishedAt)) ? new Date(meta.publishedAt).toISOString() : null,
        source: 'HISTORICAL',
      })
    }
    const candidateIds: string[] = []
    const seen = new Set<string>()
    const addId = (id: string | null | undefined) => {
      if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || seen.has(id)) return
      seen.add(id)
      candidateIds.push(id)
    }
    for (const id of discovered.keys()) addId(id)
    for (const item of context.recentContent ?? []) addId(item.providerContentId)
    const videoIds = candidateIds.slice(0, maxVideos)
    for (let offset = 0; offset < videoIds.length; offset += 50) {
      const batch = videoIds.slice(offset, offset + 50)
      const params = new URLSearchParams({
        part: 'snippet,statistics',
        id: batch.join(','),
      })
      const videos = await getJson<YouTubeVideosResponse>(
        `${dataOrigin}/youtube/v3/videos?${params.toString()}`,
        'youtube_videos_forbidden',
      )
      for (const video of videos?.items ?? []) {
        const id = video.id
        if (!id) continue
        if (!discovered.has(id)) {
          content.push({
            providerContentId: id,
            providerUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
            caption: video.snippet?.title ?? null,
            mediaType: 'video',
            publishedAt: video.snippet?.publishedAt && Number.isFinite(Date.parse(video.snippet.publishedAt)) ? new Date(video.snippet.publishedAt).toISOString() : null,
            source: 'HISTORICAL',
          })
        }
        const stats: Array<[string, unknown]> = [
          ['viewCount', video.statistics?.viewCount],
          ['likeCount', video.statistics?.likeCount],
          ['commentCount', video.statistics?.commentCount],
        ]
        for (const [field, rawValue] of stats) {
          const value = numeric(rawValue)
          if (value === null) continue
          const mapped = mapProviderMetric('YOUTUBE', `video.statistics.${field}`, value)
          if (!mapped) continue
          contentMetrics.push({
            ...mapped,
            providerContentId: id,
            snapshotDate,
            metadata: { ...(mapped.metadata ?? {}), metricScope: 'lifetime' },
          })
        }
      }
    }
    return {
      accountSnapshots,
      dailyMetrics,
      content,
      contentMetrics,
      ...(context.mode === 'BACKFILL' ? { cursorAfter: nextPageToken } : {}),
      httpRequests,
      warnings,
      metadata: {
        channelId: channel?.id ?? storedChannelId,
        uploadsPlaylist,
        collectedAt: snapshotDate,
        videosDiscovered: content.length,
        videoStatsRequested: videoIds.length,
      },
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
      channelId: channel?.id ?? storedChannelId,
      collectedAt: snapshotDate,
      videosDiscovered: content.length,
    },
  }
}

export const youtubeCollector: AnalyticsCollector = {
  id: 'youtube',
  providerKey: 'YOUTUBE' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchYouTube(context)
  },
}
