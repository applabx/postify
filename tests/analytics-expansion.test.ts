import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encryptSecret } from '../lib/secrets'
import { linkedInPersonalCollector } from '../lib/analytics/collectors/linkedin'
import { threadsCollector } from '../lib/analytics/collectors/threads'
import { instagramCollector } from '../lib/analytics/collectors/instagram'
import { youtubeCollector } from '../lib/analytics/collectors/youtube'
import { tiktokCollector } from '../lib/analytics/collectors/tiktok'
import { AnalyticsProviderError, type AnalyticsAccountLike } from '../lib/analytics/types'

process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-expansion-test-key'

function account(overrides: Partial<AnalyticsAccountLike> = {}): AnalyticsAccountLike {
  return {
    id: 'acc-exp-1',
    userId: 'user-exp-1',
    platform: 'LINKEDIN',
    accountType: 'PERSONAL',
    externalId: 'member-123',
    name: 'Expansion account',
    handle: 'expansion',
    pageId: null,
    accessToken: encryptSecret('secret-access-token'),
    refreshToken: null,
    tokenExpiry: new Date(Date.now() + 86_400_000),
    scopes: [],
    isActive: true,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const WINDOW = { startDate: '2026-12-20', endDate: '2026-12-21' }
const NOW = new Date('2026-12-22T10:00:00Z')

test('LinkedIn Personal collector guards scope, maps daily member metrics and lifetime post analytics', async () => {
  const seen: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    seen.push(url.toString())
    if (url.pathname === '/rest/posts') {
      return jsonResponse({
        elements: [
          { id: 'urn:li:share:9001', commentary: 'Member post', publishedAt: Date.parse('2026-12-20T09:00:00Z') },
          { id: 'urn:li:activity:123', commentary: 'Unsupported id' },
        ],
      })
    }
    if (url.pathname === '/rest/memberCreatorPostAnalytics') {
      const queryType = url.searchParams.get('queryType') ?? ''
      const q = url.searchParams.get('q')
      if (q === 'me') {
        const values: Record<string, number> = { IMPRESSION: 500, REACTION: 24, COMMENT: 4, RESHARE: 3, POST_SAVE: 2 }
        return jsonResponse({
          elements: [{
            count: values[queryType] ?? 0,
            metricType: queryType,
            dateRange: { start: { year: 2026, month: 12, day: 20 } },
          }],
        })
      }
      const values: Record<string, number> = {
        IMPRESSION: 80, REACTION: 9, COMMENT: 2, RESHARE: 1, POST_SAVE: 1,
        LINK_CLICKS: 4, FOLLOWER_GAINED_FROM_CONTENT: 2, PROFILE_VIEW_FROM_CONTENT: 3,
      }
      return jsonResponse({ elements: [{ count: values[queryType] ?? 0, metricType: queryType }] })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const result = await linkedInPersonalCollector.collect({
    account: account({ scopes: ['r_member_postAnalytics'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    now: NOW,
    fetchImpl: fakeFetch,
    env: {},
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  const daily = Object.fromEntries(result.dailyMetrics.map(item => [item.metricKey, item]))
  assert.equal(daily.IMPRESSIONS.value, 500)
  assert.equal(daily.IMPRESSIONS.metricDate, '2026-12-20')
  assert.equal(daily.LIKES.value, 24)
  assert.equal(daily.COMMENTS.value, 4)
  assert.equal(daily.SHARES.value, 3)
  assert.equal(daily.SAVES.value, 2)
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0].providerContentId, 'urn:li:share:9001')
  const postContentMetrics = result.contentMetrics.filter(item => item.providerContentId === 'urn:li:share:9001')
  const metricMap = Object.fromEntries(postContentMetrics.map(item => [item.providerMetric, item]))
  assert.equal(metricMap['memberCreatorPostAnalytics.IMPRESSION']?.value, 80)
  assert.equal(metricMap['memberCreatorPostAnalytics.LINK_CLICKS']?.value, 4)
  assert.equal(metricMap['memberCreatorPostAnalytics.FOLLOWER_GAINED_FROM_CONTENT']?.metricKey, 'FOLLOWER_GAINS')
  assert.equal(metricMap['memberCreatorPostAnalytics.PROFILE_VIEW_FROM_CONTENT']?.metricKey, 'PROFILE_VIEWS')
  assert.equal(metricMap['memberCreatorPostAnalytics.derivedEngagement']?.value, 12)
  assert.equal(metricMap['memberCreatorPostAnalytics.derivedEngagement']?.source, 'DERIVED')
  assert.equal(metricMap['memberCreatorPostAnalytics.IMPRESSION']?.metadata?.metricScope, 'lifetime')
  assert.ok(seen.some(url => url.includes('q=me') && url.includes('aggregation=DAILY')))
  assert.ok(seen.some(url => url.includes('q=entity') && url.includes('aggregation=TOTAL')))

  let calls = 0
  const skipped = await linkedInPersonalCollector.collect({
    account: account({ scopes: [] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    fetchImpl: async () => { calls++; return jsonResponse({}) },
    env: {},
  })
  assert.ok('skipped' in skipped)
  if ('skipped' in skipped) assert.equal(skipped.reasonCode, 'missing_scope:r_member_postAnalytics')
  assert.equal(calls, 0)
})

test('Threads collector maps daily profile views, follower snapshot, historical media and lifetime media insights', async () => {
  const requests: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    requests.push(url.toString())
    if (url.pathname === '/v1.0/th-user') {
      return jsonResponse({ id: 'th-user', username: 'threads_fixture', name: 'Threads Fixture' })
    }
    if (url.pathname === '/v1.0/th-user/threads_insights') {
      if (url.searchParams.get('metric') === 'views') {
        assert.ok(url.searchParams.get('since'))
        assert.ok(url.searchParams.get('until'))
        return jsonResponse({
          data: [{
            name: 'views',
            period: 'day',
            values: [
              { value: 12, end_time: '2026-12-20T08:00:00+0000' },
              { value: 18, end_time: '2026-12-21T08:00:00+0000' },
            ],
          }],
        })
      }
      if (url.searchParams.get('metric') === 'followers_count') {
        return jsonResponse({ data: [{ name: 'followers_count', total_value: { value: 777 } }] })
      }
    }
    if (url.pathname === '/v1.0/m1/insights') {
      assert.equal(url.searchParams.get('metric'), 'views,likes,replies,reposts,quotes,shares')
      return jsonResponse({
        data: [
          { name: 'views', values: [{ value: 300 }] },
          { name: 'likes', total_value: { value: 20 } },
          { name: 'replies', values: [{ value: 5 }] },
          { name: 'reposts', values: [{ value: 3 }] },
          { name: 'quotes', values: [{ value: 1 }] },
          { name: 'shares', values: [{ value: 2 }] },
        ],
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const result = await threadsCollector.collect({
    account: account({ platform: 'THREADS', accountType: 'PERSONAL', externalId: 'th-user', scopes: ['threads_basic', 'threads_manage_insights'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    now: NOW,
    fetchImpl: fakeFetch,
    env: {},
    threadsHistoryFetcher: async () => ({
      items: [{ providerPublicationId: 'm1', caption: 'Threads post', publishedAt: '2026-12-19T10:00:00Z', url: 'https://www.threads.net/@threads_fixture/post/m1', mediaIds: [], mediaType: 'TEXT' }],
      coverage: { pages: 1 },
    }),
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 777)
  assert.equal(result.dailyMetrics.length, 2)
  const dayViews = result.dailyMetrics.find(item => item.metricDate === '2026-12-20')
  assert.equal(dayViews?.metricKey, 'PROFILE_VIEWS')
  assert.equal(dayViews?.value, 12)
  assert.equal(dayViews?.providerMetric, 'user.views')
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0].providerUrl, 'https://www.threads.net/@threads_fixture/post/m1')
  const mediaMap = Object.fromEntries(result.contentMetrics.map(item => [item.providerMetric, item]))
  assert.equal(mediaMap['media.views']?.metricKey, 'CONTENT_VIEWS')
  assert.equal(mediaMap['media.views']?.value, 300)
  assert.equal(mediaMap['media.likes']?.value, 20)
  assert.equal(mediaMap['media.replies']?.value, 5)
  assert.equal(mediaMap['media.reposts']?.value, 3)
  assert.equal(mediaMap['media.quotes']?.value, 1)
  assert.equal(mediaMap['media.shares']?.value, 2)
  assert.ok(result.contentMetrics.every(item => item.metadata?.metricScope === 'lifetime'))
  assert.ok(requests.some(url => url.includes('/v1.0/th-user/threads_insights?metric=followers_count')))

  let calls = 0
  const missing = await threadsCollector.collect({
    account: account({ platform: 'THREADS', accountType: 'PERSONAL', externalId: 'th-user', scopes: ['threads_basic'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    fetchImpl: async () => { calls++; return jsonResponse({}) },
    env: {},
  })
  assert.ok('skipped' in missing)
  if ('skipped' in missing) assert.equal(missing.reasonCode, 'missing_scope:threads_manage_insights')
  assert.equal(calls, 0)
})

test('Instagram collector supports both Facebook Login and independent Instagram Login flows with guarded scopes', async () => {
  const requests: Array<{ url: string; auth: string }> = []
  function makeInstagramFetch(rejectBatch = false): typeof fetch {
    return async (input, init) => {
      const url = new URL(String(input))
      const headers = (init?.headers ?? {}) as Record<string, string>
      requests.push({ url: url.toString(), auth: headers.Authorization ?? '' })
      if (url.pathname.endsWith('/ig-user')) {
        return jsonResponse({ id: 'ig-user', username: 'ig_fixture', name: 'IG Fixture', followers_count: 4321, media_count: 2 })
      }
      if (url.pathname.endsWith('/ig-user/insights')) {
        const metric = url.searchParams.get('metric') ?? ''
        if (rejectBatch && metric.includes(',')) return jsonResponse({ error: { message: 'unsupported metric' } }, 400)
        if (metric === 'reach') {
          return jsonResponse({
            data: [{
              name: 'reach', period: 'day',
              values: [
                { value: 100, end_time: '2026-12-20T07:00:00+0000' },
                { value: 150, end_time: '2026-12-21T07:00:00+0000' },
              ],
            }],
          })
        }
        return jsonResponse({
          data: [
            { name: 'views', period: 'day', values: [{ value: 500, end_time: '2026-12-20T07:00:00+0000' }] },
            { name: 'accounts_engaged', period: 'day', values: [{ value: 40, end_time: '2026-12-20T07:00:00+0000' }] },
            { name: 'reach', period: 'day', values: [{ value: 300, end_time: '2026-12-20T07:00:00+0000' }] },
          ],
        })
      }
      if (url.pathname.endsWith('/ig-user/media')) {
        return jsonResponse({
          data: [
            { id: 'media-1', caption: 'IG post', media_type: 'IMAGE', media_product_type: 'FEED', permalink: 'https://instagram.com/p/m1', timestamp: '2026-12-19T10:00:00+0000' },
          ],
        })
      }
      if (url.pathname.endsWith('/media-1/insights')) {
        assert.equal(url.searchParams.get('metric'), 'views,reach,likes,comments,saves,shares,total_interactions')
        return jsonResponse({
          data: [
            { name: 'views', values: [{ value: 250 }] },
            { name: 'reach', values: [{ value: 200 }] },
            { name: 'likes', values: [{ value: 15 }] },
            { name: 'comments', values: [{ value: 3 }] },
            { name: 'saves', values: [{ value: 2 }] },
            { name: 'shares', values: [{ value: 4 }] },
            { name: 'total_interactions', values: [{ value: 24 }] },
          ],
        })
      }
      throw new Error(`unexpected URL ${url}`)
    }
  }

  // Legacy Facebook Login coupled account.
  requests.length = 0
  const legacy = await instagramCollector.collect({
    account: account({
      platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-user',
      scopes: ['instagram_basic', 'instagram_manage_insights'],
    }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    now: NOW,
    fetchImpl: makeInstagramFetch(),
    env: { META_GRAPH_ORIGIN: 'https://graph.fixture', META_GRAPH_VERSION: 'v23.0' },
  })
  assert.ok(!('skipped' in legacy))
  if ('skipped' in legacy) return
  assert.equal(legacy.metadata?.authFlow, 'facebook_login')
  assert.ok(requests.every(request => request.url.startsWith('https://graph.fixture/v23.0/')))
  assert.equal(requests[0].auth, 'Bearer secret-access-token')
  assert.equal(legacy.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(legacy.accountSnapshots[0].value, 4321)
  assert.equal(legacy.accountSnapshots[0].providerMetric, 'profile.followers_count')
  const daily = Object.fromEntries(legacy.dailyMetrics.filter(item => item.metricDate === '2026-12-20').map(item => [item.metricKey, item]))
  assert.equal(daily.REACH?.value, 300)
  assert.equal(daily.CONTENT_VIEWS?.value, 500)
  assert.equal(daily.ENGAGEMENTS?.value, 40)
  assert.equal(legacy.content.length, 1)
  const mediaMap = Object.fromEntries(legacy.contentMetrics.map(item => [item.providerMetric, item]))
  assert.equal(mediaMap['media.views']?.metricKey, 'CONTENT_VIEWS')
  assert.equal(mediaMap['media.likes']?.value, 15)
  assert.equal(mediaMap['media.total_interactions']?.metricKey, 'ENGAGEMENTS')
  assert.ok(legacy.contentMetrics.every(item => item.metadata?.metricScope === 'lifetime'))

  // Independent Instagram API with Instagram Login scopes + host.
  requests.length = 0
  const login = await instagramCollector.collect({
    account: account({
      platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-user',
      scopes: ['instagram_business_basic', 'instagram_business_manage_insights'],
    }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    now: NOW,
    fetchImpl: makeInstagramFetch(),
    env: { INSTAGRAM_GRAPH_ORIGIN: 'https://graph.instagram.fixture', META_GRAPH_VERSION: 'v23.0' },
  })
  assert.ok(!('skipped' in login))
  if ('skipped' in login) return
  assert.equal(login.metadata?.authFlow, 'instagram_login')
  assert.ok(requests.every(request => request.url.startsWith('https://graph.instagram.fixture/v23.0/')))
  assert.equal(login.accountSnapshots[0].value, 4321)

  // Missing Instagram Login insights scope must not call the legacy host.
  let calls = 0
  const missingLogin = await instagramCollector.collect({
    account: account({ platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-user', scopes: ['instagram_business_basic'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    fetchImpl: async () => { calls++; return jsonResponse({}) },
    env: {},
  })
  assert.ok('skipped' in missingLogin)
  if ('skipped' in missingLogin) assert.equal(missingLogin.reasonCode, 'missing_scope:instagram_business_manage_insights')
  assert.equal(calls, 0)

  // Combined account metrics rejected -> retry reach-only time series, warning recorded.
  const fallback = await instagramCollector.collect({
    account: account({ platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-user', scopes: ['instagram_basic', 'instagram_manage_insights'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    now: NOW,
    fetchImpl: makeInstagramFetch(true),
    env: { META_GRAPH_ORIGIN: 'https://graph.fixture', META_GRAPH_VERSION: 'v23.0' },
  })
  assert.ok(!('skipped' in fallback))
  if ('skipped' in fallback) return
  assert.ok(fallback.warnings?.some(warning => warning.code === 'instagram_account_metric_subset'))
  assert.equal(fallback.dailyMetrics.filter(item => item.metricKey === 'REACH').length, 2)
})

test('YouTube collector maps channel snapshot, daily Analytics reports, video statistics and backfill cursor', async () => {
  const requests: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    requests.push(url.toString())
    if (url.pathname === '/youtube/v3/channels') {
      return jsonResponse({
        items: [{
          id: 'UC_fixture', snippet: { title: 'Fixture Channel' },
          statistics: { subscriberCount: '1234', videoCount: '50' },
          contentDetails: { relatedPlaylists: { uploads: 'UU_fixture' } },
        }],
      })
    }
    if (url.pathname === '/v2/reports') {
      assert.ok(!url.searchParams.get('metrics')?.includes('engagedViews'))
      return jsonResponse({
        columnHeaders: [
          { name: 'day' }, { name: 'views' }, { name: 'estimatedMinutesWatched' }, { name: 'likes' },
          { name: 'comments' }, { name: 'shares' }, { name: 'subscribersGained' }, { name: 'subscribersLost' },
        ],
        rows: [
          ['2026-12-20', 1000, 5, 50, 10, 7, 4, 1],
          ['2026-12-21', 800, 2.5, 30, 5, 3, 2, 0],
        ],
      })
    }
    if (url.pathname === '/youtube/v3/playlistItems') {
      assert.ok(url.searchParams.get('pageToken') === 'next-token')
      return jsonResponse({
        items: [
          { contentDetails: { videoId: 'vid1' }, snippet: { title: 'Video One', publishedAt: '2026-12-18T10:00:00Z' } },
        ],
        nextPageToken: 'more-token',
      })
    }
    if (url.pathname === '/youtube/v3/videos') {
      assert.ok(url.searchParams.get('id')?.includes('vid1'))
      return jsonResponse({
        items: [{
          id: 'vid1',
          snippet: { title: 'Video One', publishedAt: '2026-12-18T10:00:00Z' },
          statistics: { viewCount: '5000', likeCount: '250', commentCount: '12' },
        }],
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const scopes = ['https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/youtube.readonly']
  const result = await youtubeCollector.collect({
    account: account({ platform: 'YOUTUBE', accountType: 'CHANNEL', externalId: 'UC_fixture', scopes }),
    window: WINDOW,
    mode: 'BACKFILL',
    cursor: 'next-token',
    now: NOW,
    fetchImpl: fakeFetch,
    env: { ANALYTICS_YOUTUBE_ORIGIN: 'https://yt-data.fixture', ANALYTICS_YOUTUBE_ANALYTICS_ORIGIN: 'https://yt-analytics.fixture', ANALYTICS_YOUTUBE_PLAYLIST_PAGES: '1' },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 1234)
  const day = Object.fromEntries(result.dailyMetrics.filter(item => item.metricDate === '2026-12-20').map(item => [item.metricKey, item]))
  assert.equal(day.VIDEO_VIEWS?.value, 1000)
  assert.equal(day.LIKES?.value, 50)
  assert.equal(day.COMMENTS?.value, 10)
  assert.equal(day.SHARES?.value, 7)
  assert.equal(day.FOLLOWER_GAINS?.value, 4)
  assert.equal(day.FOLLOWER_LOSSES?.value, 1)
  assert.equal(day.WATCH_TIME_SECONDS?.value, 300, 'minutes normalized to seconds')
  assert.equal(day.WATCH_TIME_SECONDS?.metadata?.normalizedFrom, 'minutes')
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0].providerContentId, 'vid1')
  const mediaMap = Object.fromEntries(result.contentMetrics.map(item => [item.providerMetric, item]))
  assert.equal(mediaMap['video.statistics.viewCount']?.metricKey, 'VIDEO_VIEWS')
  assert.equal(mediaMap['video.statistics.viewCount']?.value, 5000)
  assert.equal(mediaMap['video.statistics.likeCount']?.value, 250)
  assert.equal(mediaMap['video.statistics.commentCount']?.value, 12)
  assert.equal(result.cursorAfter, 'more-token')
  assert.ok(result.contentMetrics.every(item => item.metadata?.metricScope === 'lifetime'))

  let calls = 0
  const missing = await youtubeCollector.collect({
    account: account({ platform: 'YOUTUBE', accountType: 'CHANNEL', externalId: 'UC_fixture', scopes: ['https://www.googleapis.com/auth/youtube.readonly'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    fetchImpl: async () => { calls++; return jsonResponse({}) },
    env: {},
  })
  assert.ok('skipped' in missing)
  if ('skipped' in missing) assert.equal(missing.reasonCode, 'missing_scope:https://www.googleapis.com/auth/yt-analytics.readonly')
  assert.equal(calls, 0)
})

test('TikTok collector maps snapshot + public video lifetime metrics, cursor pagination and scope/identity guards', async () => {
  const requests: Array<{ url: string; method: string; body: string }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    requests.push({ url, method: String(init?.method ?? 'GET'), body: String(init?.body ?? '') })
    if (url.includes('/v2/user/info/')) {
      return jsonResponse({
        data: { user: { open_id: 'tt-open-1', display_name: 'Fixture TikTok', username: 'tt_fixture', follower_count: 8800, likes_count: 99999, video_count: 3 } },
        error: { code: 'ok' },
      })
    }
    if (url.includes('/v2/video/list/')) {
      assert.equal(init?.method, 'POST')
      const body = JSON.parse(String(init?.body ?? '{}')) as { cursor?: number; max_count: number }
      assert.equal(body.max_count, 20)
      return jsonResponse({
        data: {
          videos: [
            {
              id: 'video-1', title: 'First TikTok', create_time: Date.parse('2026-12-18T10:00:00Z') / 1000,
              share_url: 'https://www.tiktok.com/@tt_fixture/video/video-1', duration: 15,
              like_count: 120, comment_count: 8, share_count: 4, view_count: 2500,
            },
          ],
          cursor: 1766042400000,
          has_more: true,
        },
        error: { code: 'ok' },
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const scopes = ['user.info.basic', 'user.info.stats', 'video.list']
  const result = await tiktokCollector.collect({
    account: account({ platform: 'TIKTOK', accountType: 'PERSONAL', externalId: 'tt-open-1', scopes }),
    window: WINDOW,
    mode: 'BACKFILL',
    now: NOW,
    fetchImpl: fakeFetch,
    env: { TIKTOK_API_ORIGIN: 'https://tiktok.fixture', ANALYTICS_TIKTOK_MAX_PAGES: '1' },
  })
  assert.ok(!('skipped' in result))
  if ('skipped' in result) return
  assert.equal(result.accountSnapshots.length, 1)
  assert.equal(result.accountSnapshots[0].metricKey, 'FOLLOWERS')
  assert.equal(result.accountSnapshots[0].value, 8800)
  assert.equal(result.dailyMetrics.length, 0, 'TikTok exposes no historical time series; cumulative likes are not daily flows')
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0].providerContentId, 'video-1')
  assert.equal(result.content[0].providerUrl, 'https://www.tiktok.com/@tt_fixture/video/video-1')
  const map = Object.fromEntries(result.contentMetrics.map(item => [item.providerMetric, item]))
  assert.equal(map['video.like_count']?.value, 120)
  assert.equal(map['video.comment_count']?.value, 8)
  assert.equal(map['video.share_count']?.value, 4)
  assert.equal(map['video.view_count']?.metricKey, 'VIDEO_VIEWS')
  assert.equal(map['video.view_count']?.value, 2500)
  assert.ok(result.contentMetrics.every(item => item.metadata?.metricScope === 'lifetime'))
  assert.equal(result.cursorAfter, '1766042400000')
  assert.equal(requests[0].method, 'GET')
  assert.equal(requests[1].method, 'POST')

  let calls = 0
  const missing = await tiktokCollector.collect({
    account: account({ platform: 'TIKTOK', accountType: 'PERSONAL', externalId: 'tt-open-1', scopes: ['user.info.basic'] }),
    window: WINDOW,
    mode: 'INCREMENTAL',
    fetchImpl: async () => { calls++; return jsonResponse({}) },
    env: {},
  })
  assert.ok('skipped' in missing)
  if ('skipped' in missing) assert.deepEqual(missing.reasonCode, 'missing_scope:user.info.stats,video.list')
  assert.equal(calls, 0)

  await assert.rejects(
    () => tiktokCollector.collect({
      account: account({ platform: 'TIKTOK', accountType: 'PERSONAL', externalId: 'different-open-id', scopes }),
      window: WINDOW,
      mode: 'INCREMENTAL',
      now: NOW,
      fetchImpl: async () => jsonResponse({ data: { user: { open_id: 'tt-open-1', follower_count: 1 } }, error: { code: 'ok' } }),
      env: {},
    }),
    (error: unknown) => error instanceof AnalyticsProviderError && error.code === 'identity_mismatch',
  )
})
