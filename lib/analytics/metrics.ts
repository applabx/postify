import type { NormalizedMetricRecord, ProviderAnalyticsKey } from './types'

/**
 * Canonical metric definitions for Postify social intelligence.
 *
 * Rules encoded here (and covered by tests):
 * - Missing data is null/absent, never zero.
 * - Snapshot metrics (followers) are point-in-time values. They are never
 *   summed as period totals; period growth is latest minus baseline.
 * - Reach is non-additive. Daily reach is never summed across days/accounts and
 *   is never presented as deduplicated unique people.
 * - Combined follower totals are a sum of account-level counts with a caveat;
 *   they are explicitly not deduplicated people across accounts/platforms.
 * - Provider-specific names are always preserved in `providerMetric`.
 */

export const CANONICAL_METRIC_KEYS = [
  'FOLLOWERS',
  'NET_FOLLOWER_GROWTH',
  'FOLLOWER_GAINS',
  'FOLLOWER_LOSSES',
  'IMPRESSIONS',
  'REACH',
  'LIKES',
  'COMMENTS',
  'SHARES',
  'SAVES',
  'ENGAGEMENTS',
  'ENGAGEMENT_RATE',
  'LINK_CLICKS',
  'VIDEO_VIEWS',
  'CONTENT_VIEWS',
  'PIN_CLICKS',
  'WATCH_TIME_SECONDS',
  'PUBLISHING_ACTIVITY',
  'PROFILE_VIEWS',
  'WEBSITE_CLICKS',
  'WEBSITE_SESSIONS',
  'WEBSITE_CONVERSIONS',
] as const

export type CanonicalMetricKey = (typeof CANONICAL_METRIC_KEYS)[number]

export type MetricUnit = 'count' | 'ratio' | 'seconds'
export type MetricStoragePolicy = 'ACCOUNT_SNAPSHOT' | 'DAILY_FLOW' | 'POSTIFY_PUBLISHING' | 'FUTURE'
export type MetricPeriodPolicy = 'LATEST_SUM' | 'NET_CHANGE' | 'SUM' | 'NON_ADDITIVE' | 'RATIO'
export type CrossAccountPolicy = 'SUM_WITH_CAVEAT' | 'SUM' | 'NONE' | 'RATIO'

export interface MetricDefinition {
  key: CanonicalMetricKey
  label: string
  unit: MetricUnit
  storage: MetricStoragePolicy
  periodPolicy: MetricPeriodPolicy
  crossAccountPolicy: CrossAccountPolicy
  description: string
  caveat: string
  derivedFrom?: CanonicalMetricKey[]
  denominator?: CanonicalMetricKey
  higherIsBetter: boolean
}

