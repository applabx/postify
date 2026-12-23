import type { AnalyticsAccountLike, ProviderAnalyticsKey } from './types'

export type ProviderCapabilityStatus =
  | 'available'
  | 'missing_scope'
  | 'missing_credentials'
  | 'missing_configuration'
  | 'missing_identifier'
  | 'token_expired'
  | 'paused'
  | 'paid_not_approved'
  | 'approval_required'
  | 'collector_planned'
  | 'not_supported'
  | 'account_inactive'

export interface ProviderCapability {
  providerKey: ProviderAnalyticsKey
  platform: string
  accountTypes: string[]
  label: string
  verification: 'official_docs' | 'partially_verified'
  verifiedAt: string
  capabilities: {
    accountLevel: string[]
    postLevel: string[]
    audience: string[]
    historical: string
  }
  requiredScopes: string[]
  /** Mutually exclusive scope sets for providers with multiple login flows (e.g. Instagram). */
  requiredScopeSets?: string[][]
  existingAppScopes: string[]
  missingScopes: string[]
  authNotes: string
  additionalApproval: string | null
  rateLimits: string
  costs: string
  retention: string
  publishingCompatibility: string
  blockers: string[]
  verifiedCapabilities: string[]
  unverifiedAssumptions: string[]
  collector: {
    status: 'implemented' | 'planned' | 'blocked' | 'paused' | 'paid_not_approved'
    id: string | null
    note: string
  }
  maxBackfillDays: number | null
  docs: string[]
}

/**
 * Verified provider analytics capability matrix (official documentation
 * reviewed 2026-12-22). Anything not confirmed against official docs is listed
 * under `unverifiedAssumptions` instead of being presented as verified.
 */
