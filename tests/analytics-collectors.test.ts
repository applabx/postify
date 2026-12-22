import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encryptSecret } from '../lib/secrets'
import { linkedInApiVersion } from '../lib/oauth/linkedin'
import { linkedInPageCollector, linkedInPersonalCollector } from '../lib/analytics/collectors/linkedin'
import { blueskyCollector } from '../lib/analytics/collectors/bluesky'
import { telegramCollector } from '../lib/analytics/collectors/telegram'
import { tumblrCollector } from '../lib/analytics/collectors/tumblr'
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
  assert.ok(requests[1].url.includes('timeIntervals.timeGranularityType=DAY'))
  assert.ok(requests[1].url.includes(`timeIntervals.timeRange.start=${Date.parse('2026-12-20T00:00:00Z')}`))
  assert.ok(requests[1].url.includes(`timeIntervals.timeRange.end=${Date.parse('2026-12-22T00:00:00Z')}`))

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
  const personalWithScope = await linkedInPersonalCollector.collect({
    account: account({ accountType: 'PERSONAL', pageId: null, externalId: 'member-1', scopes: ['r_member_postAnalytics'] }),
    window: { startDate: '2026-12-01', endDate: '2026-12-22' },
    mode: 'INCREMENTAL',
    fetchImpl,
    env: {},
  })
  assert.ok('skipped' in personalWithScope)
  if ('skipped' in personalWithScope) assert.equal(personalWithScope.reasonCode, 'collector_not_verified_live')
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