export const METRIC_DEFINITIONS: Record<CanonicalMetricKey, MetricDefinition> = {
  FOLLOWERS: {
    key: 'FOLLOWERS',
    label: 'Followers',
    unit: 'count',
    storage: 'ACCOUNT_SNAPSHOT',
    periodPolicy: 'LATEST_SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Account-level follower/member count at the end of the reporting period (latest snapshot).',
    caveat: 'Sum across accounts is not deduplicated people; the same person may follow multiple accounts or platforms.',
    higherIsBetter: true,
  },
  NET_FOLLOWER_GROWTH: {
    key: 'NET_FOLLOWER_GROWTH',
    label: 'Net follower growth',
    unit: 'count',
    storage: 'ACCOUNT_SNAPSHOT',
    periodPolicy: 'NET_CHANGE',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Change in followers over the period: latest snapshot at period end minus the latest snapshot before period start.',
    caveat: 'Requires both a current and baseline snapshot per account; unavailable when either is missing. Today tracks account snapshot changes, not provider-reported net adds/losses.',
    derivedFrom: ['FOLLOWERS'],
    higherIsBetter: true,
  },
  FOLLOWER_GAINS: {
    key: 'FOLLOWER_GAINS',
    label: 'Follower gains',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Provider-reported follower or subscriber gains within the period.',
    caveat: 'Provider definitions and reporting delays differ; some providers report gains only and do not expose losses.',
    higherIsBetter: true,
  },
  FOLLOWER_LOSSES: {
    key: 'FOLLOWER_LOSSES',
    label: 'Follower losses',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Provider-reported follower or subscriber losses within the period.',
    caveat: 'Not every provider exposes losses; missing data is not zero.',
    higherIsBetter: false,
  },
  IMPRESSIONS: {
    key: 'IMPRESSIONS',
    label: 'Impressions',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Number of times content was displayed, using each provider’s impression metric definition.',
    caveat: 'Not unique people. Platform definitions differ (for example LinkedIn social impressions vs video views), and some platforms deprecated impressions in favour of views. Missing metrics are excluded, never counted as zero.',
    higherIsBetter: true,
  },
  REACH: {
    key: 'REACH',
    label: 'Reach',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'NON_ADDITIVE',
    crossAccountPolicy: 'NONE',
    description: 'Provider-reported unique or estimated audience reach for a single reporting day/object.',
    caveat: 'Non-additive. Daily reach must not be summed across days or accounts, and combined reach is never deduplicated unique people. Many providers mark reach as estimated.',
    higherIsBetter: true,
  },
  LIKES: {
    key: 'LIKES',
    label: 'Likes & reactions',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Likes or reactions, following each provider’s native definition.',
    caveat: 'Some providers combine all reaction types; others expose likes only. Provider metric names are preserved per stored row.',
    higherIsBetter: true,
  },
  COMMENTS: {
    key: 'COMMENTS',
    label: 'Comments',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Comments or replies under the provider’s native definition.',
    caveat: 'Reply/comment treatment differs (for example root replies vs nested replies on Threads).',
    higherIsBetter: true,
  },
  SHARES: {
    key: 'SHARES',
    label: 'Shares & reposts',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Shares, reposts, reblogs or quote posts mapped from provider-specific metrics.',
    caveat: 'Shares and reposts are conceptually different across platforms; the original provider metric name is stored on every row.',
    higherIsBetter: true,
  },
  SAVES: {
    key: 'SAVES',
    label: 'Saves',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Saves/bookmarks where the provider reports them.',
    caveat: 'Not all platforms expose saves; missing data is not zero.',
    higherIsBetter: true,
  },
  ENGAGEMENTS: {
    key: 'ENGAGEMENTS',
    label: 'Engagements',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Provider-defined interactions. When a provider defines engagement as a sum (for example LinkedIn clicks + reactions + comments + shares), the composition is recorded in `providerMetric`/metadata.',
    caveat: 'Definitions differ between platforms; only compare totals with the same provider composition and period coverage.',
    higherIsBetter: true,
  },
  ENGAGEMENT_RATE: {
    key: 'ENGAGEMENT_RATE',
    label: 'Engagement rate',
    unit: 'ratio',
    storage: 'DAILY_FLOW',
    periodPolicy: 'RATIO',
    crossAccountPolicy: 'RATIO',
    description: 'Derived ratio: total engagements divided by total impressions for accounts that have both metrics in the same period.',
    caveat: 'Weighted ratio (not an average of per-account rates). Unavailable when either numerator or denominator is missing or denominator is zero; platform definitions differ.',
    derivedFrom: ['ENGAGEMENTS', 'IMPRESSIONS'],
    denominator: 'IMPRESSIONS',
    higherIsBetter: true,
  },
  LINK_CLICKS: {
    key: 'LINK_CLICKS',
    label: 'Link clicks',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Clicks on links or outbound destinations where the provider exposes them.',
    caveat: 'Provider click definitions differ; some APIs do not expose link clicks.',
    higherIsBetter: true,
  },
  VIDEO_VIEWS: {
    key: 'VIDEO_VIEWS',
    label: 'Video views',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Video/reel views under each provider’s play/view definition.',
    caveat: 'View thresholds and play definitions differ (for example Pinterest counts 2-second views with 50% in view). Not interchangeable with content views, impressions or reach.',
    higherIsBetter: true,
  },
  CONTENT_VIEWS: {
    key: 'CONTENT_VIEWS',
    label: 'Content views',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Provider-defined content views/displays that may cover text, image, carousel, story or reel surfaces depending on the provider.',
    caveat: 'Not interchangeable with Impressions, Reach or Video views. Provider definitions and included surfaces differ.',
    higherIsBetter: true,
  },
  PIN_CLICKS: {
    key: 'PIN_CLICKS',
    label: 'Pin clicks',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Pinterest Pin clicks (taps that open a Pin in closeup).',
    caveat: 'Pinterest-specific metric; not comparable with Link clicks or outbound clicks on other platforms.',
    higherIsBetter: true,
  },
  WATCH_TIME_SECONDS: {
    key: 'WATCH_TIME_SECONDS',
    label: 'Watch time',
    unit: 'seconds',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Total watch/play time normalized to seconds where the provider reports total time.',
    caveat: 'Only total watch time is normalized; providers that expose only average watch time are not converted into a total. Missing values are not zero.',
    higherIsBetter: true,
  },
  PUBLISHING_ACTIVITY: {
    key: 'PUBLISHING_ACTIVITY',
    label: 'Publishing activity',
    unit: 'count',
    storage: 'POSTIFY_PUBLISHING',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Successful Postify destination publishes within the period, counted from Postify’s own publishing history.',
    caveat: 'Counts Postify-originated publishes only; content published directly on platforms is tracked separately as historical content. A zero is a real count because Postify’s own history is complete.',
    higherIsBetter: true,
  },
  PROFILE_VIEWS: {
    key: 'PROFILE_VIEWS',
    label: 'Profile / page views',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM_WITH_CAVEAT',
    description: 'Profile or page views reported by the provider.',
    caveat: 'On LinkedIn this is Company Page view statistics; on other platforms it is profile views. Provider definitions are preserved in providerMetric.',
    higherIsBetter: true,
  },
  WEBSITE_CLICKS: {
    key: 'WEBSITE_CLICKS',
    label: 'Website clicks',
    unit: 'count',
    storage: 'DAILY_FLOW',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Outbound website/link taps reported by a social provider, or future GA4/UTM-attributed clicks.',
    caveat: 'Not attribution; platform click definitions differ and may not reconcile with GA4 sessions.',
    higherIsBetter: true,
  },
  WEBSITE_SESSIONS: {
    key: 'WEBSITE_SESSIONS',
    label: 'Website sessions',
    unit: 'count',
    storage: 'FUTURE',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Reserved canonical metric for a future Google Analytics 4 connector.',
    caveat: 'No GA4 connector is implemented in this phase; the metric is absent (not zero) until a source is connected.',
    higherIsBetter: true,
  },
  WEBSITE_CONVERSIONS: {
    key: 'WEBSITE_CONVERSIONS',
    label: 'Website conversions',
    unit: 'count',
    storage: 'FUTURE',
    periodPolicy: 'SUM',
    crossAccountPolicy: 'SUM',
    description: 'Reserved canonical metric for future GA4/UTM-attributed conversions.',
    caveat: 'No conversion source is implemented in this phase; the metric is absent (not zero) until a source is connected.',
    higherIsBetter: true,
  },
}