export const PROVIDER_CAPABILITIES: Record<ProviderAnalyticsKey, ProviderCapability> = {
  LINKEDIN_PERSONAL: {
    providerKey: 'LINKEDIN_PERSONAL',
    platform: 'LINKEDIN',
    accountTypes: ['PERSONAL'],
    label: 'LinkedIn Personal',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['Member aggregated post analytics (impressions, members reached, reactions, comments, reshares, saves, link clicks, profile views from content, followers gained from content)'],
      postLevel: ['Per-post analytics via memberCreatorPostAnalytics entity finder', 'Daily or total aggregation; dateRange supported'],
      audience: ['No verified follower count or demographic endpoint in official docs reviewed'],
      historical: 'memberCreatorPostAnalytics supports dateRange and DAILY aggregation; official docs do not state a retention window (unverified).',
    },
    requiredScopes: ['r_member_postAnalytics'],
    existingAppScopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
    missingScopes: ['r_member_postAnalytics'],
    authNotes: 'Same LinkedIn Community Management app; r_member_postAnalytics requires additional member consent.',
    additionalApproval: 'Request r_member_postAnalytics on the LinkedIn app and reconnect; current app is not provisioned for it.',
    rateLimits: 'Endpoint-specific daily limits (application + member), reset at midnight UTC; 429 on throttle. Exact limits shown only in LinkedIn Developer Portal Analytics after first call.',
    costs: 'No API fee documented.',
    retention: 'Not stated in official docs reviewed; verify before relying on historical backfills.',
    publishingCompatibility: 'Existing w_member_social publishing is unaffected; analytics needs a new scope/consent and reconnection.',
    blockers: ['Missing scope r_member_postAnalytics (not requested today)', 'Requires member consent/reauthorization', 'Retention window unverified'],
    verifiedCapabilities: ['memberCreatorPostAnalytics metric types and dateRange/aggregation contract (Microsoft Learn, Marketing 2026-11)', 'Permission r_member_postAnalytics'],
    unverifiedAssumptions: ['Historical retention window', 'Whether existing app approval automatically grants r_member_postAnalytics without app review'],
    collector: {
      status: 'implemented',
      id: 'linkedin-personal',
      note: 'Guarded collector requires r_member_postAnalytics; fixture-tested, no live canary yet. Returns skipped without network calls when the scope is absent.',
    },
    maxBackfillDays: 365,
    docs: [
      'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics?view=li-lms-2026-11',
      'https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits',
    ],
  },
  LINKEDIN_PAGE: {
    providerKey: 'LINKEDIN_PAGE',
    platform: 'LINKEDIN',
    accountTypes: ['PAGE'],
    label: 'LinkedIn Company Pages',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['Share statistics: impressions, unique impressions, clicks, likes, comments, shares, organic engagement ratio', 'Follower statistics: time-bound follower gains (organic/paid), lifetime follower demographics', 'Organization network size (total followers)', 'Page view statistics by day/month'],
      postLevel: ['Share/UGC post statistics via share/ugcPost URNs (lifetime only for specific posts)', 'Social actions likes/comments summary'],
      audience: ['Lifetime follower demographics by geo, function, industry, seniority, staff count, association type; total count via networkSizes'],
      historical: 'Share statistics return a rolling 12-month window. Follower time-bound stats cover 12 months before the request date through 2 days before today (UTC). Page statistics support DAY or MONTH intervals.',
    },
    requiredScopes: ['rw_organization_admin'],
    existingAppScopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
    missingScopes: [],
    authNotes: 'Authenticated member must be an ADMINISTRATOR of the organization. Current Postify LinkedIn app already requests rw_organization_admin and r_organization_social.',
    additionalApproval: 'Community Management API Standard tier already used by the current app; Page admin role required.',
    rateLimits: 'Endpoint-specific daily limits (application + member), reset at midnight UTC; 429 on throttle; exact limits in Developer Portal Analytics.',
    costs: 'No API fee documented. Career Page statistics are a separate paid LinkedIn product and are not required.',
    retention: 'Share statistics rolling 12 months; follower time-bound stats 12 months back to 2 days ago UTC; page stats time-bound retention not stated in the page fetched.',
    publishingCompatibility: 'Existing Company Page publishing scopes cover analytics (rw_organization_admin). No OAuth change required if existing token holds the scope.',
    blockers: [],
    verifiedCapabilities: [
      'Organization Share Statistics schema, timeIntervals DAY/MONTH, rolling 12 months, permission rw_organization_admin',
      'Organization Follower Statistics lifetime/time-bound schema, 12-month minus 2-day window, permission rw_organization_admin',
      'Organization Page Statistics views/clicks, timeIntervals DAY/MONTH, permission rw_organization_admin',
      'Network size endpoint and permissions/retention from official Microsoft Learn docs',
    ],
    unverifiedAssumptions: ['Page statistics retention window', 'Exact endpoint rate limits (published only in Developer Portal)'],
    collector: {
      status: 'implemented',
      id: 'linkedin-page',
      note: 'Collects account snapshots + daily share/follower/page metrics plus historical post discovery and batched lifetime per-post statistics; org and post snapshots are stored separately to prevent double counting.',
    },
    maxBackfillDays: 365,
    docs: [
      'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics?view=li-lms-2026-11',
      'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/follower-statistics?view=li-lms-2026-10',
      'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/page-statistics?view=li-lms-2026-11',
      'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-network-size?view=li-lms-2026-11',
    ],
  },
  INSTAGRAM: {
    providerKey: 'INSTAGRAM',
    platform: 'INSTAGRAM',
    accountTypes: ['PERSONAL'],
    label: 'Instagram (Professional)',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['views, reach, accounts_engaged, total_interactions, likes, comments, saves, shares, replies, profile_views, website_clicks, profile_links_taps', 'follower_count (daily new followers; last 30 days), active_follower_count (>=100 followers, from 2026-07-07), follows_and_unfollows', 'follower_demographics / engaged_audience_demographics (>=100 followers; top 45 performers)'],
      postLevel: ['views, reach, likes, comments, saves, shares, total_interactions, profile_visits, follows, reposts', 'Reels: ig_reels_avg_watch_time, ig_reels_video_view_total_time, reels_skip_rate, crossposted_views', 'Stories (24h only): replies, navigation, link_clicks, profile_activity'],
      audience: ['Follower and engaged/reached audience demographics by age, city, country, gender; >=100 followers; ages/percentages estimated'],
      historical: 'Insights data is stored for up to 2 years; metrics may be delayed up to 48 hours. Stories metrics only 24 hours unless captured by webhook. viewers kept 200 days. Albums have no insights. Impressions deprecated for media created after 2024-07-02 / v22+ from 2025-04-21.',
    },
    requiredScopes: ['instagram_basic', 'instagram_manage_insights'],
    requiredScopeSets: [
      ['instagram_basic', 'instagram_manage_insights'],
      ['instagram_business_basic', 'instagram_business_manage_insights'],
    ],
    existingAppScopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list', 'instagram_basic', 'instagram_content_publish', 'public_profile', 'email'],
    missingScopes: ['instagram_manage_insights'],
    authNotes: 'Supports both authorization flows: legacy Facebook Login for Business (graph.facebook.com; instagram_basic + instagram_manage_insights) and independent Instagram API with Instagram Login (graph.instagram.com; instagram_business_basic + instagram_business_manage_insights). Existing Facebook-linked accounts need instagram_manage_insights; independent Instagram Login accounts use the instagram_business_* insights permission set and should not be forced to reconnect through Facebook.',
    additionalApproval: 'Meta App Review + Business Verification for Advanced Access to serve accounts the app does not own/manage; Standard Access is limited to app-role/managed accounts.',
    rateLimits: 'Business Use Case: calls in a rolling 24h = 4,800 × account impressions (per app + app-user pair). Error 80002 on throttle; X-Business-Use-Case-Usage header.',
    costs: 'No per-call API fee documented.',
    retention: 'Media/account insights up to 2 years; viewers 200 days; stories 24 hours; data delayed up to 48 hours. Missing data returns empty, never zero.',
    publishingCompatibility: 'Existing instagram_content_publish publishing is unaffected; adding insights requires requesting instagram_manage_insights and user reconnection.',
    blockers: ['Missing an insights scope set for the account authorization flow (instagram_manage_insights for Facebook Login or instagram_business_manage_insights for Instagram Login)', 'Meta App Review / Advanced Access (and Business Verification) for non-managed accounts', 'App Review may also require ads permissions for Business Manager-linked Pages (docs)'],
    verifiedCapabilities: [
      'Instagram Account Insights metric table, periods, limitations, permissions and 2-year storage',
      'Instagram Media Insights metric table, 2-year storage, 48h delay, story 24h and album limitation',
      'Instagram Platform overview: Unified/Instagram/Facebook Login setups, Advanced Access requires App Review + Business Verification',
      'Graph API rate limits: Instagram BUC 4,800 × impressions / 24h',
    ],
    unverifiedAssumptions: ['Exact behavior of metrics marked "in development" by Meta', 'Whether current app has any extra Business Manager role permissions not visible in code'],
    collector: {
      status: 'implemented',
      id: 'instagram',
      note: 'Guarded collector detects Facebook Login vs independent Instagram Login scopes and host, refuses network calls without the matching insights scopes, and never uses legacy Graph permissions for an Instagram Login token. Fixture-tested; live access still requires provider approval.',
    },
    maxBackfillDays: 730,
    docs: [
      'https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights.md',
      'https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights',
      'https://developers.facebook.com/documentation/instagram-platform/overview',
      'https://developers.facebook.com/docs/graph-api/overview/rate-limiting',
    ],
  },
  FACEBOOK_PAGE: {
    providerKey: 'FACEBOOK_PAGE',
    platform: 'FACEBOOK',
    accountTypes: ['PAGE'],
    label: 'Facebook Pages',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['Page Insights metrics that survived 2025–2026 deprecations: page_media_view, page_total_media_view_unique, page_follows, page_post_engagements (per current docs; several legacy page_impressions/page_fans metrics are deprecated)', 'Page post insights and reaction totals'],
      postLevel: ['Post media views/reach (post_media_view, post_total_media_view_unique), reaction breakdowns, clicks, video insights via Page post insights'],
      audience: ['page_follows demographics/metrics remain partly documented; many legacy page_fans demographic metrics were deprecated (Nov 15, 2025 / 2024)'],
      historical: 'Public Page metric data is stored for 2 years; unpublished Page data for 5 days. Deprecated metrics return invalid-metric errors for all API versions.',
    },
    requiredScopes: ['pages_read_engagement', 'read_insights'],
    existingAppScopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list', 'instagram_basic', 'instagram_content_publish', 'public_profile', 'email'],
    missingScopes: ['read_insights'],
    authNotes: 'Requires a Page access token and the analyze Page task; docs require pages_read_engagement + read_insights.',
    additionalApproval: 'Meta App Review for read_insights; Page task/role. Integration is currently paused by project policy — do not resume or request reconnection as part of analytics.',
    rateLimits: 'Page/System User tokens use BUC: calls in 24h = 4,800 × engaged users; user/app tokens use Platform Rate Limits; Page error 80001/32.',
    costs: 'No per-call API fee documented.',
    retention: 'Public Page metric data 2 years; unpublished Page data 5 days; deprecated metrics unavailable.',
    publishingCompatibility: 'Existing Facebook publishing is paused by project policy; analytics work must not modify Facebook OAuth/publishing.',
    blockers: ['Facebook integration is paused by project policy (do not resume)', 'Missing read_insights scope', 'Several Page Insights metrics deprecated; only current replacement metrics may be used', 'Meta App Review required'],
    verifiedCapabilities: [
      'Get Page Insights permissions (pages_read_engagement + read_insights), Page access token, 2-year public / 5-day unpublished retention',
      'Official deprecated Facebook Page Insights metric list (June 2025, Nov 2025, March 2024)',
      'Graph API Pages BUC rate limits',
    ],
    unverifiedAssumptions: ['Exact current replacement metric availability for every Page type (Meta docs warn several are in flux)', 'Current production Meta app permissions cannot be read without credentials'],
    collector: {
      status: 'paused',
      id: 'facebook-page',
      note: 'Disabled by policy while Facebook integration is paused. Collector returns a skipped result and performs no network calls.',
    },
    maxBackfillDays: 730,
    docs: [
      'https://developers.facebook.com/documentation/pages-api/platforminsights/page',
      'https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics',
      'https://developers.facebook.com/docs/graph-api/overview/rate-limiting',
    ],
  },
  THREADS: {
    providerKey: 'THREADS',
    platform: 'THREADS',
    accountTypes: ['PERSONAL'],
    label: 'Threads',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['User insights: views (profile views time series), likes, replies, reposts, quotes, clicks (link totals), followers_count, follower_demographics (>=100 followers)'],
      postLevel: ['Media insights: views, likes, replies, reposts, quotes, shares (all lifetime per media; some marked in development; REPOST_FACADE empty)'],
      audience: ['follower_demographics by country, city, age or gender; profile must have >=100 followers'],
      historical: 'User insights support since/until but reject dates before 2024-04-13 (Unix 1712991600); docs warn user insights not guaranteed before 2024-06-01. Default range is yesterday through today.',
    },
    requiredScopes: ['threads_basic', 'threads_manage_insights'],
    existingAppScopes: ['threads_basic', 'threads_content_publish'],
    missingScopes: ['threads_manage_insights'],
    authNotes: 'Separate Threads OAuth token; insights endpoints need threads_manage_insights in addition to threads_basic.',
    additionalApproval: 'Advanced Access for non-test users; Meta App Review.',
    rateLimits: 'BUC: calls in 24h = 4,800 × impressions (minimum impressions floor 10); CPU/time limits per docs; publishing limits 250 posts/24h, 1,000 replies/24h.',
    costs: 'No per-call API fee documented.',
    retention: 'User insights earliest date 2024-04-13; no explicit expiry window documented in the fetched official page. Media insights are lifetime snapshots.',
    publishingCompatibility: 'Existing threads_content_publish publishing is unaffected; adding threads_manage_insights requires reconnection and approval.',
    blockers: ['Missing scope threads_manage_insights', 'Advanced Access / App Review', 'User insights history cannot be fetched before 2024-04-13'],
    verifiedCapabilities: [
      'Threads Insights API permissions, media metric list, user metric list, since/until limits and demographic threshold',
      'Threads API overview rate limits and publishing limits',
    ],
    unverifiedAssumptions: ['Exact retention/expiry of historical user insights after the earliest-date floor', 'Metrics marked in development may change'],
    collector: {
      status: 'implemented',
      id: 'threads',
      note: 'Guarded collector requires threads_basic + threads_manage_insights; collects daily profile views, follower snapshot and media insights (lifetime) for recent/historical media. Fixture-tested; no live canary yet.',
    },
    maxBackfillDays: null,
    docs: [
      'https://developers.facebook.com/documentation/threads/insights',
      'https://developers.facebook.com/documentation/threads/overview',
      'https://developers.facebook.com/docs/graph-api/overview/rate-limiting',
    ],
  },
  PINTEREST: {
    providerKey: 'PINTEREST',
    platform: 'PINTEREST',
    accountTypes: ['BOARD'],
    label: 'Pinterest',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['user_account/analytics: ENGAGEMENT, ENGAGEMENT_RATE, IMPRESSION, OUTBOUND_CLICK, OUTBOUND_CLICK_RATE, PIN_CLICK, PIN_CLICK_RATE, SAVE, SAVE_RATE', 'user_account: follower_count, following_count', 'top_pins/top_video_pins endpoints'],
      postLevel: ['pins/{pin_id}/analytics and multi_pins/analytics: IMPRESSION, SAVE, SAVE_RATE, PIN_CLICK, OUTBOUND_CLICK, TOTAL_COMMENTS, TOTAL_REACTIONS, USER_FOLLOW, PROFILE_VISIT, VIDEO_MRC_VIEW, VIDEO_10S_VIEW, QUARTILE_95_PERCENT_VIEW, VIDEO_V50_WATCH_TIME, VIDEO_START, VIDEO_AVG_WATCH_TIME', 'pin_metrics param on pins/list for rolling 90d and lifetime summaries'],
      audience: ['Follower count on user_account; audience insights endpoints belong to ads_read and are not needed for organic accounts'],
      historical: 'Organic reporting supports a 90-day look back; start_date cannot be more than 90 days before today and end_date cannot be more than 90 days after start_date. Lifetime Pin metrics available for all Pin formats created since 2023-03-20 (older pins only Video/Idea formats).',
    },
    requiredScopes: ['pins:read', 'boards:read', 'user_accounts:read'],
    existingAppScopes: ['pins:read', 'pins:write', 'boards:read', 'boards:write', 'user_accounts:read'],
    missingScopes: [],
    authNotes: 'Existing Postify Pinterest OAuth already requests the required read scopes. top_pins requires user_accounts:read; pin analytics requires boards:read + pins:read. Postify stores one SocialAccount row per board; account-level metrics are collected once on a canonical board row (oldest created) while sibling board rows are skipped for account metrics, and Pin discovery covers all accessible boards.',
    additionalApproval: 'Pinterest Standard Access (Trial access has 1,000 requests/day and 300 writes/day; Standard access raises limits). Check app access tier in Pinterest developer dashboard.',
    rateLimits: 'Trial: 1,000 requests/day total. Standard: per-category limits per user/app, e.g. org_read 1,000/min, org_analytics 60/min; rate-limit headers/429. Collector bounds Pin discovery/analytics per sync via ANALYTICS_PINTEREST_* env caps.',
    costs: 'No API fee documented.',
    retention: '90-day lookback for organic reporting; lifetime Pin metrics since 2023-03-20 for legacy formats.',
    publishingCompatibility: 'Existing pins:write publishing scopes unchanged; analytics reads reuse current tokens.',
    blockers: [],
    verifiedCapabilities: [
      'Pinterest v5 OpenAPI schema for user_account/analytics + pins/analytics metric enums and 90-day range',
      'Organic analytics guide: 90-day lookback, pin_metrics 90d/lifetime, top pins endpoints',
      'OAuth scopes boards:read, pins:read, user_accounts:read',
      'Metrics glossary definitions (engagements, impressions, saves, clicks, video views)',
      'Rate-limit reference snippet (Trial 1,000/day; Standard per category; org_analytics 60/min)',
    ],
    unverifiedAssumptions: ['Exact Standard access approval status of the current production Pinterest app', 'Whether every account has a Business account required for some analytics', 'All board rows under one owner are assumed to share the same token user-account when deduping account-level analytics'],
    collector: {
      status: 'implemented',
      id: 'pinterest',
      note: 'Guarded by required OAuth scopes/credentials. Collects token user-account followers + daily analytics once on the canonical board row, discovers historical Pins across boards, and collects Pin analytics within bounded request budgets; sibling board rows skip account metrics to avoid double counting.',
    },
    maxBackfillDays: 90,
    docs: [
      'https://developers.pinterest.com/docs/analytics-and-reports/organic-reporting.md',
      'https://developers.pinterest.com/docs/api/v5/user_account-analytics.md',
      'https://developers.pinterest.com/docs/api/v5/pins-analytics.md',
      'https://developers.pinterest.com/docs/analytics-and-reports/metrics-glossary.md',
      'https://raw.githubusercontent.com/pinterest/api-description/main/v5/openapi.yaml',
    ],
  },
  YOUTUBE: {
    providerKey: 'YOUTUBE',
    platform: 'YOUTUBE',
    accountTypes: ['CHANNEL'],
    label: 'YouTube',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['YouTube Analytics reports.query: views, engagedViews, estimatedMinutesWatched, averageViewDuration, averageViewPercentage, likes, dislikes, comments, shares, subscribersGained, subscribersLost, uniques; dimensions day/month/video/country etc.', 'YouTube Reporting API bulk channel reports (reach/thumbnail impressions via Reporting API)'],
      postLevel: ['Channel video reports filtered by video dimension/filter; up to 500 video IDs per filter; playlist and traffic/device/geography dimensions'],
      audience: ['Demographics/geography dimensions in channel reports; age/gender/country where available and quota allows'],
      historical: 'Analytics API supports explicit start/end dates and day/month aggregation; processing latency typically 48–72h and the most recent days may be omitted. Reporting API bulk reports: historical 30 days from generation, non-historical 60 days (from docs).',
    },
    requiredScopes: ['https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/youtube.readonly'],
    existingAppScopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.force-ssl'],
    missingScopes: ['https://www.googleapis.com/auth/yt-analytics.readonly'],
    authNotes: 'Analytics API reports.query docs require yt-analytics.readonly for user metrics and youtube.readonly; existing Postify Google OAuth has youtube.readonly but not yt-analytics.readonly. YouTube Analytics API must also be enabled in the Google Cloud project.',
    additionalApproval: 'Google OAuth consent screen verification as applicable; YouTube API compliance audit for quota increases; enable YouTube Analytics API in the Google Cloud project.',
    rateLimits: 'YouTube Data API default 10,000 units/day for most endpoints plus 100 search.list and 100 videos.insert per day (reset midnight PT). Analytics API quota is evaluated per query and shown in Google Cloud Quotas (separate service quota).',
    costs: 'No per-call fee documented; constrained by Google Cloud quotas. Monetary metrics require yt-analytics-monetary.readonly and YPP membership (not needed for this phase).',
    retention: 'Analytics query data latency 48–72h; Reporting API bulk report files expire 30/60 days. Exact maximum query lookback not stated on the reports.query page fetched (unverified).',
    publishingCompatibility: 'Existing YouTube upload publishing is unaffected; analytics needs an additional read-only OAuth scope and user reconnection/API enablement.',
    blockers: ['Missing scope yt-analytics.readonly', 'Enable YouTube Analytics API in the Google Cloud project', 'New consent/reconnection; possible Google verification/audit', 'Channel must be owned by authorizing Google account'],
    verifiedCapabilities: [
      'YouTube Analytics reports.query parameters, scopes, dimensions/metrics (official docs)',
      'YouTube Analytics channel reports metric/ dimension tables (views, watch time, likes, comments, shares, subscribers gained/lost, demographics/geography)',
      'YouTube Data API default quota 10,000 units/day + 100 search / 100 insert buckets',
      'Analytics vs Reporting API data latency and Reporting API report expiry',
    ],
    unverifiedAssumptions: ['Exact YouTube Analytics API query quota default per project', 'Maximum historical query lookback window for channel reports'],
    collector: {
      status: 'implemented',
      id: 'youtube',
      note: 'Guarded collector requires yt-analytics.readonly + youtube.readonly; collects daily Analytics report metrics, channel subscriber snapshot and recent/historical video statistics snapshots. Fixture-tested; live access still requires scope/API enablement.',
    },
    maxBackfillDays: null,
    docs: [
      'https://developers.google.com/youtube/analytics/reference/reports/query',
      'https://developers.google.com/youtube/analytics/channel_reports',
      'https://developers.google.com/youtube/analytics/quotas',
      'https://developers.google.com/youtube/data/determine_quota_cost',
    ],
  },
  TIKTOK: {
    providerKey: 'TIKTOK',
    platform: 'TIKTOK',
    accountTypes: ['PERSONAL'],
    label: 'TikTok',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['user/info fields with user.info.stats: follower_count, following_count, likes_count, video_count'],
      postLevel: ['video/list and video/query public videos: like_count, comment_count, share_count, view_count (and metadata); max 20 videos per page; cursor is UTC ms and can fetch videos before a timestamp'],
      audience: ['No audience demographics/follower history endpoint verified in Display API'],
      historical: 'No time-series insights API; collect snapshots repeatedly. video/list supports pagination through recent public videos via cursor (max 20/page); older videos can be fetched by passing a timestamp cursor.',
    },
    requiredScopes: ['user.info.basic', 'user.info.stats', 'video.list'],
    existingAppScopes: ['user.info.basic', 'user.info.profile', 'video.upload', 'video.publish'],
    missingScopes: ['user.info.stats', 'video.list'],
    authNotes: 'Same TikTok Login Kit token; analytics fields need user.info.stats and video.list scopes.',
    additionalApproval: 'TikTok app review/audit and scope approval. Unaudited Content Posting clients are restricted to private viewing; Display API scopes may require review.',
    rateLimits: 'Display API: 600 requests/minute per endpoint (user/info, video/query, video/list) in a sliding one-minute window; HTTP 429 rate_limit_exceeded. Content Posting status fetch 30/min, upload 6/min.',
    costs: 'No API fee documented.',
    retention: 'Display API returns current public values; no historical time series is provided by the API. Store own snapshots.',
    publishingCompatibility: 'Existing video.upload/video.publish publishing is unaffected; analytics needs two additional read scopes and reconnection.',
    blockers: ['Missing scopes user.info.stats + video.list', 'TikTok app review/scope approval', 'No historical/audience insights; only snapshot metrics'],
    verifiedCapabilities: [
      'Get User Info fields and scope requirements (user.info.stats)',
      'List Videos scope video.list, pagination max 20, cursor timestamp semantics',
      'Display API rate limits (600/min per endpoint)',
    ],
    unverifiedAssumptions: ['Exact approval process/timeline for user.info.stats + video.list', 'Video Object field list not re-fetched in full (video metrics verified from official docs/search references)'],
    collector: {
      status: 'implemented',
      id: 'tiktok',
      note: 'Guarded collector requires user.info.basic + user.info.stats + video.list; collects follower snapshot and paginated public video metrics as lifetime snapshots (no fabricated time series). Fixture-tested; live access still requires scope approval.',
    },
    maxBackfillDays: null,
    docs: [
      'https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info',
      'https://developers.tiktok.com/doc/tiktok-api-v2-video-list',
      'https://developers.tiktok.com/docs/en/tiktok-api-v2-rate-limit',
    ],
  },
  BLUESKY: {
    providerKey: 'BLUESKY',
    platform: 'BLUESKY',
    accountTypes: ['PERSONAL'],
    label: 'Bluesky',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['app.bsky.actor.getProfile: followersCount, followsCount, postsCount (public, no auth required)'],
      postLevel: ['app.bsky.feed.getAuthorFeed: posts with likeCount, repostCount, replyCount, quoteCount; cursor pagination max 100 per page'],
      audience: ['No demographics or reach/impression endpoints verified'],
      historical: 'Author feed is paginated with cursor (newest first); public profile is a current snapshot. No historical follower series or impression history.',
    },
    requiredScopes: [],
    existingAppScopes: [],
    missingScopes: [],
    authNotes: 'Public AppView endpoints (public.api.bsky.app) need no OAuth; existing Postify account stores DID and app-password session JWT for publishing. Analytics collector uses public endpoints and does not require token refresh.',
    additionalApproval: 'None for public read endpoints.',
    rateLimits: 'PDS write points 5,000/hour and 35,000/day; read/AppView limits are application-specific and return 429 with Retry-After (byte-limit docs). Collector uses small page counts and recognizes Retry-After.',
    costs: 'Free.',
    retention: 'No provider retention guarantee for public feed/profile views; snapshots are stored by Postify from first collection.',
    publishingCompatibility: 'Existing Bluesky publishing unchanged; public read collector works even if the app-password session refreshed.',
    blockers: [],
    verifiedCapabilities: [
      'Official Bluesky AppView profile/feed endpoints and fields (followersCount, likeCount/repostCount/replyCount/quoteCount)',
      'Public getAuthorFeed cursor pagination max 100',
      'AT Protocol PDS rate limits (5,000 points/hour, 35,000 points/day) and 429 Retry-After behavior',
    ],
    unverifiedAssumptions: ['Exact shared AppView read quota per IP/app', 'Quote count availability on every post/version'],
    collector: {
      status: 'implemented',
      id: 'bluesky',
      note: 'Collects public profile follower snapshot and paginated author-feed content snapshots; no impressions/reach fabricated.',
    },
    maxBackfillDays: null,
    docs: [
      'https://docs.bsky.app/docs/tutorials/viewing-profiles',
      'https://docs.bsky.app/docs/tutorials/viewing-feeds',
      'https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed',
      'https://docs.bsky.app/docs/advanced-guides/rate-limits',
    ],
  },
  TELEGRAM: {
    providerKey: 'TELEGRAM',
    platform: 'TELEGRAM',
    accountTypes: ['CHANNEL'],
    label: 'Telegram',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['Bot API getChatMemberCount returns channel member count', 'getChat returns channel metadata'],
      postLevel: ['None verified via Bot API: Message object has no view/reaction/forward counters; channel post analytics are not exposed by Bot API'],
      audience: ['No demographics'],
      historical: 'None; only current member count snapshot via Bot API. Collect repeatedly to build history.',
    },
    requiredScopes: [],
    existingAppScopes: [],
    missingScopes: [],
    authNotes: 'Uses existing encrypted Telegram bot token from the connected channel account; bot must be able to query the chat (administrator in channel).',
    additionalApproval: 'None; channel must be administered by the bot.',
    rateLimits: 'Bot API broadcast limits (30 messages/sec default, paid broadcast option) apply to sends; getChatMemberCount limits are not separately documented on the Bot API page (unverified). Existing publishing already uses same bot token.',
    costs: 'Free for Bot API reads; paid broadcasts only affect high-volume sends, not analytics.',
    retention: 'No historical API; own snapshots.',
    publishingCompatibility: 'Existing sendMessage/sendPhoto/sendVideo publishing unchanged; analytics uses getChatMemberCount only.',
    blockers: [],
    verifiedCapabilities: [
      'Telegram Bot API getChatMemberCount method (returns integer)',
      'Telegram Bot API Message object fields do not include views/reactions',
    ],
    unverifiedAssumptions: ['Exact rate limit for getChatMemberCount', 'Whether member count includes all member types identically'],
    collector: {
      status: 'implemented',
      id: 'telegram',
      note: 'Collects channel member-count snapshot only; no fabricated post metrics.',
    },
    maxBackfillDays: null,
    docs: [
      'https://core.telegram.org/bots/api',
      'https://core.telegram.org/bots/api/methods/getchatmembercount.md',
      'https://core.telegram.org/bots/api/types/message.md',
    ],
  },
  TWITTER: {
    providerKey: 'TWITTER',
    platform: 'TWITTER',
    accountTypes: ['PERSONAL'],
    label: 'X (Twitter)',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['User public metrics (e.g. follower/following/post counts) via user lookup with users.read'],
      postLevel: ['Public metrics: retweet_count, quote_count, like_count, reply_count, impression_count, bookmark_count', 'Non-public/organic metrics for owned posts with user context: url_link_clicks, user_profile_clicks, engagements, impression_count, organic breakdown', 'Video media public view_count + non-public playback quartiles'],
      audience: ['No follower demographics or historical follower series'],
      historical: 'Non-public, organic and promoted metrics are only available for posts created within the last 30 days. Recent search is limited to the last 7 days. Owned user timeline is paginated/limited; full archive not part of pay-per-usage.',
    },
    requiredScopes: ['tweet.read', 'users.read', 'offline.access'],
    existingAppScopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    missingScopes: [],
    authNotes: 'Current Postify X OAuth already has read scopes + offline.access. However X API now uses paid pay-per-usage credits; no free analytics read tier is documented on current pricing page.',
    additionalApproval: 'Owner approval and purchased X API credits are required before any read call. Do not enable X automation or spend credits autonomously.',
    rateLimits: 'Pay-per-usage credits with per-endpoint pricing; reads capped at 3 million Post reads per monthly billing cycle on self-serve plans; deduplication within 24h UTC; spending limits/auto-recharge safeguards in Developer Console.',
    costs: 'PAID: $0.005 per Post resource read, $0.010 per User resource read (Owned Reads $0.001/resource for own tweets/followers etc. per docs), writes separate. No paid calls made by Postify.',
    retention: 'Non-public/organic/promoted metrics available only for posts created in last 30 days; recent search 7 days; public metrics remain on post/user objects.',
    publishingCompatibility: 'Existing tweet.write publishing unchanged; do not modify X automation. Analytics collector intentionally performs no calls until owner funds/approves credits.',
    blockers: ['Paid X API credits not approved (cost restriction)', 'No owner approval to spend on reads', 'Non-public metrics limited to 30 days; no audience demographics'],
    verifiedCapabilities: [
      'X API post metric fields (public/non-public/organic; 30-day limit; video playback quartiles)',
      'X API pay-per-usage pricing table (post read $0.005, user read $0.010, owned reads $0.001, 24h dedupe, 3M post reads/month cap)',
      'Recent search 7-day limit',
    ],
    unverifiedAssumptions: ['Current production X app tier/credits balance (not inspected; no credentials requested)', 'Exact user lookup public metrics field availability for every account type'],
    collector: {
      status: 'paid_not_approved',
      id: 'twitter',
      note: 'Skipped: paid API not approved. No X network calls or automation are enabled.',
    },
    maxBackfillDays: 30,
    docs: [
      'https://docs.x.com/x-api/fundamentals/metrics',
      'https://docs.x.com/x-api/getting-started/pricing',
      'https://docs.x.com/x-api/posts/search-recent-posts',
    ],
  },
  TUMBLR: {
    providerKey: 'TUMBLR',
    platform: 'TUMBLR',
    accountTypes: ['BLOG'],
    label: 'Tumblr',
    verification: 'official_docs',
    verifiedAt: '2026-12-22',
    capabilities: {
      accountLevel: ['user/info returns blogs[] including followers count per blog', 'blog/{id}/followers returns total_users (OAuth)'],
      postLevel: ['blog/{id}/posts returns posts including note_count (combined notes); blog/{id}/notes can return total_notes, total_likes, total_reblogs with extra calls'],
      audience: ['No verified demographics; follower count only'],
      historical: 'Posts endpoint supports pagination (limit 1–20, offset/before/after); note_count is current lifetime value, not a time series. Followers are current snapshot; no historical follower series.',
    },
    requiredScopes: [],
    existingAppScopes: [],
    missingScopes: [],
    authNotes: 'Existing Postify Tumblr integration uses OAuth 1.0a consumer key/secret + access token/secret (encrypted at rest). No granular scopes; analytics uses same credentials.',
    additionalApproval: 'None beyond existing Tumblr app credentials.',
    rateLimits: '1,000 API calls/hour and 5,000/day per consumer key; per-IP limits 300/min, 18,000/hour, 432,000/day; global posting limits (250 posts/day etc.) apply to writes, not reads.',
    costs: 'Free.',
    retention: 'No historical analytics API; current counts only, own snapshots.',
    publishingCompatibility: 'Existing OAuth1 Tumblr publishing unchanged; analytics uses read-only endpoints via existing client.',
    blockers: [],
    verifiedCapabilities: [
      'Tumblr API v2 user/info blogs.followers, blog posts note_count, pagination limits',
      'Blog followers total_users endpoint (OAuth)',
      'Tumblr API v2 rate limits and 429 behavior',
    ],
    unverifiedAssumptions: ['Whether all blog types expose note_count identically', 'Exact behavior of notes breakdown availability on all blog types'],
    collector: {
      status: 'implemented',
      id: 'tumblr',
      note: 'Collects follower snapshot and recent public post note_count as provider-defined engagement; no impressions/reach fabricated.',
    },
    maxBackfillDays: null,
    docs: [
      'https://tumblr.com/docs/en/api/v2',
      'https://raw.githubusercontent.com/tumblr/docs/master/api.md',
    ],
  },
}

