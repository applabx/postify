import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CANONICAL_METRIC_KEYS,
  METRIC_DEFINITIONS,
  PROVIDER_METRIC_MAP,
  aggregateDailySeries,
  comparableDelta,
  computeEngagementRate,
  deriveNetChange,
  mapProviderMetric,
  sumKnown,
} from '../lib/analytics/metrics'
import { summarizeMetrics, type AccountMetricValues } from '../lib/analytics/aggregate'

test('canonical metric definitions cover every requested metric family with explicit caveats', () => {
  const required = [
    'FOLLOWERS', 'NET_FOLLOWER_GROWTH', 'IMPRESSIONS', 'REACH', 'LIKES', 'COMMENTS',
    'SHARES', 'SAVES', 'ENGAGEMENTS', 'ENGAGEMENT_RATE', 'LINK_CLICKS', 'VIDEO_VIEWS',
    'WATCH_TIME_SECONDS', 'PUBLISHING_ACTIVITY', 'WEBSITE_CLICKS', 'WEBSITE_SESSIONS',
    'WEBSITE_CONVERSIONS',
  ]
  for (const key of required) assert.ok(CANONICAL_METRIC_KEYS.includes(key as never), `missing ${key}`)
  assert.equal(METRIC_DEFINITIONS.REACH.periodPolicy, 'NON_ADDITIVE')
  assert.equal(METRIC_DEFINITIONS.REACH.crossAccountPolicy, 'NONE')
  assert.match(METRIC_DEFINITIONS.FOLLOWERS.caveat, /not deduplicated/i)
  assert.match(METRIC_DEFINITIONS.REACH.caveat, /must not be summed/i)
  assert.equal(METRIC_DEFINITIONS.ENGAGEMENT_RATE.denominator, 'IMPRESSIONS')
  assert.equal(METRIC_DEFINITIONS.ENGAGEMENT_RATE.unit, 'ratio')
  assert.equal(METRIC_DEFINITIONS.WATCH_TIME_SECONDS.unit, 'seconds')
  assert.equal(METRIC_DEFINITIONS.FOLLOWERS.periodPolicy, 'LATEST_SUM')
  assert.equal(METRIC_DEFINITIONS.NET_FOLLOWER_GROWTH.periodPolicy, 'NET_CHANGE')
})

