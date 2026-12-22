import { decryptSecret } from '../../secrets'
import { todayUtc } from '../dates'
import { mapProviderMetric } from '../metrics'
import { AnalyticsProviderError } from '../types'
import type { CollectorCollectionResult, NormalizedAccountSnapshot, NormalizedContentMetric, NormalizedContentRecord } from '../types'
import type { AnalyticsCollector, CollectorContext, TumblrClientLike } from './shared'
import { envOf } from './shared'

function callbackPromise<T>(invoke: (cb: (err: unknown, data: unknown) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    invoke((err, data) => {
      if (err) reject(err)
      else resolve(data as T)
    })
  })
}

function providerError(err: unknown): AnalyticsProviderError {
  const status = (err as { response?: { status?: number }; status?: number })?.response?.status
    ?? (err as { status?: number })?.status
  const rawMessage = typeof (err as { message?: unknown })?.message === 'string'
    ? String((err as { message: string }).message)
    : 'Tumblr request failed'
  return new AnalyticsProviderError(
    `Tumblr request failed${status ? ` (HTTP ${status})` : ''}: ${rawMessage.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 180)}`,
    {
      status,
      code: status === 429 ? 'rate_limited' : status ? `http_${status}` : 'tumblr_error',
      retryAfterMs: status === 429 ? 60_000 : undefined,
      definitive: typeof status === 'number' && status >= 400 && status < 500 && status !== 429,
    },
  )
}

function unwrapResponse(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object') return {}
  const record = data as Record<string, unknown>
  const inner = record.response
  return inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : record
}

async function fetchTumblr(context: CollectorContext): Promise<CollectorCollectionResult> {
  const env = envOf(context)
  const consumerKey = env.TUMBLR_CONSUMER_KEY?.trim()
  const consumerSecret = env.TUMBLR_CONSUMER_SECRET?.trim()
  if (!consumerKey || !consumerSecret) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_tumblr_consumer_credentials', message: 'Tumblr consumer key/secret are not configured.' }],
    }
  }
  const token = decryptSecret(context.account.accessToken)
  const tokenSecret = decryptSecret(context.account.refreshToken ?? '')
  if (!token || !tokenSecret) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_tumblr_tokens', message: 'Tumblr OAuth tokens are missing.' }],
    }
  }
  let client: TumblrClientLike
  if (context.tumblrClientFactory) {
    client = context.tumblrClientFactory({ consumerKey, consumerSecret, token, tokenSecret })
  } else {
    const { createClient } = await import('tumblr.js')
    client = createClient({
      consumer_key: consumerKey,
      consumer_secret: consumerSecret,
      token,
      token_secret: tokenSecret,
    }) as unknown as TumblrClientLike
  }

  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const accountSnapshots: NormalizedAccountSnapshot[] = []
  const content: NormalizedContentRecord[] = []
  const contentMetrics: NormalizedContentMetric[] = []
  const warnings: Array<{ code: string; message: string }> = []
  let httpRequests = 0

  httpRequests++
  let userInfo: unknown
  try {
    userInfo = await callbackPromise<unknown>(cb => client.userInfo(cb))
  } catch (error) {
    throw providerError(error)
  }
  const user = unwrapResponse(userInfo).user as { blogs?: Array<Record<string, unknown>> } | undefined
  const blogs = Array.isArray(user?.blogs) ? user.blogs : []
  const blogName = context.account.externalId
  const blog = blogs.find(item => item?.name === blogName)
  const followers = mapProviderMetric('TUMBLR', 'userInfo.blogs.followers', blog?.followers)
  if (followers) {
    accountSnapshots.push({ ...followers, snapshotDate, capturedAt: now.toISOString() })
  } else {
    warnings.push({ code: 'followers_unavailable', message: 'Tumblr user/info did not include a followers count for this blog.' })
  }

  const maxPagesRaw = Number(env.ANALYTICS_TUMBLR_MAX_PAGES)
  const maxPages = Number.isFinite(maxPagesRaw) && maxPagesRaw > 0 ? Math.min(10, Math.floor(maxPagesRaw)) : (context.mode === 'BACKFILL' ? 5 : 2)
  let offset = context.mode === 'BACKFILL' && context.cursor ? Number(context.cursor) : 0
  if (!Number.isFinite(offset) || offset < 0) offset = 0
  let cursorAfter: string | null = null

  for (let page = 0; page < maxPages; page++) {
    httpRequests++
    let postsResponse: unknown
    try {
      postsResponse = await callbackPromise<unknown>(cb => client.blogPosts(blogName, { limit: 20, offset }, cb))
    } catch (error) {
      throw providerError(error)
    }
    const response = unwrapResponse(postsResponse)
    const posts = Array.isArray(response.posts) ? response.posts as Array<Record<string, unknown>> : []
    if (posts.length === 0) {
      cursorAfter = null
      break
    }
    for (const post of posts) {
      const id = post.id_string ?? post.id
      if (typeof id !== 'string' && typeof id !== 'number') continue
      const providerContentId = String(id)
      const timestamp = typeof post.timestamp === 'number' ? post.timestamp : null
      const publishedAt = timestamp ? new Date(timestamp * 1000).toISOString() : null
      const caption = typeof post.summary === 'string'
        ? post.summary
        : (typeof post.title === 'string' ? post.title : null)
      content.push({
        providerContentId,
        providerUrl: typeof post.post_url === 'string' ? post.post_url : null,
        caption,
        mediaType: typeof post.type === 'string' ? post.type : null,
        publishedAt,
        source: 'HISTORICAL',
        metadata: { timestamp },
      })
      const noteCount = mapProviderMetric('TUMBLR', 'blogPosts.note_count', post.note_count)
      if (noteCount) {
        contentMetrics.push({ ...noteCount, providerContentId, snapshotDate })
      }
    }
    offset += posts.length
    if (posts.length < 20) {
      cursorAfter = null
      break
    }
    cursorAfter = String(offset)
  }

  return {
    accountSnapshots,
    dailyMetrics: [],
    content,
    contentMetrics,
    cursorAfter: context.mode === 'BACKFILL' ? cursorAfter : null,
    httpRequests,
    warnings,
    metadata: { blog: blogName, collectedAt: snapshotDate, posts: content.length },
  }
}

export const tumblrCollector: AnalyticsCollector = {
  id: 'tumblr',
  providerKey: 'TUMBLR',
  async collect(context) {
    return fetchTumblr(context)
  },
}
