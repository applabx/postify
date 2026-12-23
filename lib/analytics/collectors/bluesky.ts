import { analyticsFetchJson } from '../http'
import { todayUtc } from '../dates'
import { mapProviderMetric } from '../metrics'
import type {
  CollectorCollectionResult,
  NormalizedAccountSnapshot,
  NormalizedContentMetric,
  NormalizedContentRecord,
  ProviderAnalyticsKey,
} from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

interface BlueskyProfile {
  did?: string
  handle?: string
  followersCount?: number
  followsCount?: number
  postsCount?: number
}

interface BlueskyPost {
  uri?: string
  cid?: string
  author?: { did?: string }
  record?: {
    text?: string
    createdAt?: string
    reply?: unknown
    embed?: Record<string, unknown>
  }
  indexedAt?: string
  likeCount?: number
  repostCount?: number
  replyCount?: number
  quoteCount?: number
  embed?: Record<string, unknown>
}

interface BlueskyFeedResponse {
  feed?: Array<{ post?: BlueskyPost; reason?: unknown }>
  cursor?: string
}

function bskyOrigin(env: Record<string, string | undefined>): string {
  return (env.BLUESKY_PUBLIC_API_ORIGIN || 'https://public.api.bsky.app').replace(/\/+$/, '')
}

function postUrl(uri: string, handleOrDid: string): string | null {
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri)
  if (!match) return null
  return `https://bsky.app/profile/${encodeURIComponent(handleOrDid)}/post/${encodeURIComponent(match[2])}`
}

function mediaTypeOf(embed: Record<string, unknown> | undefined): string | null {
  const type = embed?.$type
  if (typeof type !== 'string') return null
  if (type.includes('video')) return 'video'
  if (type.includes('images')) return 'image'
  if (type.includes('external')) return 'link'
  if (type.includes('record')) return 'quote'
  return null
}

async function fetchBluesky(context: CollectorContext): Promise<CollectorCollectionResult> {
  const env = envOf(context)
  const did = context.account.externalId?.trim()
  if (!did) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_bluesky_identifier', message: 'Bluesky account has no DID.' }],
    }
  }
  const origin = bskyOrigin(env)
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  let httpRequests = 0

  httpRequests++
  const profileRes = await analyticsFetchJson<BlueskyProfile>(
    `${origin}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
    { provider: 'Bluesky', fetchImpl: context.fetchImpl },
  )
  const followers = mapProviderMetric('BLUESKY', 'actor.getProfile.followersCount', profileRes.data?.followersCount)
  if (followers) {
    accountSnapshots.push({ ...followers, snapshotDate, capturedAt: now.toISOString() })
  } else {
    warnings.push({ code: 'profile_metric_missing', message: 'Bluesky profile did not include followersCount.' })
  }

  const maxPagesRaw = Number(env.ANALYTICS_BLUESKY_MAX_PAGES)
  const defaultPages = context.mode === 'BACKFILL' ? 20 : 3
  const maxPages = Number.isFinite(maxPagesRaw) && maxPagesRaw > 0 ? Math.min(50, Math.floor(maxPagesRaw)) : defaultPages
  let cursor: string | undefined = context.mode === 'BACKFILL' && context.cursor ? context.cursor : undefined
  let cursorAfter: string | null = null
  const seenUris = new Set<string>()

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ actor: did, limit: '100' })
    if (cursor) params.set('cursor', cursor)
    httpRequests++
    const feedRes = await analyticsFetchJson<BlueskyFeedResponse>(
      `${origin}/xrpc/app.bsky.feed.getAuthorFeed?${params.toString()}`,
      { provider: 'Bluesky', fetchImpl: context.fetchImpl },
    )
    const items = Array.isArray(feedRes.data?.feed) ? feedRes.data.feed : []
    if (items.length === 0) {
      cursorAfter = null
      break
    }
    for (const item of items) {
      if (item?.reason) continue // Reposts are not authored content.
      const post = item?.post
      if (!post || typeof post !== 'object' || !post.uri) continue
      if (post.author?.did && post.author.did !== did) continue
      if (post.record?.reply) continue // Root posts only; replies would pollute top content.
      if (seenUris.has(post.uri)) continue
      seenUris.add(post.uri)

      content.push({
        providerContentId: post.uri,
        providerUrl: postUrl(post.uri, context.account.handle || did),
        caption: post.record?.text ?? null,
        mediaType: mediaTypeOf(post.embed ?? post.record?.embed),
        publishedAt: post.record?.createdAt ?? post.indexedAt ?? null,
        source: 'HISTORICAL',
        metadata: { cid: post.cid ?? null, indexedAt: post.indexedAt ?? null },
      })

      const componentFields: Array<[string, unknown]> = [
        ['post.likeCount', post.likeCount],
        ['post.replyCount', post.replyCount],
        ['post.repostCount', post.repostCount],
        ['post.quoteCount', post.quoteCount],
      ]
      for (const [providerMetric, value] of componentFields) {
        const mapped = mapProviderMetric('BLUESKY', providerMetric, value)
        if (mapped) {
          contentMetrics.push({ ...mapped, providerContentId: post.uri, snapshotDate })
        }
      }
      const components = [post.likeCount, post.replyCount, post.repostCount, post.quoteCount]
      if (components.every(value => typeof value === 'number' && Number.isFinite(value))) {
        const engagement = (post.likeCount as number) + (post.replyCount as number) + (post.repostCount as number) + (post.quoteCount as number)
        const mapped = mapProviderMetric('BLUESKY', 'post.derivedEngagement', engagement)
        if (mapped) {
          contentMetrics.push({
            ...mapped,
            providerContentId: post.uri,
            snapshotDate,
            source: 'DERIVED',
            metadata: {
              ...(mapped.metadata ?? {}),
              components: {
                likeCount: post.likeCount,
                replyCount: post.replyCount,
                repostCount: post.repostCount,
                quoteCount: post.quoteCount,
              },
            },
          })
        }
      }
    }
    cursorAfter = typeof feedRes.data?.cursor === 'string' && feedRes.data.cursor ? feedRes.data.cursor : null
    if (!cursorAfter) break
    cursor = cursorAfter
  }

  return {
    accountSnapshots,
    dailyMetrics: [],
    content,
    contentMetrics,
    cursorAfter: context.mode === 'BACKFILL' ? cursorAfter : null,
    httpRequests,
    warnings,
    metadata: { did, collectedAt: snapshotDate, feedItems: content.length },
  }
}

export const blueskyCollector: AnalyticsCollector = {
  id: 'bluesky',
  providerKey: 'BLUESKY' as ProviderAnalyticsKey,
  async collect(context) {
    return fetchBluesky(context)
  },
}