export const ALL_PROVIDER_KEYS = Object.keys(PROVIDER_CAPABILITIES) as ProviderAnalyticsKey[]

export function providerKeyForAccount(account: Pick<AnalyticsAccountLike, 'platform' | 'accountType'>): ProviderAnalyticsKey | null {
  const platform = String(account.platform).toUpperCase()
  switch (platform) {
    case 'LINKEDIN': return account.accountType === 'PAGE' ? 'LINKEDIN_PAGE' : 'LINKEDIN_PERSONAL'
    case 'FACEBOOK': return 'FACEBOOK_PAGE'
    case 'INSTAGRAM': return 'INSTAGRAM'
    case 'THREADS': return 'THREADS'
    case 'PINTEREST': return 'PINTEREST'
    case 'YOUTUBE': return 'YOUTUBE'
    case 'TIKTOK': return 'TIKTOK'
    case 'BLUESKY': return 'BLUESKY'
    case 'TELEGRAM': return 'TELEGRAM'
    case 'TWITTER': return 'TWITTER'
    case 'TUMBLR': return 'TUMBLR'
    default: return null
  }
}

export function normalizeScopes(scopes: unknown): string[] {
  if (Array.isArray(scopes)) return scopes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim())
  if (typeof scopes === 'string') return scopes.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
  return []
}

