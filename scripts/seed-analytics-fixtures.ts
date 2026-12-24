/**
 * Seeds an isolated development fixture set for the analytics dashboard.
 * Refuses to run in production or against non-local databases. Fixture brands
 * use keys starting with "fixture" so the dashboard labels them clearly.
 */
import { PrismaClient, type Platform, type AccountType } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { addDaysIso, dateAtUtcMidnight, isoDate, todayUtc } from '../lib/analytics/dates'
import { METRIC_DEFINITIONS, type CanonicalMetricKey } from '../lib/analytics/metrics'
import { dimensionKeyFor } from '../lib/analytics/ga4/schema'
import { previewUtm } from '../lib/analytics/utm'

const prisma = new PrismaClient()
const FIXTURE_EMAIL = 'analytics-fixture@local.invalid'
// Local-only fixture credential; this script refuses production/remote DBs.
const FIXTURE_PASSWORD = 'analytics-fixture-dev-only'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function assertLocal() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed analytics fixtures in production.')
  }
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required (isolated local database).')
  const host = new URL(url).hostname
  if (!LOCAL_HOSTS.has(host)) throw new Error(`Refusing non-local database host: ${host}`)
}

function metricBase(metricKey: CanonicalMetricKey, value: number, providerMetric: string, date: string) {
  const def = METRIC_DEFINITIONS[metricKey]
  return {
    metricKey,
    providerMetric,
    value,
    unit: def.unit,
    capturedAt: dateAtUtcMidnight(date),
    source: 'PROVIDER',
    isEstimated: metricKey === 'REACH',
    metadata: { fixture: true },
  }
}

function snapshotMetric(metricKey: CanonicalMetricKey, value: number, providerMetric: string, date: string) {
  return { ...metricBase(metricKey, value, providerMetric, date), snapshotDate: dateAtUtcMidnight(date) }
}

function dailyMetric(metricKey: CanonicalMetricKey, value: number, providerMetric: string, date: string) {
  return { ...metricBase(metricKey, value, providerMetric, date), metricDate: dateAtUtcMidnight(date) }
}