test('provider metric mapping preserves provider names and distinguishes missing from zero', () => {
  const mapped = mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.likeCount', 12)
  assert.deepEqual(mapped, {
    metricKey: 'LIKES',
    providerMetric: 'organizationalEntityShareStatistics.likeCount',
    value: 12,
    unit: 'count',
    isEstimated: false,
    source: 'PROVIDER',
  })
  assert.equal(mapped?.providerMetric, 'organizationalEntityShareStatistics.likeCount')

  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.likeCount', null), null)
  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.likeCount', undefined), null)
  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.likeCount', Number.NaN), null)
  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'unknown.metric', 5), null)

  const zero = mapProviderMetric('LINKEDIN_PAGE', 'organizationalEntityShareStatistics.likeCount', 0)
  assert.equal(zero?.value, 0, 'an explicit provider zero is preserved as zero')
  assert.equal(mapProviderMetric('BLUESKY', 'post.quoteCount', 4)?.providerMetric, 'post.quoteCount')
  assert.equal(mapProviderMetric('BLUESKY', 'post.quoteCount', 4)?.metricKey, 'SHARES')
  assert.equal(mapProviderMetric('BLUESKY', 'actor.getProfile.followersCount', 100)?.metricKey, 'FOLLOWERS')
  assert.equal(PROVIDER_METRIC_MAP.INSTAGRAM['account.reach'].metricKey, 'REACH')
  assert.equal(mapProviderMetric('INSTAGRAM', 'account.views', 50)?.metricKey, 'CONTENT_VIEWS')
  assert.equal(mapProviderMetric('THREADS', 'media.views', 50)?.metricKey, 'CONTENT_VIEWS')
  assert.equal(mapProviderMetric('PINTEREST', 'userAccountAnalytics.OUTBOUND_CLICK', 5)?.metricKey, 'LINK_CLICKS')
  assert.equal(mapProviderMetric('PINTEREST', 'userAccountAnalytics.PIN_CLICK', 5)?.metricKey, 'PIN_CLICKS')
  assert.equal(mapProviderMetric('PINTEREST', 'pinAnalytics.PIN_CLICK', 5)?.metricKey, 'PIN_CLICKS')
  assert.equal(mapProviderMetric('TIKTOK', 'user.likes_count', 500), null, 'cumulative TikTok likes are not mapped to daily LIKES')
  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'postShareStatistics.impressionCount', 7)?.metricKey, 'IMPRESSIONS')
  assert.equal(mapProviderMetric('LINKEDIN_PAGE', 'derived:postShareStatistics.engagement', 0.02)?.metricKey, 'ENGAGEMENT_RATE')
  assert.equal(mapProviderMetric('LINKEDIN_PERSONAL', 'memberCreatorPostAnalytics.FOLLOWER_GAINED_FROM_CONTENT', 2)?.metricKey, 'FOLLOWER_GAINS')
  assert.equal(mapProviderMetric('INSTAGRAM', 'profile.followers_count', 100)?.metricKey, 'FOLLOWERS')
  assert.equal(mapProviderMetric('INSTAGRAM', 'media.reposts', 3)?.metricKey, 'SHARES')
  assert.equal(mapProviderMetric('YOUTUBE', 'channels.statistics.subscriberCount', 10)?.metricKey, 'FOLLOWERS')
  assert.equal(mapProviderMetric('YOUTUBE', 'reports.engagedViews', 10), null, 'engaged views are not silently conflated with views')
  assert.equal(mapProviderMetric('TIKTOK', 'video.view_count', 10)?.metricKey, 'VIDEO_VIEWS')
})

test('sumKnown never treats missing inputs as zero', () => {
  assert.deepEqual(sumKnown([null, undefined]), { value: null, knownCount: 0, totalCount: 2 })
  assert.deepEqual(sumKnown([0, null]), { value: 0, knownCount: 1, totalCount: 2 })
  assert.deepEqual(sumKnown([10, null, 5]), { value: 15, knownCount: 2, totalCount: 3 })
})

test('daily aggregation never sums reach or snapshot metrics as period totals', () => {
  const reach = aggregateDailySeries('REACH', [100, 200, 150])
  assert.equal(reach.value, null)
  assert.equal(reach.reason, 'non_additive')
  assert.equal(reach.latestKnown, 150)

  const followers = aggregateDailySeries('FOLLOWERS', [1000, 1010])
  assert.equal(followers.value, null)
  assert.equal(followers.reason, 'non_additive')

  const impressions = aggregateDailySeries('IMPRESSIONS', [100, null, 50])
  assert.equal(impressions.value, 150, 'known days sum, missing day is not zero-filled')
  assert.equal(impressions.daysCovered, 2)
  assert.equal(impressions.daysProvided, 3)

  const missing = aggregateDailySeries('IMPRESSIONS', [null, null])
  assert.equal(missing.value, null)
})