export function getMetricDefinition(key: string): MetricDefinition | null {
  return Object.prototype.hasOwnProperty.call(METRIC_DEFINITIONS, key)
    ? METRIC_DEFINITIONS[key as CanonicalMetricKey]
    : null
}

export function isCanonicalMetricKey(key: string): key is CanonicalMetricKey {
  return Object.prototype.hasOwnProperty.call(METRIC_DEFINITIONS, key)
}

/** A provider metric mapping preserves the provider's own name. */
export const PROVIDER_METRIC_MAP: Record<ProviderAnalyticsKey, Record<string, {
  metricKey: CanonicalMetricKey
  isEstimated?: boolean
  note?: string
}>> = {
  LINKEDIN_PAGE: {
    'organizationalEntityShareStatistics.impressionCount': { metricKey: 'IMPRESSIONS' },
    'organizationalEntityShareStatistics.uniqueImpressionsCount': { metricKey: 'REACH', isEstimated: true },
    'organizationalEntityShareStatistics.likeCount': { metricKey: 'LIKES' },
    'organizationalEntityShareStatistics.commentCount': { metricKey: 'COMMENTS' },
    'organizationalEntityShareStatistics.shareCount': { metricKey: 'SHARES' },
    'organizationalEntityShareStatistics.clickCount': { metricKey: 'LINK_CLICKS' },
    'organizationalEntityShareStatistics.derivedEngagement': { metricKey: 'ENGAGEMENTS', note: 'clickCount + likeCount + commentCount + shareCount (LinkedIn organic engagement definition)' },
    'organizationalEntityShareStatistics.engagement': { metricKey: 'ENGAGEMENT_RATE', note: 'Provider-reported organic engagement ratio (organic clicks, likes, comments and shares over impressions)' },
    'derived:organizationalEntityShareStatistics.engagement': { metricKey: 'ENGAGEMENT_RATE', note: 'Derived organic engagement ratio: (clicks + likes + comments + shares) / impressions' },
    'postShareStatistics.impressionCount': { metricKey: 'IMPRESSIONS', note: 'Lifetime post impressions from LinkedIn organizationalEntityShareStatistics specific-share query' },
    'postShareStatistics.uniqueImpressionsCount': { metricKey: 'REACH', isEstimated: true, note: 'Lifetime unique post impressions; non-additive' },
    'postShareStatistics.likeCount': { metricKey: 'LIKES' },
    'postShareStatistics.commentCount': { metricKey: 'COMMENTS' },
    'postShareStatistics.shareCount': { metricKey: 'SHARES' },
    'postShareStatistics.clickCount': { metricKey: 'LINK_CLICKS', note: 'LinkedIn organic clicks on the post; not necessarily outbound link clicks' },
    'postShareStatistics.derivedEngagement': { metricKey: 'ENGAGEMENTS', note: 'Post-level clickCount + likeCount + commentCount + shareCount (LinkedIn organic engagement definition)' },
    'postShareStatistics.engagement': { metricKey: 'ENGAGEMENT_RATE', note: 'Provider-reported organic engagement ratio for the post' },
    'derived:postShareStatistics.engagement': { metricKey: 'ENGAGEMENT_RATE', note: 'Derived organic engagement ratio for the post: (clicks + likes + comments + shares) / impressions' },
    'organizationalEntityFollowerStatistics.followerGains.organicFollowerGain': { metricKey: 'FOLLOWER_GAINS' },
    'organizationalEntityFollowerStatistics.followerGains.paidFollowerGain': { metricKey: 'FOLLOWER_GAINS' },
    'networkSizes.firstDegreeSize': { metricKey: 'FOLLOWERS' },
    'organizationPageStatistics.views.allPageViews.pageViews': { metricKey: 'PROFILE_VIEWS' },
  },
  LINKEDIN_PERSONAL: {
    'memberCreatorPostAnalytics.IMPRESSION': { metricKey: 'IMPRESSIONS' },
    'memberCreatorPostAnalytics.MEMBERS_REACHED': { metricKey: 'REACH', isEstimated: true },
    'memberCreatorPostAnalytics.REACTION': { metricKey: 'LIKES' },
    'memberCreatorPostAnalytics.COMMENT': { metricKey: 'COMMENTS' },
    'memberCreatorPostAnalytics.RESHARE': { metricKey: 'SHARES' },
    'memberCreatorPostAnalytics.POST_SAVE': { metricKey: 'SAVES' },
    'memberCreatorPostAnalytics.LINK_CLICKS': { metricKey: 'LINK_CLICKS' },
    'memberCreatorPostAnalytics.FOLLOWER_GAINED_FROM_CONTENT': { metricKey: 'FOLLOWER_GAINS' },
    'memberCreatorPostAnalytics.PROFILE_VIEW_FROM_CONTENT': { metricKey: 'PROFILE_VIEWS' },
    'memberCreatorPostAnalytics.derivedEngagement': { metricKey: 'ENGAGEMENTS', note: 'REACTION + COMMENT + RESHARE (LinkedIn member post engagement composition; distinct from Company Page organic clicks definition)' },
  },
  BLUESKY: {
    'actor.getProfile.followersCount': { metricKey: 'FOLLOWERS' },
    'post.likeCount': { metricKey: 'LIKES' },
    'post.replyCount': { metricKey: 'COMMENTS' },
    'post.repostCount': { metricKey: 'SHARES' },
    'post.quoteCount': { metricKey: 'SHARES' },
    'post.derivedEngagement': { metricKey: 'ENGAGEMENTS', note: 'likeCount + repostCount + replyCount + quoteCount' },
  },
  TELEGRAM: {
    'getChatMemberCount': { metricKey: 'FOLLOWERS' },
  },
  TUMBLR: {
    'userInfo.blogs.followers': { metricKey: 'FOLLOWERS' },
    'blogPosts.note_count': { metricKey: 'ENGAGEMENTS', isEstimated: true, note: 'Tumblr notes combine likes, reblogs and replies; per-type counts are not requested' },
  },
  PINTEREST: {
    'userAccount.follower_count': { metricKey: 'FOLLOWERS' },
    'userAccountAnalytics.IMPRESSION': { metricKey: 'IMPRESSIONS' },
    'userAccountAnalytics.ENGAGEMENT': { metricKey: 'ENGAGEMENTS' },
    'userAccountAnalytics.OUTBOUND_CLICK': { metricKey: 'LINK_CLICKS' },
    'userAccountAnalytics.PIN_CLICK': { metricKey: 'PIN_CLICKS' },
    'userAccountAnalytics.SAVE': { metricKey: 'SAVES' },
    'pinAnalytics.IMPRESSION': { metricKey: 'IMPRESSIONS' },
    'pinAnalytics.OUTBOUND_CLICK': { metricKey: 'LINK_CLICKS' },
    'pinAnalytics.PIN_CLICK': { metricKey: 'PIN_CLICKS' },
    'pinAnalytics.SAVE': { metricKey: 'SAVES' },
    'pinAnalytics.TOTAL_COMMENTS': { metricKey: 'COMMENTS' },
    'pinAnalytics.TOTAL_REACTIONS': { metricKey: 'LIKES' },
    'pinAnalytics.PROFILE_VISIT': { metricKey: 'PROFILE_VIEWS' },
    'pinAnalytics.USER_FOLLOW': { metricKey: 'FOLLOWER_GAINS' },
    'pinAnalytics.VIDEO_MRC_VIEW': { metricKey: 'VIDEO_VIEWS' },
  },
  INSTAGRAM: {
    'account.views': { metricKey: 'CONTENT_VIEWS', note: 'Meta views metric includes reels/posts/stories; not interchangeable with impressions, reach or video-only views' },
    'account.reach': { metricKey: 'REACH', isEstimated: true },
    'account.accounts_engaged': { metricKey: 'ENGAGEMENTS', isEstimated: true },
    'account.likes': { metricKey: 'LIKES' },
    'account.comments': { metricKey: 'COMMENTS' },
    'account.saves': { metricKey: 'SAVES' },
    'account.shares': { metricKey: 'SHARES' },
    'account.website_clicks': { metricKey: 'WEBSITE_CLICKS' },
    'account.profile_views': { metricKey: 'PROFILE_VIEWS' },
    'account.replies': { metricKey: 'COMMENTS', note: 'Instagram story replies (separate provider surface from post comments)' },
    'account.reposts': { metricKey: 'SHARES' },
    'account.total_interactions': { metricKey: 'ENGAGEMENTS', note: 'Provider-defined total interactions including ads; not the same composition as accounts_engaged' },
    'profile.followers_count': { metricKey: 'FOLLOWERS', note: 'Current Instagram professional account follower count snapshot' },
    'media.views': { metricKey: 'CONTENT_VIEWS', note: 'Meta views metric is surface-dependent; not interchangeable with video-only views' },
    'media.reach': { metricKey: 'REACH', isEstimated: true },
    'media.likes': { metricKey: 'LIKES' },
    'media.comments': { metricKey: 'COMMENTS' },
    'media.saves': { metricKey: 'SAVES' },
    'media.shares': { metricKey: 'SHARES' },
    'media.reposts': { metricKey: 'SHARES' },
    'media.total_interactions': { metricKey: 'ENGAGEMENTS' },
  },
  FACEBOOK_PAGE: {
    'page.page_media_view': { metricKey: 'IMPRESSIONS' },
    'page.page_total_media_view_unique': { metricKey: 'REACH', isEstimated: true },
    'page.page_follows': { metricKey: 'FOLLOWERS' },
    'page.page_post_engagements': { metricKey: 'ENGAGEMENTS' },
    'post.post_media_view': { metricKey: 'IMPRESSIONS' },
    'post.post_total_media_view_unique': { metricKey: 'REACH', isEstimated: true },
  },
  THREADS: {
    'media.views': { metricKey: 'CONTENT_VIEWS', note: 'Threads media views count plays/displays across content types; not interchangeable with impressions, reach or video-only views' },
    'media.likes': { metricKey: 'LIKES' },
    'media.replies': { metricKey: 'COMMENTS' },
    'media.reposts': { metricKey: 'SHARES' },
    'media.quotes': { metricKey: 'SHARES' },
    'media.shares': { metricKey: 'SHARES' },
    'user.views': { metricKey: 'PROFILE_VIEWS' },
    'user.likes': { metricKey: 'LIKES' },
    'user.replies': { metricKey: 'COMMENTS' },
    'user.reposts': { metricKey: 'SHARES' },
    'user.quotes': { metricKey: 'SHARES' },
    'user.clicks': { metricKey: 'LINK_CLICKS' },
    'user.followers_count': { metricKey: 'FOLLOWERS' },
  },
  YOUTUBE: {
    'reports.views': { metricKey: 'VIDEO_VIEWS' },
    'channels.statistics.subscriberCount': { metricKey: 'FOLLOWERS', note: 'Current YouTube channel subscriber count snapshot' },
    'video.statistics.viewCount': { metricKey: 'VIDEO_VIEWS', note: 'Lifetime public video view count snapshot' },
    'video.statistics.likeCount': { metricKey: 'LIKES', note: 'Lifetime public video like count snapshot' },
    'video.statistics.commentCount': { metricKey: 'COMMENTS', note: 'Lifetime public video comment count snapshot' },
    'reports.likes': { metricKey: 'LIKES' },
    'reports.comments': { metricKey: 'COMMENTS' },
    'reports.shares': { metricKey: 'SHARES' },
    'reports.estimatedMinutesWatched': { metricKey: 'WATCH_TIME_SECONDS', note: 'minutes × 60 normalized by collector' },
    'reports.subscribersGained': { metricKey: 'FOLLOWER_GAINS' },
    'reports.subscribersLost': { metricKey: 'FOLLOWER_LOSSES' },
  },
  TIKTOK: {
    'user.follower_count': { metricKey: 'FOLLOWERS' },
    'video.like_count': { metricKey: 'LIKES' },
    'video.comment_count': { metricKey: 'COMMENTS' },
    'video.share_count': { metricKey: 'SHARES' },
    'video.view_count': { metricKey: 'VIDEO_VIEWS' },
  },
  TWITTER: {
    'user.public_metrics.followers_count': { metricKey: 'FOLLOWERS' },
    'tweet.public_metrics.like_count': { metricKey: 'LIKES' },
    'tweet.public_metrics.reply_count': { metricKey: 'COMMENTS' },
    'tweet.public_metrics.retweet_count': { metricKey: 'SHARES' },
    'tweet.public_metrics.quote_count': { metricKey: 'SHARES' },
    'tweet.public_metrics.bookmark_count': { metricKey: 'SAVES' },
    'tweet.public_metrics.impression_count': { metricKey: 'IMPRESSIONS' },
    'tweet.non_public_metrics.url_link_clicks': { metricKey: 'LINK_CLICKS' },
    'tweet.public_metrics.view_count': { metricKey: 'VIDEO_VIEWS' },
  },
}