async function main() {
  assertLocal()
  const existing = await prisma.user.findUnique({ where: { email: FIXTURE_EMAIL } })
  if (existing) {
    await prisma.internalPublishExecution.deleteMany({ where: { ownerId: existing.id } })
    await prisma.post.deleteMany({ where: { userId: existing.id } })
    await prisma.socialAccount.deleteMany({ where: { userId: existing.id } })
    await prisma.brand.deleteMany({ where: { ownerId: existing.id } })
    await prisma.user.delete({ where: { id: existing.id } })
  }

  const user = await prisma.user.create({
    data: {
      email: FIXTURE_EMAIL,
      name: 'Analytics Fixture Owner',
      emailVerified: new Date(),
      passwordHash: await bcrypt.hash(FIXTURE_PASSWORD, 10),
    },
  })
  const brandAlpha = await prisma.brand.create({
    data: { key: 'fixture-brand-alpha', name: 'Fixture Brand Alpha', ownerId: user.id },
  })
  const brandBeta = await prisma.brand.create({
    data: { key: 'fixture-brand-beta', name: 'Fixture Brand Beta', ownerId: user.id },
  })

  const makeAccount = async (data: {
    brandId: string
    platform: Platform
    accountType: AccountType
    externalId: string
    name: string
    handle?: string
    pageId?: string
    scopes?: string[]
  }) => prisma.socialAccount.create({
    data: {
      userId: user.id,
      brandId: data.brandId,
      platform: data.platform,
      accountType: data.accountType,
      externalId: data.externalId,
      name: data.name,
      handle: data.handle ?? null,
      pageId: data.pageId ?? null,
      accessToken: 'fixture-token-not-a-real-credential',
      refreshToken: data.platform === 'TUMBLR' ? 'fixture-token-secret-not-real' : null,
      tokenExpiry: new Date(Date.now() + 30 * 86_400_000),
      scopes: data.scopes ?? [],
      isActive: true,
    },
  })

  const alphaLinkedIn = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    externalId: 'fixture-li-1001',
    pageId: 'urn:li:organization:1001',
    name: '[fixture] Alpha LinkedIn Page',
    handle: 'fixture-alpha',
    scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
  })
  const alphaBluesky = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'BLUESKY',
    accountType: 'PERSONAL',
    externalId: 'did:plc:fixturealpha',
    name: '[fixture] Alpha Bluesky',
    handle: 'alpha.fixture.bsky.social',
  })
  const alphaTelegram = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'TELEGRAM',
    accountType: 'CHANNEL',
    externalId: '-1001234567890',
    name: '[fixture] Alpha Telegram Channel',
    handle: '@alpha_fixture',
  })
  const betaLinkedIn = await makeAccount({
    brandId: brandBeta.id,
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    externalId: 'fixture-li-2002',
    pageId: 'urn:li:organization:2002',
    name: '[fixture] Beta LinkedIn Page',
    handle: 'fixture-beta',
    scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
  })
  const betaBluesky = await makeAccount({
    brandId: brandBeta.id,
    platform: 'BLUESKY',
    accountType: 'PERSONAL',
    externalId: 'did:plc:fixturebeta',
    name: '[fixture] Beta Bluesky',
    handle: 'beta.fixture.bsky.social',
  })

  const today = todayUtc()
  const start = addDaysIso(today, -64)
  const accounts = [
    { id: alphaLinkedIn.id, seed: 1, hasFlows: true, followersStart: 12500 },
    { id: alphaBluesky.id, seed: 2, hasFlows: true, followersStart: 3200 },
    { id: alphaTelegram.id, seed: 3, hasFlows: false, followersStart: 1450 },
    { id: betaLinkedIn.id, seed: 4, hasFlows: true, followersStart: 8200 },
    { id: betaBluesky.id, seed: 5, hasFlows: true, followersStart: 1900 },
  ]

  let dailyCount = 0
  let snapshotCount = 0
  for (const account of accounts) {
    for (let dayIndex = 0; dayIndex <= 64; dayIndex++) {
      const date = addDaysIso(start, dayIndex)
      const followers = account.followersStart + Math.round(dayIndex * 4.5) + (dayIndex % 7) * account.seed
      await prisma.accountMetricSnapshot.upsert({
        where: {
          socialAccountId_metricKey_snapshotDate_providerMetric: {
            socialAccountId: account.id,
            metricKey: 'FOLLOWERS',
            snapshotDate: dateAtUtcMidnight(date),
            providerMetric: 'fixture:dailySnapshot',
          },
        },
        create: {
          socialAccountId: account.id,
          ...snapshotMetric('FOLLOWERS', followers, 'fixture:dailySnapshot', date),
        },
        update: { value: followers },
      })
      snapshotCount++
      if (!account.hasFlows) continue

      const wave = 1 + ((dayIndex + account.seed) % 5) * 0.08
      const baseImpressions = Math.round((300 + account.seed * 45) * wave)
      const engagements = Math.round(baseImpressions * 0.075)
      const likes = Math.round(engagements * 0.66)
      const comments = Math.round(engagements * 0.12)
      const shares = Math.round(engagements * 0.1)
      const saves = Math.round(engagements * 0.12)
      const clicks = Math.round(baseImpressions * 0.021)
      const videoViews = account.seed % 2 === 0 ? Math.round(baseImpressions * 0.4) : 0
      const reach = Math.round(baseImpressions * 0.7)
      const flows: Array<[CanonicalMetricKey, number]> = [
        ['IMPRESSIONS', baseImpressions],
        ['REACH', reach],
        ['LIKES', likes],
        ['COMMENTS', comments],
        ['SHARES', shares],
        ['SAVES', saves],
        ['ENGAGEMENTS', engagements],
        ['LINK_CLICKS', clicks],
        ['VIDEO_VIEWS', videoViews],
      ]
      for (const [metricKey, value] of flows) {
        const def = METRIC_DEFINITIONS[metricKey]
        await prisma.metricDailyAggregate.upsert({
          where: {
            socialAccountId_metricKey_metricDate_providerMetric: {
              socialAccountId: account.id,
              metricKey,
              metricDate: dateAtUtcMidnight(date),
              providerMetric: 'fixture:dailyFlow',
            },
          },
          create: {
            socialAccountId: account.id,
            ...dailyMetric(metricKey, value, 'fixture:dailyFlow', date),
            unit: def.unit,
          },
          update: { value },
        })
        dailyCount++
      }
    }
  }

  const contentRows = [
    { accountId: alphaLinkedIn.id, id: 'fixture-post-alpha-1', caption: 'Alpha launch announcement — fixture content', source: 'POSTIFY', daysAgo: 4, metrics: { ENGAGEMENTS: 412, IMPRESSIONS: 5200, LIKES: 280, COMMENTS: 34, SHARES: 58, SAVES: 40 } },
    { accountId: alphaBluesky.id, id: 'fixture-post-alpha-2', caption: 'Alpha product tips — historical fixture content', source: 'HISTORICAL', daysAgo: 12, metrics: { ENGAGEMENTS: 188, LIKES: 120, COMMENTS: 18, SHARES: 38, SAVES: 12 } },
    { accountId: betaLinkedIn.id, id: 'fixture-post-beta-1', caption: 'Beta case study — fixture content', source: 'POSTIFY', daysAgo: 7, metrics: { ENGAGEMENTS: 265, IMPRESSIONS: 3900, LIKES: 170, COMMENTS: 28, SHARES: 41, SAVES: 26 } },
    { accountId: betaBluesky.id, id: 'fixture-post-beta-2', caption: 'Beta community update — historical fixture content', source: 'HISTORICAL', daysAgo: 18, metrics: { ENGAGEMENTS: 96, LIKES: 64, COMMENTS: 9, SHARES: 17, SAVES: 6 } },
  ]
  for (const item of contentRows) {
    const publishedAt = dateAtUtcMidnight(addDaysIso(today, -item.daysAgo))
    const content = await prisma.analyticsContent.create({
      data: {
        socialAccountId: item.accountId,
        providerContentId: item.id,
        providerUrl: null,
        caption: item.caption,
        mediaType: 'text',
        publishedAt,
        source: item.source,
        firstSeenAt: new Date(),
        lastSyncedAt: new Date(),
        metadata: { fixture: true },
      },
    })
    for (const [metricKey, value] of Object.entries(item.metrics)) {
      const key = metricKey as CanonicalMetricKey
      await prisma.contentMetricSnapshot.create({
        data: {
          contentId: content.id,
          ...snapshotMetric(key, value, `fixture:content:${key}`, today),
        },
      })
    }
  }

  // A Postify PostTarget linked to one fixture content row exercises Postify origin.
  const alphaContent = await prisma.analyticsContent.findFirst({
    where: { socialAccountId: alphaLinkedIn.id, providerContentId: 'fixture-post-alpha-1' },
    select: { id: true },
  })
  const post = await prisma.post.create({
    data: {
      userId: user.id,
      text: 'Alpha launch announcement — fixture content',
      mediaUrls: [],
      mediaTypes: [],
      status: 'PUBLISHED',
      publishedAt: dateAtUtcMidnight(addDaysIso(today, -4)),
      targets: {
        create: [{
          socialAccountId: alphaLinkedIn.id,
          status: 'SUCCESS',
          externalPostId: 'fixture-post-alpha-1',
          publishedAt: dateAtUtcMidnight(addDaysIso(today, -4)),
        }],
      },
    },
    include: { targets: true },
  })
  if (alphaContent && post.targets[0]) {
    await prisma.analyticsContent.update({
      where: { id: alphaContent.id },
      data: { postTargetId: post.targets[0].id, source: 'POSTIFY' },
    })
  }

  const syncAt = new Date(Date.now() - 90 * 60_000)
  for (const account of [alphaLinkedIn, alphaBluesky, betaLinkedIn, betaBluesky]) {
    await prisma.analyticsSyncState.create({
      data: {
        socialAccountId: account.id,
        enabled: true,
        syncFrequencyMinutes: 360,
        lastAttemptAt: syncAt,
        lastSuccessAt: syncAt,
        historyStartAt: dateAtUtcMidnight(start),
      },
    })
    await prisma.analyticsSyncRun.create({
      data: {
        socialAccountId: account.id,
        kind: 'INCREMENTAL',
        status: 'SUCCESS',
        startedAt: new Date(syncAt.getTime() - 10_000),
        completedAt: syncAt,
        windowStart: dateAtUtcMidnight(addDaysIso(today, -29)),
        windowEnd: dateAtUtcMidnight(today),
        recordsFetched: 80,
        snapshotsWritten: 80,
        httpRequests: 3,
        metadata: { fixture: true },
      },
    })
  }
  // Telegram has no sync yet; its capability/account remains visible as never synced/available.

  // ---- ANALYTICS-06 fixture website, GA4 traffic rows, UTM link and suggestion evidence ----
  const website = await prisma.website.create({
    data: {
      ownerId: user.id,
      brandId: brandAlpha.id,
      brandKey: brandAlpha.key,
      name: '[fixture] Alpha Website',
      domain: 'alpha.fixture.invalid',
      canonicalHostname: 'www.alpha.fixture.invalid',
      ga4PropertyId: 'properties/100000001',
      ga4PropertyName: 'Fixture Alpha GA4 Property',
      ga4AccountName: 'Fixture Account',
      reportingTimezone: 'Asia/Ho_Chi_Minh',
      reportingCurrency: 'USD',
      connectionStatus: 'connected',
      availableConversionEvents: [
        { eventName: 'purchase', custom: false, countingMethod: 'ONCE_PER_EVENT', defaultValue: null },
        { eventName: 'signup', custom: true, countingMethod: 'ONCE_PER_SESSION', defaultValue: null },
      ],
      availableConversionEventsSyncedAt: syncAt,
      ga4Compatibility: {
        checkedAt: syncAt.toISOString(),
        reports: { date_totals: { compatible: true }, traffic_source: { compatible: true }, campaign: { compatible: true }, landing_page: { compatible: true }, content: { compatible: true }, device: { compatible: true }, country: { compatible: true }, conversion_events: { compatible: true } },
        incompatibleReports: [],
      },
      ga4CompatibilityCheckedAt: syncAt,
      propertyVerifiedAt: syncAt,
      propertyVerifiedHostnames: ['www.alpha.fixture.invalid'],
      lastAttemptAt: syncAt,
      lastSuccessfulSyncAt: syncAt,
      permissionBlockers: [],
      conversionEvents: {
        create: [
          { eventName: 'purchase', objectiveLabel: 'purchase', isEnabled: true },
          { eventName: 'signup', objectiveLabel: 'candidate_registration', isEnabled: true },
        ],
      },
    },
  })
  await prisma.ga4SyncState.create({
    data: {
      websiteId: website.id,
      enabled: true,
      syncFrequencyMinutes: 1440,
      lastAttemptAt: syncAt,
      lastSuccessAt: syncAt,
      backfillStatus: 'COMPLETED',
      backfillWindowStart: dateAtUtcMidnight(addDaysIso(today, -89)),
      backfillWindowEnd: dateAtUtcMidnight(addDaysIso(today, -1)),
      backfillStartedAt: new Date(syncAt.getTime() - 60_000),
      backfillCompletedAt: syncAt,
    },
  })
  await prisma.ga4SyncRun.create({
    data: {
      websiteId: website.id,
      kind: 'BACKFILL',
      status: 'SUCCESS',
      startedAt: new Date(syncAt.getTime() - 30_000),
      completedAt: syncAt,
      windowStart: dateAtUtcMidnight(addDaysIso(today, -29)),
      windowEnd: dateAtUtcMidnight(addDaysIso(today, -1)),
      recordsFetched: 420,
      rowsWritten: 420,
      httpRequests: 16,
      metadata: { fixture: true, warnings: [], reportsRun: ['date_totals', 'traffic_source', 'campaign', 'landing_page', 'content', 'device', 'country', 'conversion_events'] },
    },
  })
  const utmPreview = previewUtm({
    url: 'https://alpha.fixture.invalid/fixture-post-alpha-1',
    brandKey: brandAlpha.key,
    platform: 'LINKEDIN',
    accountId: alphaLinkedIn.id,
    contentRef: 'fixture-post-alpha-1',
    campaign: 'fixture-launch',
    config: { enabled: true, campaignDefault: 'fixture-launch' },
  })
  const fixtureTrackedToken = utmPreview.params.content as string
  await prisma.utmLink.create({
    data: {
      ownerId: user.id,
      brandKey: brandAlpha.key,
      platform: 'LINKEDIN',
      socialAccountId: alphaLinkedIn.id,
      postId: 'fixture-post-alpha-1',
      contentRef: 'fixture-post-alpha-1',
      campaign: 'fixture-launch',
      utmSource: utmPreview.params.source,
      utmMedium: utmPreview.params.medium,
      utmCampaign: utmPreview.params.campaign,
      utmContent: fixtureTrackedToken,
      originalUrl: utmPreview.originalUrl,
      canonicalUrl: utmPreview.canonicalUrl,
      taggedUrl: utmPreview.taggedUrl,
      canonicalKey: utmPreview.canonicalKey,
    },
  })

  const ga4MetricMeta: Record<string, { provider: string; unit: string }> = {
    SESSIONS: { provider: 'sessions', unit: 'count' },
    ENGAGED_SESSIONS: { provider: 'engagedSessions', unit: 'count' },
    ACTIVE_USERS: { provider: 'activeUsers', unit: 'count' },
    NEW_USERS: { provider: 'newUsers', unit: 'count' },
    ENGAGEMENT_RATE: { provider: 'engagementRate', unit: 'ratio' },
    AVERAGE_SESSION_DURATION: { provider: 'averageSessionDuration', unit: 'seconds' },
    USER_ENGAGEMENT_DURATION: { provider: 'userEngagementDuration', unit: 'seconds' },
    PAGE_VIEWS: { provider: 'screenPageViews', unit: 'count' },
    KEY_EVENTS: { provider: 'keyEvents', unit: 'count' },
    SESSION_KEY_EVENT_RATE: { provider: 'sessionKeyEventRate', unit: 'ratio' },
    TOTAL_REVENUE: { provider: 'totalRevenue', unit: 'currency' },
  }
  const ga4Rows: Array<{
    websiteId: string; reportType: string; metricDate: Date; dimensionKey: string
    sessionSource: string; sessionMedium: string; sessionCampaign: string; sessionDefaultChannelGroup: string
    landingPage: string; deviceCategory: string; country: string; utmContent: string; eventName: string
    metricKey: string; providerMetric: string; value: number; unit: string; currency: string | null; isThresholded: boolean; metadata: object
  }> = []
  const addGa4 = (
    reportType: string,
    date: string,
    dims: Partial<{ sessionSource: string; sessionMedium: string; sessionCampaign: string; sessionDefaultChannelGroup: string; landingPage: string; deviceCategory: string; country: string; utmContent: string; eventName: string }>,
    metrics: Record<string, number>,
  ) => {
    const fullDims = {
      sessionSource: dims.sessionSource ?? '', sessionMedium: dims.sessionMedium ?? '', sessionCampaign: dims.sessionCampaign ?? '',
      sessionDefaultChannelGroup: dims.sessionDefaultChannelGroup ?? '', landingPage: dims.landingPage ?? '',
      deviceCategory: dims.deviceCategory ?? '', country: dims.country ?? '', utmContent: dims.utmContent ?? '', eventName: dims.eventName ?? '',
    }
    const dimensionKey = dimensionKeyFor(reportType, fullDims)
    for (const [metricKey, value] of Object.entries(metrics)) {
      const meta = ga4MetricMeta[metricKey]
      if (!meta) continue
      ga4Rows.push({
        websiteId: website.id, reportType, metricDate: dateAtUtcMidnight(date), dimensionKey,
        ...fullDims, metricKey, providerMetric: meta.provider, value, unit: meta.unit,
        currency: metricKey === 'TOTAL_REVENUE' ? 'USD' : null,
        isThresholded: false, metadata: { fixture: true },
      })
    }
  }
  for (let offset = 59; offset >= 0; offset--) {
    const date = addDaysIso(today, -offset)
    const sessions = 120 + (offset % 7) * 5
    const engaged = Math.round(sessions * 0.5)
    const googleSessions = sessions - 60
    const googleEngaged = Math.round(googleSessions * 0.5)
    addGa4('date_totals', date, {}, {
      SESSIONS: sessions, ENGAGED_SESSIONS: engaged, ACTIVE_USERS: 80, NEW_USERS: 20,
      ENGAGEMENT_RATE: 0.5, AVERAGE_SESSION_DURATION: 60, USER_ENGAGEMENT_DURATION: 3600,
      PAGE_VIEWS: sessions * 2, KEY_EVENTS: 6, SESSION_KEY_EVENT_RATE: 0.05, TOTAL_REVENUE: 50,
    })
    addGa4('traffic_source', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social' }, {
      SESSIONS: 40, ENGAGED_SESSIONS: 20, PAGE_VIEWS: 80, KEY_EVENTS: 2, TOTAL_REVENUE: 20,
    })
    addGa4('traffic_source', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral' }, {
      SESSIONS: 20, ENGAGED_SESSIONS: 10, PAGE_VIEWS: 40, KEY_EVENTS: 1, TOTAL_REVENUE: 10,
    })
    addGa4('traffic_source', date, { sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic' }, {
      SESSIONS: googleSessions, ENGAGED_SESSIONS: googleEngaged, PAGE_VIEWS: googleSessions * 2, KEY_EVENTS: 3, TOTAL_REVENUE: 20,
    })
    addGa4('campaign', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaign: 'fixture-launch' }, {
      SESSIONS: 40, ENGAGED_SESSIONS: 20, KEY_EVENTS: 2, TOTAL_REVENUE: 20,
    })
    addGa4('campaign', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral', sessionCampaign: 'fixture-launch' }, {
      SESSIONS: 20, ENGAGED_SESSIONS: 10, KEY_EVENTS: 1, TOTAL_REVENUE: 10,
    })
    addGa4('campaign', date, { sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic', sessionCampaign: '(not set)' }, {
      SESSIONS: googleSessions, ENGAGED_SESSIONS: googleEngaged, KEY_EVENTS: 3, TOTAL_REVENUE: 20,
    })
    addGa4('landing_page', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', landingPage: '/landing-a' }, {
      SESSIONS: 40, ENGAGED_SESSIONS: 20, KEY_EVENTS: 2, TOTAL_REVENUE: 20,
    })
    addGa4('landing_page', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral', landingPage: '/landing-b' }, {
      SESSIONS: 20, ENGAGED_SESSIONS: 10, KEY_EVENTS: 1, TOTAL_REVENUE: 10,
    })
    addGa4('landing_page', date, { sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic', landingPage: '/search' }, {
      SESSIONS: googleSessions, ENGAGED_SESSIONS: googleEngaged, KEY_EVENTS: 3, TOTAL_REVENUE: 20,
    })
    addGa4('content', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaign: 'fixture-launch', utmContent: fixtureTrackedToken }, {
      SESSIONS: 40, ENGAGED_SESSIONS: 20, KEY_EVENTS: 2,
    })
    addGa4('content', date, { sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaign: 'fixture-launch', utmContent: 'untracked-fixture-content' }, {
      SESSIONS: 5, ENGAGED_SESSIONS: 2, KEY_EVENTS: 0,
    })
    const desktopSessions = Math.round(sessions * 0.66)
    addGa4('device', date, { deviceCategory: 'desktop' }, { SESSIONS: desktopSessions, ENGAGED_SESSIONS: Math.round(desktopSessions * 0.5), KEY_EVENTS: 4 })
    addGa4('device', date, { deviceCategory: 'mobile' }, { SESSIONS: sessions - desktopSessions, ENGAGED_SESSIONS: Math.round((sessions - desktopSessions) * 0.5), KEY_EVENTS: 2 })
    addGa4('country', date, { country: 'Vietnam' }, { SESSIONS: 70, ENGAGED_SESSIONS: 35, KEY_EVENTS: 4 })
    addGa4('country', date, { country: 'Singapore' }, { SESSIONS: sessions - 70, ENGAGED_SESSIONS: Math.round((sessions - 70) * 0.5), KEY_EVENTS: 2 })
    addGa4('conversion_events', date, { eventName: 'purchase' }, { KEY_EVENTS: 2 })
    addGa4('conversion_events', date, { eventName: 'signup' }, { KEY_EVENTS: 4 })
  }
  for (let offset = 0; offset < ga4Rows.length; offset += 1000) {
    await prisma.ga4DailyMetric.createMany({ data: ga4Rows.slice(offset, offset + 1000), skipDuplicates: true })
  }

  // One unclassified fixture account with authoritative internal-publish ledger evidence
  // exercises the consolidated brand suggestion review UI without auto-assignment.
  const unclassifiedFixture = await prisma.socialAccount.create({
    data: {
      userId: user.id,
      platform: 'LINKEDIN',
      accountType: 'PAGE',
      externalId: 'fixture-unclassified-1',
      name: '[fixture] Unclassified Page',
      handle: 'fixture-unclassified',
      accessToken: 'fixture-token-not-a-real-credential',
      isActive: true,
    },
  })
  await prisma.internalPublishExecution.create({
    data: {
      executionId: 'exec_fixture_unclassified_1',
      approvalId: 'ap_fixture_unclassified_1',
      brandId: brandAlpha.key,
      articleId: 'fixture-article-1',
      articleUrl: 'https://alpha.fixture.invalid/fixture-post-alpha-1',
      platform: 'LINKEDIN',
      destinationAccountId: unclassifiedFixture.id,
      providerAccountId: unclassifiedFixture.externalId,
      ownerId: user.id,
      captionRevision: 1,
      captionHash: '1'.repeat(64),
      requestHash: '2'.repeat(64),
      status: 'PUBLISHED',
    },
  })

  console.log(JSON.stringify({
    fixtureUser: user.email,
    brands: [brandAlpha.key, brandBeta.key],
    accounts: accounts.length,
    dailyMetrics: dailyCount,
    snapshots: snapshotCount,
    content: contentRows.length,
    website: website.name,
    ga4Rows: ga4Rows.length,
    today: isoDate(new Date()),
  }, null, 2))
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