test('net growth, engagement rate and comparable deltas enforce valid semantics', () => {
  assert.equal(deriveNetChange(120, null), null)
  assert.equal(deriveNetChange(120, 100), 20)
  assert.equal(computeEngagementRate(null, 1000), null)
  assert.equal(computeEngagementRate(50, null), null)
  assert.equal(computeEngagementRate(50, 0), null)
  assert.equal(computeEngagementRate(50, 1000), 0.05)

  const ok = comparableDelta({
    current: 120, previous: 100,
    currentAccounts: ['a', 'b'], previousAccounts: ['b', 'a'],
    currentDays: 30, previousDays: 30, unit: 'count', metricKey: 'IMPRESSIONS',
  })
  assert.equal(ok.comparable, true)
  assert.equal(ok.delta, 20)
  assert.equal(ok.deltaPct, 0.2)

  const coverageMismatch = comparableDelta({
    current: 120, previous: 100,
    currentAccounts: ['a', 'b'], previousAccounts: ['a'],
    currentDays: 30, previousDays: 30, unit: 'count', metricKey: 'IMPRESSIONS',
  })
  assert.equal(coverageMismatch.comparable, false)
  assert.equal(coverageMismatch.reason, 'coverage_mismatch')
  assert.equal(coverageMismatch.delta, null)

  const periodMismatch = comparableDelta({
    current: 120, previous: 100,
    currentAccounts: ['a'], previousAccounts: ['a'],
    currentDays: 30, previousDays: 28, unit: 'count', metricKey: 'IMPRESSIONS',
  })
  assert.equal(periodMismatch.comparable, false)
  assert.equal(periodMismatch.reason, 'period_length_mismatch')

  const zeroPrevious = comparableDelta({
    current: 5, previous: 0,
    currentAccounts: ['a'], previousAccounts: ['a'],
    currentDays: 7, previousDays: 7, unit: 'count', metricKey: 'IMPRESSIONS',
  })
  assert.equal(zeroPrevious.comparable, true)
  assert.equal(zeroPrevious.delta, 5)
  assert.equal(zeroPrevious.deltaPct, null, 'percentage change is undefined when previous is zero')

  const ratio = comparableDelta({
    current: 0.08, previous: 0.05,
    currentAccounts: ['a'], previousAccounts: ['a'],
    currentDays: 7, previousDays: 7, unit: 'ratio', metricKey: 'ENGAGEMENT_RATE',
  })
  assert.equal(ratio.comparable, true)
  assert.ok(Math.abs((ratio.delta ?? 0) - 0.03) < 1e-9)
  assert.equal(ratio.deltaPct, null)
})

test('summarizeMetrics sums known accounts, preserves coverage, does not zero-fill and weights engagement rate', () => {
  const accounts: AccountMetricValues[] = [
    {
      accountId: 'a', platform: 'LINKEDIN', brandId: 'b1',
      current: { FOLLOWERS: 1200, NET_FOLLOWER_GROWTH: 50, IMPRESSIONS: 1000, ENGAGEMENTS: 80, SAVES: 10, PUBLISHING_ACTIVITY: 2 },
      previous: { FOLLOWERS: 1150, NET_FOLLOWER_GROWTH: 40, IMPRESSIONS: 800, ENGAGEMENTS: 40, SAVES: null, PUBLISHING_ACTIVITY: 1 },
      reachCurrent: true,
      reachPrevious: true,
    },
    {
      accountId: 'b', platform: 'BLUESKY', brandId: 'b1',
      current: { FOLLOWERS: 300, NET_FOLLOWER_GROWTH: 10, IMPRESSIONS: 500, ENGAGEMENTS: 20, SAVES: null, PUBLISHING_ACTIVITY: 0 },
      previous: { FOLLOWERS: 280, NET_FOLLOWER_GROWTH: 8, IMPRESSIONS: 400, ENGAGEMENTS: 10, SAVES: null, PUBLISHING_ACTIVITY: 0 },
      reachCurrent: true,
      reachPrevious: false,
    },
  ]
  const summaries = summarizeMetrics(accounts, { periodDays: 30, previousPeriodDays: 30 })
  const byKey = Object.fromEntries(summaries.map(item => [item.metricKey, item]))

  assert.equal(byKey.FOLLOWERS.value, 1500, 'sum of account snapshots')
  assert.equal(byKey.FOLLOWERS.coverage.accountsWithData, 2)
  assert.equal(byKey.NET_FOLLOWER_GROWTH.value, 60)
  assert.equal(byKey.IMPRESSIONS.value, 1500)
  assert.equal(byKey.IMPRESSIONS.delta, 300)
  assert.equal(byKey.ENGAGEMENTS.value, 100)
  assert.ok(Math.abs((byKey.ENGAGEMENT_RATE.value ?? 0) - (100 / 1500)) < 1e-12, 'weighted engagements / impressions, not mean of rates')
  assert.equal(byKey.REACH.value, null, 'reach has no period sum')
  assert.equal(byKey.REACH.coverage.accountsWithData, 2)
  assert.equal(byKey.REACH.delta, null)
  assert.equal(byKey.SAVES.value, 10, 'missing account is excluded, not zero')
  assert.equal(byKey.SAVES.coverage.accountsWithData, 1)
  assert.equal(byKey.SAVES.coverage.percent, 50)
  assert.equal(byKey.VIDEO_VIEWS.value, null, 'no data anywhere is null, never 0')
  assert.equal(byKey.VIDEO_VIEWS.coverage.accountsWithData, 0)
  assert.equal(byKey.PUBLISHING_ACTIVITY.value, 2, 'Postify activity 0 for account b is a real zero')
  assert.equal(byKey.PUBLISHING_ACTIVITY.coverage.accountsWithData, 2)
  assert.equal(byKey.PUBLISHING_ACTIVITY.comparable, true)
  assert.equal(byKey.FOLLOWERS.comparable, true)
  assert.equal(byKey.FOLLOWERS.delta, 70)

  // Second period coverage difference makes comparison unavailable while still
  // exposing current reach coverage.
  const reachSummaries = summarizeMetrics(accounts, { periodDays: 30, previousPeriodDays: 30, metricKeys: ['REACH'] })
  assert.equal(reachSummaries[0].value, null)
  assert.equal(reachSummaries[0].previous, null)
  assert.equal(reachSummaries[0].coverage.accountsWithData, 2)
  assert.equal(reachSummaries[0].previousCoverage.accountsWithData, 1)
})