export function finiteMetricValue(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value
}

/**
 * Map one provider metric to the canonical model. Unknown metrics and missing
 * values return null so callers never fabricate a zero.
 */
export function mapProviderMetric(
  providerKey: ProviderAnalyticsKey,
  providerMetric: string,
  value: unknown,
): NormalizedMetricRecord | null {
  const numeric = finiteMetricValue(value)
  if (numeric === null) return null
  const mapping = PROVIDER_METRIC_MAP[providerKey]?.[providerMetric]
  if (!mapping) return null
  const definition = METRIC_DEFINITIONS[mapping.metricKey]
  return {
    metricKey: mapping.metricKey,
    providerMetric,
    value: numeric,
    unit: definition.unit,
    isEstimated: mapping.isEstimated === true,
    source: 'PROVIDER',
    ...(mapping.note ? { metadata: { providerNote: mapping.note } } : {}),
  }
}

export interface SumKnownResult {
  value: number | null
  knownCount: number
  totalCount: number
}

/** Sum only known values; if nothing is known the result is null, never 0. */
export function sumKnown(values: Array<number | null | undefined>): SumKnownResult {
  let sum = 0
  let known = 0
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value
      known++
    }
  }
  return { value: known > 0 ? sum : null, knownCount: known, totalCount: values.length }
}