export function effectiveScopesForAccount(providerKey: ProviderAnalyticsKey, account: Pick<AnalyticsAccountLike, 'scopes'>): string[] {
  const own = normalizeScopes(account.scopes)
  if (own.length > 0) return own
  // Older OAuth save routes did not persist granted scopes. The current OAuth
  // request lists are the best available signal for those accounts; this is
  // documented as inferred rather than provider-confirmed.
  return [...PROVIDER_CAPABILITIES[providerKey].existingAppScopes]
}

export interface AccountCapabilityEvaluation {
  providerKey: ProviderAnalyticsKey | null
  supported: boolean
  available: boolean
  capability: ProviderCapability | null
  status: ProviderCapabilityStatus
  code: string
  reason: string
  missingScopes: string[]
  collectorId: string | null
  scopeSource: 'account' | 'inferred_app_scope' | 'none'
}

function isExpired(account: Pick<AnalyticsAccountLike, 'tokenExpiry'>): boolean {
  if (!account.tokenExpiry) return false
  const expiry = typeof account.tokenExpiry === 'string' ? new Date(account.tokenExpiry) : account.tokenExpiry
  return Number.isFinite(expiry.getTime()) && expiry.getTime() <= Date.now()
}

function blocked(
  providerKey: ProviderAnalyticsKey | null,
  capability: ProviderCapability | null,
  status: ProviderCapabilityStatus,
  code: string,
  reason: string,
  missingScopes: string[] = [],
  scopeSource: AccountCapabilityEvaluation['scopeSource'] = 'none',
): AccountCapabilityEvaluation {
  return {
    providerKey,
    supported: providerKey !== null,
    available: false,
    capability,
    status,
    code,
    reason,
    missingScopes,
    collectorId: capability?.collector.status === 'implemented' ? capability.collector.id : null,
    scopeSource,
  }
}