test('period comparisons reject mismatched day coverage, including engagement-rate denominator coverage', () => {
  const base: AccountMetricValues = {
    accountId: 'a', platform: 'LINKEDIN', brandId: 'b1',
    current: { IMPRESSIONS: 1000, ENGAGEMENTS: 80 },
    previous: { IMPRESSIONS: 800, ENGAGEMENTS: 40 },
    dayCoverage: {
      IMPRESSIONS: { current: 10, previous: 10 },
      ENGAGEMENTS: { current: 10, previous: 10 },
    },
  }
  const ok = Object.fromEntries(summarizeMetrics([base], { periodDays: 30, previousPeriodDays: 30 }).map(item => [item.metricKey, item]))
  assert.equal(ok.IMPRESSIONS.comparable, true)
  assert.equal(ok.ENGAGEMENT_RATE.comparable, true)

  const partialDays: AccountMetricValues = {
    ...base,
    dayCoverage: {
      IMPRESSIONS: { current: 10, previous: 10 },
      ENGAGEMENTS: { current: 10, previous: 7 },
    },
  }
  const partial = Object.fromEntries(summarizeMetrics([partialDays], { periodDays: 30, previousPeriodDays: 30 }).map(item => [item.metricKey, item]))
  assert.equal(partial.IMPRESSIONS.comparable, true, 'day count matches for impressions')
  assert.equal(partial.ENGAGEMENTS.comparable, false)
  assert.equal(partial.ENGAGEMENTS.comparisonReason, 'day_coverage_mismatch')
  assert.equal(partial.ENGAGEMENT_RATE.comparable, false)
  assert.equal(partial.ENGAGEMENT_RATE.comparisonReason, 'day_coverage_mismatch')

  const denomMismatch: AccountMetricValues = {
    ...base,
    dayCoverage: {
      IMPRESSIONS: { current: 10, previous: 5 },
      ENGAGEMENTS: { current: 10, previous: 10 },
    },
  }
  const denom = Object.fromEntries(summarizeMetrics([denomMismatch], { periodDays: 30, previousPeriodDays: 30, metricKeys: ['ENGAGEMENT_RATE'] }).map(item => [item.metricKey, item]))
  assert.equal(denom.ENGAGEMENT_RATE.comparable, false)
  assert.equal(denom.ENGAGEMENT_RATE.comparisonReason, 'day_coverage_mismatch')
})
