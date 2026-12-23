import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encryptSecret } from '../lib/secrets'
import { linkedInApiVersion } from '../lib/oauth/linkedin'
import { linkedInPageCollector, linkedInPersonalCollector } from '../lib/analytics/collectors/linkedin'
import { blueskyCollector } from '../lib/analytics/collectors/bluesky'
import { telegramCollector } from '../lib/analytics/collectors/telegram'
import { tumblrCollector } from '../lib/analytics/collectors/tumblr'
import { pinterestCollector } from '../lib/analytics/collectors/pinterest'
import type { TumblrClientLike } from '../lib/analytics/collectors/shared'
import { analyticsFetchJson } from '../lib/analytics/http'
import { AnalyticsProviderError, type AnalyticsAccountLike } from '../lib/analytics/types'

process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-collector-test-key'

function account(overrides: Partial<AnalyticsAccountLike> = {}): AnalyticsAccountLike {
  return {
    id: 'acc-1',
    userId: 'user-1',
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    externalId: '123456',
    name: 'Example Page',
    pageId: 'urn:li:organization:123456',
    accessToken: encryptSecret('li-access-token-secret'),
    refreshToken: null,
    tokenExpiry: new Date(Date.now() + 86_400_000),
    scopes: [],
    isActive: true,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

test('LinkedIn Page collector maps official stats shapes and preserves provider metric names', async () => {
  const requests: Array<{ url: string; headers: Record<string, string> }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    requests.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
    if (url.includes('/v2/networkSizes/')) return jsonResponse({ firstDegreeSize: 4321 })
    if (url.includes('/rest/organizationalEntityFollowerStatistics')) {
      return jsonResponse({
        elements: [
          { timeRange: { start: Date.parse('2026-12-20T00:00:00Z') }, followerGains: { organicFollowerGain: 12, paidFollowerGain: 3 } },
          { timeRange: { start: Date.parse('2026-12-21T00:00:00Z') }, followerGains: { organicFollowerGain: 8, paidFollowerGain: 0 } },
        ],
      })
    }
    if (url.includes('/rest/organizationalEntityShareStatistics')) {
      return jsonResponse({
        elements: [
          {
            timeRange: { start: Date.parse('2026-12-20T00:00:00Z') },
            totalShareStatistics: {
              impressionCount: 1000,
              uniqueImpressionsCount: 700,
              likeCount: 50,
              commentCount: 5,
              shareCount: 4,
              clickCount: 20,
              engagement: 0.079,
            },
          },
        ],
      })
    }
    if (url.includes('/rest/organizationPageStatistics')) {
      return jsonResponse({
        elements: [
          { timeRange: { start: Date.parse('2026-12-20T00:00:00Z') }, totalPageStatistics: { views: { allPageViews: { pageViews: 333 } } } },
        ],
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }

  const result = await linkedInPageCollector.collect({
    account: account(),
    window: { startDate: '2026-12-20', endDate: '2026-12-21' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: { LINKEDIN_API_VERSION: '202611' },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.httpRequests, 4)
  assert.equal(requests.length, 4)
  assert.ok(requests.every(request => request.headers.Authorization === 'Bearer li-access-token-secret'))
  assert.ok(requests.every(request => request.headers['Linkedin-Version'] === linkedInApiVersion('202611')))
  assert.ok(requests[0].url.includes(encodeURIComponent('urn:li:organization:123456')))
  const followerQuery = new URL(requests[1].url).searchParams
  assert.equal(
    followerQuery.get('timeIntervals'),
    `(timeRange:(start:${Date.parse('2026-12-20T00:00:00Z')},end:${Date.parse('2026-12-22T00:00:00Z')}),timeGranularityType:DAY)`,
    'LinkedIn versioned APIs require Rest.li 2.0 tuple syntax for timeIntervals',
  )

  const followers = result.accountSnapshots.find(item => item.metricKey === 'FOLLOWERS')
  assert.equal(followers?.value, 4321)
  assert.equal(followers?.snapshotDate, '2026-12-22')
  assert.equal(followers?.providerMetric, 'networkSizes.firstDegreeSize')

  const byDate = result.dailyMetrics.filter(item => item.metricDate === '2026-12-20')
  const values = Object.fromEntries(byDate.map(item => [`${item.metricKey}:${item.providerMetric}`, item]))
  assert.equal(values['IMPRESSIONS:organizationalEntityShareStatistics.impressionCount']?.value, 1000)
  assert.equal(values['REACH:organizationalEntityShareStatistics.uniqueImpressionsCount']?.value, 700)
  assert.equal(values['REACH:organizationalEntityShareStatistics.uniqueImpressionsCount']?.isEstimated, true)
  assert.equal(values['LIKES:organizationalEntityShareStatistics.likeCount']?.value, 50)
  assert.equal(values['COMMENTS:organizationalEntityShareStatistics.commentCount']?.value, 5)
  assert.equal(values['SHARES:organizationalEntityShareStatistics.shareCount']?.value, 4)
  assert.equal(values['LINK_CLICKS:organizationalEntityShareStatistics.clickCount']?.value, 20)
  const derived = values['ENGAGEMENTS:organizationalEntityShareStatistics.derivedEngagement']
  assert.equal(derived?.value, 79, 'LinkedIn organic engagement composition: clicks + likes + comments + shares')
  assert.equal(derived?.source, 'DERIVED')
  assert.deepEqual(derived?.metadata?.components, { clickCount: 20, likeCount: 50, commentCount: 5, shareCount: 4 })
  assert.equal(values['PROFILE_VIEWS:organizationPageStatistics.views.allPageViews.pageViews']?.value, 333)

  const gains = result.dailyMetrics.filter(item => item.metricKey === 'FOLLOWER_GAINS' && item.metricDate === '2026-12-21')
  assert.deepEqual(gains.map(item => item.value).sort((a, b) => a - b), [0, 8], 'explicit zero paid gain preserved')

  // 403 on one endpoint records a warning and still returns other metrics.
  const partialFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url.includes('/rest/organizationPageStatistics')) return jsonResponse({ message: 'forbidden' }, 403)
    return fakeFetch(input, init)
  }
  const partial = await linkedInPageCollector.collect({
    account: account(),
    window: { startDate: '2026-12-20', endDate: '2026-12-21' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: partialFetch,
    env: {},
  })
  assert.ok(!('skipped' in partial))
  if (!('skipped' in partial)) {
    assert.equal(partial.warnings?.[0]?.code, 'page_statistics_forbidden')
    assert.ok(partial.dailyMetrics.some(item => item.metricKey === 'IMPRESSIONS'))
  }

  // 401 propagates as a failure.
  const unauthorized: typeof fetch = async () => jsonResponse({ message: 'invalid token' }, 401)
  await assert.rejects(
    () => linkedInPageCollector.collect({
      account: account(),
      window: { startDate: '2026-12-20', endDate: '2026-12-21' },
      mode: 'INCREMENTAL',
      fetchImpl: unauthorized,
      env: {},
    }),
    (error: unknown) => error instanceof AnalyticsProviderError && error.status === 401,
  )
})

test('LinkedIn collectors skip safely without calling provider when scope guard is not satisfied', async () => {
  let calls = 0
  const fetchImpl: typeof fetch = async () => { calls++; throw new Error('must not be called') }
  const personal = await linkedInPersonalCollector.collect({
    account: account({ accountType: 'PERSONAL', pageId: null, externalId: 'member-1' }),
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    fetchImpl,
    env: {},
  })
  assert.ok('skipped' in personal)
  if ('skipped' in personal) {
    assert.equal(personal.reasonCode, 'missing_scope:r_member_postAnalytics')
    assert.equal(personal.httpRequests, 0)
  }
  const noUrn = await linkedInPageCollector.collect({
    account: account({ pageId: null, externalId: 'bad-id' }),
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    fetchImpl,
    env: {},
  })
  assert.equal('skipped' in noUrn, false)
  if (!('skipped' in noUrn)) assert.equal(noUrn.warnings?.[0]?.code, 'missing_organization_urn')
  assert.equal(calls, 0)
})

test('Bluesky collector fetches public profile and paginated authored feed, skipping replies/reposts', async () => {
  let pageCalls = 0
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('app.bsky.actor.getProfile')) {
      return jsonResponse({ did: 'did:plc:fixture', handle: 'fixture.bsky.social', followersCount: 1234, postsCount: 50 })
    }
    if (url.includes('app.bsky.feed.getAuthorFeed')) {
      pageCalls++
      if (pageCalls === 1) {
        return jsonResponse({
          cursor: 'cursor-page-2',
          feed: [
            {
              post: {
                uri: 'at://did:plc:fixture/app.bsky.feed.post/post1',
                cid: 'cid1',
                author: { did: 'did:plc:fixture' },
                record: { text: 'First original post', createdAt: '2026-12-20T10:00:00Z' },
                likeCount: 10, repostCount: 2, replyCount: 3, quoteCount: 1,
              },
            },
            { reason: { $type: 'app.bsky.feed.defs#reasonRepost' }, post: { uri: 'at://did:plc:fixture/app.bsky.feed.post/repost1', author: { did: 'did:plc:fixture' } } },
            { post: { uri: 'at://did:plc:fixture/app.bsky.feed.post/reply1', author: { did: 'did:plc:fixture' }, record: { text: 'reply', reply: { parent: {} } } } },
            { post: { uri: 'at://did:plc:fixture/app.bsky.feed.post/other1', author: { did: 'did:plc:other' }, record: { text: 'other' } } },
          ],
        })
      }
      return jsonResponse({
        feed: [
          {
            post: {
              uri: 'at://did:plc:fixture/app.bsky.feed.post/post2',
              cid: 'cid2',
              author: { did: 'did:plc:fixture' },
              record: { text: 'Second post without quote count', createdAt: '2026-12-19T10:00:00Z' },
              likeCount: 5, repostCount: 1, replyCount: 0,
            },
          },
        ],
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }

  const result = await blueskyCollector.collect({
    account: account({
      platform: 'BLUESKY', accountType: 'PERSONAL', externalId: 'did:plc:fixture',
      pageId: null, accessToken: '', handle: 'fixture.bsky.social',
    }),
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'BACKFILL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: { ANALYTICS_BLUESKY_MAX_PAGES: '3' },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 1234)
  assert.equal(result.accountSnapshots[0].providerMetric, 'actor.getProfile.followersCount')
  assert.equal(pageCalls, 2)
  assert.equal(result.content.length, 2, 'skips repost, reply and other-author items')
  assert.equal(result.content[0].providerContentId, 'at://did:plc:fixture/app.bsky.feed.post/post1')
  assert.equal(result.content[0].providerUrl, 'https://bsky.app/profile/fixture.bsky.social/post/post1')
  const post1Metrics = result.contentMetrics.filter(item => item.providerContentId.endsWith('/post1'))
  const p1Map = Object.fromEntries(post1Metrics.map(item => [item.providerMetric, item.value]))
  assert.equal(p1Map['post.likeCount'], 10)
  assert.equal(p1Map['post.replyCount'], 3)
  assert.equal(p1Map['post.repostCount'], 2)
  assert.equal(p1Map['post.quoteCount'], 1)
  assert.equal(p1Map['post.derivedEngagement'], 16)
  const post2Metrics = result.contentMetrics.filter(item => item.providerContentId.endsWith('/post2'))
  assert.equal(post2Metrics.some(item => item.metricKey === 'ENGAGEMENTS'), false, 'no fabricated derived engagement when a component is missing')
  assert.equal(post2Metrics.find(item => item.providerMetric === 'post.replyCount')?.value, 0, 'explicit zero preserved')
  assert.equal(result.cursorAfter, null, 'feed had no cursor on final page')
})

test('Bluesky 429 respects Retry-After and surfaces a rate-limit error', async () => {
  const fakeFetch: typeof fetch = async () => jsonResponse({ error: 'Rate limit exceeded' }, 429, { 'Retry-After': '120' })
  await assert.rejects(
    () => blueskyCollector.collect({
      account: account({ platform: 'BLUESKY', accountType: 'PERSONAL', externalId: 'did:plc:fixture', pageId: null, accessToken: '' }),
      window: { startDate: '2026-12-01', endDate: '2026-12-22' },
      mode: 'INCREMENTAL',
      fetchImpl: fakeFetch,
      env: {},
    }),
    (error: unknown) => error instanceof AnalyticsProviderError && error.code === 'rate_limited' && error.retryAfterMs === 120_000,
  )
})

test('Telegram collector reads channel member count only and never leaks the bot token', async () => {
  const botToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh'
  let seenBody = ''
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    assert.match(url, /\/bot123456789:/)
    assert.equal(init?.method, 'POST')
    seenBody = String(init?.body ?? '')
    return jsonResponse({ ok: true, result: 4321 })
  }
  const result = await telegramCollector.collect({
    account: account({
      platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: '-1001234567890', pageId: '-1001234567890',
      accessToken: encryptSecret(botToken), tokenExpiry: null,
    }),
    window: { startDate: '2026-12-22', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
  })
  assert.ok(!('skipped' in result))
  if (!('skipped' in result)) {
    assert.deepEqual(JSON.parse(seenBody), { chat_id: '-1001234567890' })
    assert.equal(result.accountSnapshots.length, 1)
    assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
    assert.equal(result.accountSnapshots[0].value, 4321)
    assert.equal(result.accountSnapshots[0].providerMetric, 'getChatMemberCount')
    assert.equal(result.dailyMetrics.length, 0, 'Bot API exposes no post metrics')
  }

  const limitedFetch: typeof fetch = async () => jsonResponse({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 30 } })
  await assert.rejects(
    () => telegramCollector.collect({
      account: account({
        platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: '-1001234567890', pageId: null,
        accessToken: encryptSecret(botToken), tokenExpiry: null,
      }),
      window: { startDate: '2026-12-22', endDate: '2026-12-22' },
      mode: 'INCREMENTAL',
      fetchImpl: limitedFetch,
      env: {},
    }),
    (error: unknown) => {
      if (!(error instanceof AnalyticsProviderError)) return false
      assert.equal(error.code, 'rate_limited')
      assert.equal(error.retryAfterMs, 30_000)
      assert.ok(!error.message.includes(botToken), 'error message must not leak bot token')
      return true
    },
  )
})

test('Tumblr collector maps follower snapshot and note_count as provider-defined engagement', async () => {
  const calls: Array<{ method: string; blog?: string; params?: Record<string, unknown> }> = []
  const client: TumblrClientLike = {
    userInfo(cb) {
      calls.push({ method: 'userInfo' })
      cb(null, { user: { blogs: [{ name: 'fixture.tumblr.com', followers: 777 }] } })
    },
    blogPosts(blog, params, cb) {
      calls.push({ method: 'blogPosts', blog, params })
      const offset = Number(params.offset ?? 0)
      if (offset === 0) {
        cb(null, {
          response: {
            posts: Array.from({ length: 20 }, (_, index) => ({
              id_string: String(index + 1),
              note_count: 10 + index,
              timestamp: 1766300000 + index,
              summary: `Post ${index + 1}`,
              type: 'text',
              post_url: `https://fixture.tumblr.com/post/${index + 1}`,
            })),
          },
        })
      } else {
        cb(null, { response: { posts: [] } })
      }
    },
  }
  const result = await tumblrCollector.collect({
    account: account({
      platform: 'TUMBLR', accountType: 'BLOG', externalId: 'fixture.tumblr.com', pageId: null,
      accessToken: encryptSecret('token'), refreshToken: encryptSecret('token-secret'),
    }),
    window: { startDate: '2026-12-22', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    env: { TUMBLR_CONSUMER_KEY: 'key', TUMBLR_CONSUMER_SECRET: 'secret', ANALYTICS_TUMBLR_MAX_PAGES: '2' },
    tumblrClientFactory: () => client,
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 777)
  assert.equal(result.accountSnapshots[0].providerMetric, 'userInfo.blogs.followers')
  assert.equal(result.content.length, 20)
  assert.equal(result.content[0].source, 'HISTORICAL')
  assert.equal(result.contentMetrics.length, 20)
  assert.equal(result.contentMetrics[0].metricKey, 'ENGAGEMENTS')
  assert.equal(result.contentMetrics[0].providerMetric, 'blogPosts.note_count')
  assert.equal(result.contentMetrics[0].isEstimated, true)
  assert.ok(calls.some(call => call.method === 'blogPosts' && call.params?.offset === 20), 'paginates when full page returned')
})

test('analyticsFetchJson sanitizes provider errors and does not leak credentials', async () => {
  const fakeFetch: typeof fetch = async () => jsonResponse({
    error: { message: 'bad token Bearer super-secret-token bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh' },
  }, 401)
  await assert.rejects(
    () => analyticsFetchJson('https://example.invalid/x', { provider: 'TestProvider', fetchImpl: fakeFetch }),
    (error: unknown) => {
      if (!(error instanceof AnalyticsProviderError)) return false
      assert.equal(error.status, 401)
      assert.equal(error.definitive, true)
      assert.ok(!error.message.includes('super-secret-token'))
      assert.ok(!error.message.includes('bot123456:'))
      assert.ok(!error.message.includes('https://example.invalid'))
      return true
    },
  )
})


test('LinkedIn Page collector discovers historical posts and maps per-post lifetime statistics without double counting org metrics', async () => {
  const urls: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    urls.push(url)
    if (url.includes('/v2/networkSizes/')) return jsonResponse({ firstDegreeSize: 5000 })
    if (url.includes('/rest/organizationalEntityFollowerStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationPageStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationalEntityShareStatistics')) {
      if (url.includes('timeIntervals')) return jsonResponse({ elements: [] })
      if (url.includes('shares=')) {
        assert.ok(url.includes('urn%3Ali%3Ashare%3Arecent') || url.includes('urn%3Ali%3Ashare%3Arecent'))
        return jsonResponse({
          elements: [
            {
              organizationalEntity: 'urn:li:organization:123456',
              share: 'urn:li:share:new1',
              totalShareStatistics: {
                clickCount: 5, commentCount: 2, likeCount: 20, shareCount: 1,
                impressionCount: 500, uniqueImpressionsCount: 300, engagement: 0.056,
              },
            },
          ],
        })
      }
      if (url.includes('ugcPosts')) {
        return jsonResponse({
          elements: [
            {
              organizationalEntity: 'urn:li:organization:123456',
              ugcPost: 'urn:li:ugcPost:ugc1',
              totalShareStatistics: {
                clickCount: 0, commentCount: 0, likeCount: 5, shareCount: 0,
                impressionCount: 100,
              },
            },
          ],
        })
      }
    }
    throw new Error(`unexpected URL ${url}`)
  }
  let capturedOptions: { maxPages?: number; stopAtId?: string } | undefined
  let capturedAccountId = ''
  const historyFetcher = async (token: string, providerAccountId: string, options?: { maxPages?: number; stopAtId?: string }) => {
    assert.equal(token, 'li-access-token-secret')
    capturedAccountId = providerAccountId
    capturedOptions = options
    return {
      items: [
        { providerPublicationId: 'urn:li:share:recent', caption: 'Recent known', publishedAt: '2026-12-21T10:00:00Z', url: 'https://www.linkedin.com/feed/update/urn:li:share:recent', mediaIds: [], mediaType: 'text' },
        { providerPublicationId: 'urn:li:share:new1', caption: 'New post', publishedAt: '2026-12-20T10:00:00Z', url: 'https://www.linkedin.com/feed/update/urn:li:share:new1', mediaIds: ['urn:li:image:1'], mediaType: 'image' },
        { providerPublicationId: 'urn:li:ugcPost:ugc1', caption: 'UGC post', publishedAt: '2026-12-15T10:00:00Z', url: 'https://www.linkedin.com/feed/update/urn:li:ugcPost:ugc1', mediaIds: [], mediaType: 'text' },
        { providerPublicationId: 'urn:li:activity:999', caption: 'Unsupported stats id', publishedAt: '2026-12-14T10:00:00Z', url: null, mediaIds: [], mediaType: 'text' },
      ],
      coverage: { pages: 1, retrieved: 4 },
    }
  }

  const result = await linkedInPageCollector.collect({
    account: account(),
    window: { startDate: '2026-12-20', endDate: '2026-12-21' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
    recentContent: [{ providerContentId: 'urn:li:share:recent' }],
    linkedInHistoryFetcher: historyFetcher,
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(capturedAccountId, '123456')
  assert.equal(capturedOptions?.maxPages, 2)
  assert.equal(capturedOptions?.stopAtId, 'urn:li:share:recent')
  assert.equal(result.content.length, 4)
  assert.equal(result.content.find(item => item.providerContentId === 'urn:li:share:new1')?.source, 'HISTORICAL')
  assert.equal(result.httpRequests, 7, '4 page/org requests + 1 history page + 2 post stat batches')
  assert.equal((result.metadata?.posts as { discovered?: number } | undefined)?.discovered, 4)
  assert.equal((result.metadata?.posts as { statsReturned?: number } | undefined)?.statsReturned, 2)

  const shareMetrics = result.contentMetrics.filter(item => item.providerContentId === 'urn:li:share:new1')
  const shareMap = Object.fromEntries(shareMetrics.map(item => [item.providerMetric, item]))
  assert.equal(shareMap['postShareStatistics.impressionCount']?.value, 500)
  assert.equal(shareMap['postShareStatistics.uniqueImpressionsCount']?.metricKey, 'REACH')
  assert.equal(shareMap['postShareStatistics.likeCount']?.value, 20)
  assert.equal(shareMap['postShareStatistics.commentCount']?.value, 2)
  assert.equal(shareMap['postShareStatistics.shareCount']?.value, 1)
  assert.equal(shareMap['postShareStatistics.clickCount']?.value, 5)
  assert.equal(shareMap['postShareStatistics.derivedEngagement']?.value, 28)
  assert.equal(shareMap['postShareStatistics.derivedEngagement']?.source, 'DERIVED')
  assert.equal(shareMap['postShareStatistics.engagement']?.value, 0.056)
  assert.equal(shareMap['postShareStatistics.engagement']?.metricKey, 'ENGAGEMENT_RATE')
  assert.equal(result.dailyMetrics.some(item => item.metricKey === 'IMPRESSIONS'), false, 'post lifetime stats are not mixed into org daily flows')

  const ugcMetrics = result.contentMetrics.filter(item => item.providerContentId === 'urn:li:ugcPost:ugc1')
  const ugcMap = Object.fromEntries(ugcMetrics.map(item => [item.providerMetric, item]))
  assert.equal(ugcMap['postShareStatistics.derivedEngagement']?.value, 5)
  assert.equal(ugcMap['derived:postShareStatistics.engagement']?.value, 0.05)
  assert.equal(ugcMap['derived:postShareStatistics.engagement']?.metricKey, 'ENGAGEMENT_RATE')
  assert.equal(result.contentMetrics.some(item => item.providerContentId === 'urn:li:activity:999'), false)
  assert.equal(result.contentMetrics.some(item => item.providerContentId === 'urn:li:share:recent'), false, 'missing stats element is not fabricated as zero')
  assert.ok(urls.some(url => url.includes('shares=') && url.includes('urn%3Ali%3Ashare%3Arecent')))
  assert.ok(urls.some(url => url.includes('ugcPosts[0]=urn%3Ali%3AugcPost%3Augc1')))
})

test('LinkedIn Page backfill resumes historical posts from cursor offset and returns next cursor', async () => {
  let seenOffset: number | undefined
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('/v2/networkSizes/')) return jsonResponse({})
    if (url.includes('/rest/organizationalEntityFollowerStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationalEntityShareStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationPageStatistics')) return jsonResponse({ elements: [] })
    throw new Error(`unexpected URL ${url}`)
  }
  const result = await linkedInPageCollector.collect({
    account: account(),
    window: { startDate: '2026-12-20', endDate: '2026-12-21' },
    mode: 'BACKFILL',
    cursor: '100',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
    linkedInHistoryFetcher: async (_token, _id, options) => {
      seenOffset = options?.startOffset
      return { items: [], coverage: { pages: 2, nextStart: 300 } }
    },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(seenOffset, 100)
  assert.equal(result.cursorAfter, '300')
  assert.equal(result.httpRequests, 6, '4 org/page requests + 2 history pages')
})

test('Pinterest collector dedupes sibling board rows, discovers pins and maps guarded analytics', async () => {
  const requests: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    requests.push(url)
    if (url.endsWith('/user_account')) {
      return jsonResponse({ id: 'u1', username: 'fixture', follower_count: 2500, following_count: 12 })
    }
    if (url.includes('/user_account/analytics')) {
      assert.ok(url.includes('start_date=2026-12-01') && url.includes('end_date=2026-12-22'))
      return jsonResponse({
        IMPRESSION: {
          daily_metrics: [
            { date: '2026-12-20', data_status: 'READY', metrics: { IMPRESSION: 1200, SAVE: 12, PIN_CLICK: 3, OUTBOUND_CLICK: 5, ENGAGEMENT: 40 } },
            { date: '2026-12-21', data_status: 'PROCESSING', metrics: { IMPRESSION: 0, SAVE: 0, PIN_CLICK: 0, OUTBOUND_CLICK: 0, ENGAGEMENT: 0 } },
          ],
        },
        SAVE: { daily_metrics: [{ date: '2026-12-20', data_status: 'READY', metrics: { SAVE: 12 } }] },
      })
    }
    if (url.includes('/boards?')) {
      return jsonResponse({ items: [{ id: 'b1', name: 'Board 1' }, { id: 'b2', name: 'Board 2' }], bookmark: null })
    }
    if (url.includes('/boards/b1/pins')) {
      return jsonResponse({
        items: [
          { id: 'p1', title: 'Pin 1', created_at: '2026-12-10T00:00:00Z', creative_type: 'REGULAR' },
          { id: 'p2', description: 'Old pin', created_at: '2026-11-20T00:00:00Z', creative_type: 'REGULAR' },
        ],
        bookmark: null,
      })
    }
    if (url.includes('/boards/b2/pins')) {
      return jsonResponse({
        items: [
          { id: 'p3', title: 'Video pin', created_at: '2026-12-15T00:00:00Z', creative_type: 'VIDEO' },
          { id: 'p1', title: 'Duplicate pin on another board', created_at: '2026-12-10T00:00:00Z' },
        ],
        bookmark: null,
      })
    }
    if (url.includes('/pins/p1/analytics')) {
      return jsonResponse({
        p1: {
          summary_metrics: { IMPRESSION: 300, SAVE: 4, PIN_CLICK: 2, OUTBOUND_CLICK: 1 },
          lifetime_metrics: { TOTAL_COMMENTS: 3, TOTAL_REACTIONS: 7 },
        },
      })
    }
    if (url.includes('/pins/p2/analytics')) {
      assert.ok(url.includes('start_date=2026-12-01'), 'created_at before window is not clamped forward')
      return jsonResponse({ p2: { lifetime_metrics: { IMPRESSION: 50, SAVE: 1 } } })
    }
    if (url.includes('/pins/p3/analytics')) {
      assert.ok(url.includes('start_date=2026-12-15'), 'window starts at pin creation date when newer than window')
      assert.ok(url.includes('VIDEO_MRC_VIEW'))
      return jsonResponse({
        p3: {
          summary_metrics: { IMPRESSION: 800, VIDEO_MRC_VIEW: 420, SAVE: 9, PIN_CLICK: 4, OUTBOUND_CLICK: 2 },
        },
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }

  const canonical = account({
    id: 'pin-canonical',
    platform: 'PINTEREST',
    accountType: 'BOARD',
    externalId: 'b1',
    pageId: 'b1',
    name: 'Pinterest board 1',
    scopes: ['pins:read', 'pins:write', 'boards:read', 'boards:write', 'user_accounts:read'],
  })
  const result = await pinterestCollector.collect({
    account: canonical,
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
    recentContent: [{ providerContentId: 'p2' }],
    pinterestOwnerGroup: { canonicalAccountId: 'pin-canonical', accountIds: ['pin-canonical', 'pin-sibling'] },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots.length, 1)
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 2500)
  assert.equal(result.accountSnapshots[0].providerMetric, 'userAccount.follower_count')
  assert.equal(result.dailyMetrics.length, 5, 'READY day metrics mapped; PROCESSING day skipped; duplicate payload entries deduped')
  const byMetric = Object.fromEntries(result.dailyMetrics.map(item => [item.metricKey, item]))
  assert.equal(byMetric.IMPRESSIONS?.value, 1200)
  assert.equal(byMetric.IMPRESSIONS?.metricDate, '2026-12-20')
  assert.equal(byMetric.ENGAGEMENTS?.value, 40)
  assert.equal(byMetric.SAVES?.value, 12)
  assert.equal(byMetric.PIN_CLICKS?.value, 3)
  assert.equal(byMetric.LINK_CLICKS?.value, 5)
  assert.equal(result.dailyMetrics.some(item => item.metricDate === '2026-12-21'), false)
  assert.equal(result.content.length, 3, 'pins deduped across boards')
  const p1 = result.contentMetrics.filter(item => item.providerContentId === 'p1')
  const p1Map = Object.fromEntries(p1.map(item => [item.providerMetric, item]))
  assert.equal(p1Map['pinAnalytics.IMPRESSION']?.value, 300)
  assert.equal(p1Map['pinAnalytics.SAVE']?.value, 4)
  assert.equal(p1Map['pinAnalytics.PIN_CLICK']?.metricKey, 'PIN_CLICKS')
  assert.equal(p1Map['pinAnalytics.OUTBOUND_CLICK']?.metricKey, 'LINK_CLICKS')
  assert.equal(p1Map['pinAnalytics.TOTAL_COMMENTS']?.value, 3)
  assert.equal(p1Map['pinAnalytics.TOTAL_REACTIONS']?.value, 7)
  const p3Map = Object.fromEntries(result.contentMetrics.filter(item => item.providerContentId === 'p3').map(item => [item.providerMetric, item]))
  assert.equal(p3Map['pinAnalytics.VIDEO_MRC_VIEW']?.metricKey, 'VIDEO_VIEWS')
  assert.equal(p3Map['pinAnalytics.VIDEO_MRC_VIEW']?.value, 420)
  assert.equal(result.metadata?.discoveredPins, 3)
  assert.equal(result.metadata?.pinAnalyticsReturned, 3)

  // Duplicate board row is skipped without any provider request.
  let siblingCalls = 0
  const siblingFetch: typeof fetch = async () => { siblingCalls++; throw new Error('must not be called') }
  const sibling = await pinterestCollector.collect({
    account: { ...canonical, id: 'pin-sibling', externalId: 'b2', pageId: 'b2', name: 'Pinterest board 2' },
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    fetchImpl: siblingFetch,
    env: {},
    pinterestOwnerGroup: { canonicalAccountId: 'pin-canonical', accountIds: ['pin-canonical', 'pin-sibling'] },
  })
  assert.ok('skipped' in sibling)
  if ('skipped' in sibling) {
    assert.equal(sibling.reasonCode, 'pinterest_account_deduplicated')
    assert.equal(sibling.httpRequests, 0)
  }
  assert.equal(siblingCalls, 0)

  // Missing scope guard makes no network request.
  const missingScope = await pinterestCollector.collect({
    account: { ...canonical, scopes: ['pins:read'] },
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    fetchImpl: siblingFetch,
    env: {},
  })
  assert.ok('skipped' in missingScope)
  if ('skipped' in missingScope) {
    assert.match(missingScope.reasonCode, /^missing_scope:/)
    assert.equal(missingScope.httpRequests, 0)
  }
  assert.equal(siblingCalls, 0)
})

test('Pinterest collector degrades to warnings on 403 and keeps permitted account metrics', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/user_account')) return jsonResponse({ id: 'u1', follower_count: 900 })
    if (url.includes('/user_account/analytics')) return jsonResponse({}, 403)
    if (url.includes('/boards?')) return jsonResponse({ message: 'forbidden' }, 403)
    if (url.includes('/boards/b1/pins')) return jsonResponse({ message: 'forbidden' }, 403)
    throw new Error(`unexpected URL ${url}`)
  }
  const result = await pinterestCollector.collect({
    account: account({
      id: 'pin-1', platform: 'PINTEREST', accountType: 'BOARD', externalId: 'b1', pageId: 'b1',
      name: 'Board', scopes: ['pins:read', 'boards:read', 'user_accounts:read'],
    }),
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots[0].value, 900)
  assert.deepEqual(result.warnings?.map(item => item.code).sort(), ['pinterest_account_analytics_forbidden', 'pinterest_board_pins_forbidden', 'pinterest_boards_forbidden'])
  assert.equal(result.dailyMetrics.length, 0)
  assert.equal(result.content.length, 0)
})

test('LinkedIn Page collector retries ugcPosts batch with raw URNs when encoded array form is rejected with HTTP 400', async () => {
  const urls: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    urls.push(url)
    if (url.includes('/v2/networkSizes/')) return jsonResponse({ firstDegreeSize: 10 })
    if (url.includes('/rest/organizationalEntityFollowerStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationPageStatistics')) return jsonResponse({ elements: [] })
    if (url.includes('/rest/organizationalEntityShareStatistics')) {
      if (url.includes('timeIntervals')) return jsonResponse({ elements: [] })
      if (url.includes('ugcPosts')) {
        if (url.includes('urn%3Ali%3AugcPost')) {
          return jsonResponse({ message: 'Multiple errors occurred during param validation.', errorDetails: [] }, 400)
        }
        assert.ok(url.includes('ugcPosts[0]=urn:li:ugcPost:ugc1'))
        return jsonResponse({
          elements: [{
            organizationalEntity: 'urn:li:organization:123456',
            ugcPost: 'urn:li:ugcPost:ugc1',
            totalShareStatistics: { clickCount: 0, commentCount: 0, likeCount: 4, shareCount: 0, impressionCount: 80 },
          }],
        })
      }
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const result = await linkedInPageCollector.collect({
    account: account(),
    window: { startDate: '2026-12-20', endDate: '2026-12-21' },
    mode: 'INCREMENTAL',
    now: new Date('2026-12-22T10:00:00Z'),
    fetchImpl: fakeFetch,
    env: {},
    linkedInHistoryFetcher: async () => ({
      items: [{ providerPublicationId: 'urn:li:ugcPost:ugc1', caption: 'UGC', publishedAt: '2026-12-20T10:00:00Z', url: null, mediaIds: [], mediaType: 'text' }],
      coverage: { pages: 1, retrieved: 1 },
    }),
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.deepEqual(result.warnings, [])
  assert.equal(urls.filter(url => url.includes('ugcPosts')).length, 2)
  assert.equal(result.httpRequests, 7, '4 org requests + 1 history page + 2 ugc stat attempts')
  assert.equal(result.contentMetrics.find(item => item.providerMetric === 'postShareStatistics.impressionCount')?.value, 80)
})