/**
 * Evaluates whether an account can be synced right now, combining OAuth scope
 * checks, provider policy, approval/cost gates and credential presence. This
 * function never performs network calls.
 */
export function evaluateAccountCapability(
  account: AnalyticsAccountLike,
  env: Record<string, string | undefined> = process.env,
): AccountCapabilityEvaluation {
  const providerKey = providerKeyForAccount(account)
  if (!providerKey) {
    return blocked(null, null, 'not_supported', 'provider_not_supported', `No analytics provider definition for platform ${account.platform}.`)
  }
  const capability = PROVIDER_CAPABILITIES[providerKey]
  if (!account.isActive) {
    return blocked(providerKey, capability, 'account_inactive', 'account_inactive', 'Account is inactive or disconnected.')
  }

  const ownScopes = normalizeScopes(account.scopes)
  const effectiveScopes = effectiveScopesForAccount(providerKey, account)
  const scopeSource = ownScopes.length > 0 ? 'account' : (effectiveScopes.length > 0 ? 'inferred_app_scope' : 'none')
  const scopeSets = capability.requiredScopeSets?.length ? capability.requiredScopeSets : [capability.requiredScopes]
  const evaluatedScopeSets = scopeSets
    .map(set => ({ set, missing: set.filter(scope => !effectiveScopes.includes(scope)) }))
    .sort((a, b) => a.missing.length - b.missing.length)
  const missingScopes = evaluatedScopeSets[0]?.missing ?? capability.requiredScopes.filter(scope => !effectiveScopes.includes(scope))

  if (providerKey !== 'BLUESKY' && !account.accessToken?.trim()) {
    return blocked(providerKey, capability, 'missing_credentials', 'missing_credentials', 'Account has no stored credential/token.', missingScopes, scopeSource)
  }
  if (providerKey === 'TUMBLR') {
    if (!account.refreshToken?.trim()) {
      return blocked(providerKey, capability, 'missing_credentials', 'missing_tumblr_token_secret', 'Tumblr OAuth token secret is missing.', missingScopes, scopeSource)
    }
    if (!env.TUMBLR_CONSUMER_KEY?.trim() || !env.TUMBLR_CONSUMER_SECRET?.trim()) {
      return blocked(providerKey, capability, 'missing_configuration', 'missing_tumblr_consumer_credentials', 'Tumblr consumer key/secret are not configured on this server.', missingScopes, scopeSource)
    }
  }
  if (providerKey === 'BLUESKY' && !account.externalId?.trim()) {
    return blocked(providerKey, capability, 'missing_identifier', 'missing_bluesky_did', 'Bluesky account has no DID/handle identifier.', missingScopes, scopeSource)
  }
  if (providerKey === 'TELEGRAM' && !(account.externalId || account.pageId)) {
    return blocked(providerKey, capability, 'missing_identifier', 'missing_telegram_chat_id', 'Telegram account has no channel id.', missingScopes, scopeSource)
  }
  if (providerKey === 'LINKEDIN_PAGE' && !account.pageId && !/^urn:li:organization:/.test(account.externalId || '')) {
    return blocked(providerKey, capability, 'missing_identifier', 'missing_linkedin_organization_urn', 'LinkedIn Page account has no organization URN.', missingScopes, scopeSource)
  }

  if (providerKey === 'FACEBOOK_PAGE') {
    return blocked(providerKey, capability, 'paused', 'facebook_integration_paused', 'Facebook integration is paused by project policy; analytics collector is disabled.', missingScopes, scopeSource)
  }
  if (providerKey === 'TWITTER') {
    return blocked(providerKey, capability, 'paid_not_approved', 'x_paid_api_not_approved', 'X API read access is paid; no owner approval/credits are configured, so no calls are made.', missingScopes, scopeSource)
  }
  if (missingScopes.length > 0) {
    return blocked(providerKey, capability, 'missing_scope', `missing_scope:${missingScopes.join(',')}`, `Missing required analytics scope(s): ${missingScopes.join(', ')}. Reconnect/approval required.`, missingScopes, scopeSource)
  }

  if (isExpired(account) && providerKey !== 'BLUESKY' && providerKey !== 'TELEGRAM' && providerKey !== 'TUMBLR') {
    return blocked(providerKey, capability, 'token_expired', 'token_expired', 'Stored token is expired; reconnect or wait for token refresh before syncing.', missingScopes, scopeSource)
  }

  if (capability.collector.status !== 'implemented' || !capability.collector.id) {
    if (capability.collector.status === 'paused') {
      return blocked(providerKey, capability, 'paused', 'collector_paused', capability.collector.note, missingScopes, scopeSource)
    }
    if (capability.collector.status === 'paid_not_approved') {
      return blocked(providerKey, capability, 'paid_not_approved', 'paid_api_not_approved', capability.collector.note, missingScopes, scopeSource)
    }
    if (capability.collector.status === 'planned') {
      return blocked(providerKey, capability, 'collector_planned', 'collector_planned', capability.collector.note, missingScopes, scopeSource)
    }
    return blocked(providerKey, capability, 'approval_required', 'collector_blocked', capability.collector.note, missingScopes, scopeSource)
  }

  return {
    providerKey,
    supported: true,
    available: true,
    capability,
    status: 'available',
    code: 'available',
    reason: 'Collector available with current scopes and credentials.',
    missingScopes: [],
    collectorId: capability.collector.id,
    scopeSource,
  }
}

export interface ProviderSummary {
  providerKey: ProviderAnalyticsKey
  platform: string
  label: string
  verification: ProviderCapability['verification']
  verifiedAt: string
  collectorStatus: ProviderCapability['collector']['status']
  missingScopes: string[]
  requiredScopes: string[]
  requiredScopeSets?: string[][]
  blockers: string[]
  costs: string
  retention: string
  docs: string[]
}

export function providerSummaryMatrix(): ProviderSummary[] {
  return ALL_PROVIDER_KEYS.map(key => {
    const cap = PROVIDER_CAPABILITIES[key]
    return {
      providerKey: key,
      platform: cap.platform,
      label: cap.label,
      verification: cap.verification,
      verifiedAt: cap.verifiedAt,
      collectorStatus: cap.collector.status,
      missingScopes: cap.missingScopes,
      requiredScopes: cap.requiredScopes,
      ...(cap.requiredScopeSets ? { requiredScopeSets: cap.requiredScopeSets } : {}),
      blockers: cap.blockers,
      costs: cap.costs,
      retention: cap.retention,
      docs: cap.docs,
    }
  })
}