export interface DailyAggregationResult {
  value: number | null
  reason?: 'missing' | 'non_additive'
  daysCovered: number
  daysProvided: number
  latestKnown: number | null
  latestKnownIndex: number | null
}

/**
 * Aggregate a metric's daily series according to its definition.
 * Non-additive metrics (reach) intentionally return null for a period total,
 * while still exposing the latest known daily value for diagnostics.
 */
export function aggregateDailySeries(
  metricKey: CanonicalMetricKey,
  dailyValues: Array<number | null | undefined>,
): DailyAggregationResult {
  const definition = METRIC_DEFINITIONS[metricKey]
  let known = 0
  let sum = 0
  let latest: number | null = null
  let latestIndex: number | null = null
  for (let i = 0; i < dailyValues.length; i++) {
    const value = dailyValues[i]
    if (typeof value === 'number' && Number.isFinite(value)) {
      known++
      sum += value
      latest = value
      latestIndex = i
    }
  }
  const base = {
    daysCovered: known,
    daysProvided: dailyValues.length,
    latestKnown: latest,
    latestKnownIndex: latestIndex,
  }
  if (known === 0) return { ...base, value: null, reason: 'missing' }
  if (definition.periodPolicy === 'NON_ADDITIVE' || definition.periodPolicy === 'RATIO' || definition.periodPolicy === 'NET_CHANGE' || definition.periodPolicy === 'LATEST_SUM') {
    return { ...base, value: null, reason: 'non_additive' }
  }
  return { ...base, value: sum }
}

export function deriveNetChange(current: number | null | undefined, baseline: number | null | undefined): number | null {
  if (typeof current !== 'number' || !Number.isFinite(current)) return null
  if (typeof baseline !== 'number' || !Number.isFinite(baseline)) return null
  return current - baseline
}

export function computeEngagementRate(engagements: number | null | undefined, impressions: number | null | undefined): number | null {
  if (typeof engagements !== 'number' || !Number.isFinite(engagements)) return null
  if (typeof impressions !== 'number' || !Number.isFinite(impressions) || impressions <= 0) return null
  return engagements / impressions
}

export interface ComparableDelta {
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  reason?: string
}

/**
 * Compare two periods only when they are compatible: equal period length, same
 * metric definition/version, and the same set of accounts has data in both
 * periods. Otherwise the delta is null with a machine-readable reason.
 */
export function comparableDelta(input: {
  current: number | null
  previous: number | null
  currentAccounts: string[]
  previousAccounts: string[]
  currentDays: number
  previousDays: number
  unit: MetricUnit
  metricKey: string
}): ComparableDelta {
  const { current, previous, currentAccounts, previousAccounts, currentDays, previousDays, unit, metricKey } = input
  if (currentDays !== previousDays || currentDays <= 0) {
    return { delta: null, deltaPct: null, comparable: false, reason: 'period_length_mismatch' }
  }
  if (typeof current !== 'number' || !Number.isFinite(current) || typeof previous !== 'number' || !Number.isFinite(previous)) {
    return { delta: null, deltaPct: null, comparable: false, reason: 'missing_period_data' }
  }
  if (!sameAccountSet(currentAccounts, previousAccounts)) {
    return { delta: null, deltaPct: null, comparable: false, reason: 'coverage_mismatch' }
  }
  validateMetricUnit(metricKey, unit)
  const delta = current - previous
  let deltaPct: number | null = null
  if (unit !== 'ratio' && previous !== 0) deltaPct = delta / Math.abs(previous)
  return { delta, deltaPct, comparable: true }
}

// Metric key is part of the signature so callers cannot accidentally compare
// across definitions; keep a small deterministic guard for ratio units.
function validateMetricUnit(metricKey: string, unit: MetricUnit): void {
  const def = getMetricDefinition(metricKey)
  if (!def) throw new Error(`Unknown metric definition: ${metricKey}`)
  if (def.unit !== unit) throw new Error(`Metric unit mismatch for ${metricKey}`)
}

export function sameAccountSet(a: string[], b: string[]): boolean {
  const left = [...new Set(a)].sort()
  const right = [...new Set(b)].sort()
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

export function coverageOf(accountsWithData: string[], accountsTotal: number): {
  accountsWithData: number
  accountsTotal: number
  percent: number | null
} {
  const unique = new Set(accountsWithData).size
  return {
    accountsWithData: unique,
    accountsTotal,
    percent: accountsTotal > 0 ? Math.round((unique / accountsTotal) * 100) : null,
  }
}
