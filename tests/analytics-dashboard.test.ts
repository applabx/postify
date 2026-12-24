import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-dashboard-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false
const NOW = new Date('2026-12-22T12:00:00.000Z')

function day(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

type Fixture = Awaited<ReturnType<typeof createFixture>>

async function createFixture() {
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `analytics-dashboard-${suffix}@test.invalid`, name: 'Dashboard Owner', emailVerified: new Date() },
  })
  const brandAlpha = await prisma.brand.create({
    data: { key: `brand-alpha-${suffix}`, name: 'Alpha Brand', ownerId: owner.id },
  })
  const brandBeta = await prisma.brand.create({
    data: { key: `brand-beta-${suffix}`, name: 'Beta Brand', ownerId: owner.id },
  })
  const makeAccount = (data: {
    brandId: string | null
    platform: 'LINKEDIN' | 'BLUESKY' | 'FACEBOOK'
    accountType: 'PAGE' | 'PERSONAL'
    externalId: string
    name: string
    pageId?: string | null
    scopes?: string[]
  }) => prisma.socialAccount.create({
    data: {
      userId: owner.id,
      brandId: data.brandId,
      platform: data.platform,
      accountType: data.accountType,
      externalId: data.externalId,
      name: data.name,
      pageId: data.pageId ?? null,
      accessToken: data.platform === 'BLUESKY' ? '' : 'test-token',
      refreshToken: null,
      tokenExpiry: new Date('2099-01-01T00:00:00.000Z'),
      scopes: data.scopes ?? [],
      isActive: true,
    },
  })
  const alphaLinkedIn = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'LINKEDIN', accountType: 'PAGE', externalId: '1001', pageId: 'urn:li:organization:1001',
    name: 'Alpha LinkedIn', scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
  })
  const alphaBluesky = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'BLUESKY', accountType: 'PERSONAL', externalId: 'did:plc:alpha', name: 'Alpha Bluesky',
  })
  const alphaBlockedFacebook = await makeAccount({
    brandId: brandAlpha.id,
    platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'fb-1001',
    name: 'Alpha Facebook (paused)', scopes: ['pages_read_engagement', 'read_insights'],
  })
  const betaLinkedIn = await makeAccount({
    brandId: brandBeta.id,
    platform: 'LINKEDIN', accountType: 'PAGE', externalId: '2002', pageId: 'urn:li:organization:2002',
    name: 'Beta LinkedIn', scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
  })

  const addFlow = (socialAccountId: string, metricKey: string, metricDate: string, value: number, unit = 'count') =>
    prisma.metricDailyAggregate.create({
      data: {
        socialAccountId,
        metricKey,
        providerMetric: 'fixture:daily',
        value,
        unit,
        metricDate: day(metricDate),
        capturedAt: day(metricDate),
        source: 'PROVIDER',
        metadata: { fixture: true },
      },
    })
  const addSnapshot = (socialAccountId: string, metricKey: string, snapshotDate: string, value: number) =>
    prisma.accountMetricSnapshot.create({
      data: {
        socialAccountId,
        metricKey,
        providerMetric: 'fixture:snapshot',
        value,
        unit: 'count',
        snapshotDate: day(snapshotDate),
        capturedAt: day(snapshotDate),
        source: 'PROVIDER',
        metadata: { fixture: true },
      },
    })

  // Current + previous flows for Alpha LinkedIn and Beta LinkedIn.
  for (const [accountId, current, previous] of [
    [alphaLinkedIn.id, { IMPRESSIONS: 1000, ENGAGEMENTS: 80, LIKES: 50, COMMENTS: 10, SHARES: 20, SAVES: 5, REACH: 700, VIDEO_VIEWS: 300, LINK_CLICKS: 12 }, { IMPRESSIONS: 800, ENGAGEMENTS: 40, LIKES: 25, COMMENTS: 5, SHARES: 10, REACH: 600, LINK_CLICKS: 6 }],
    [betaLinkedIn.id, { IMPRESSIONS: 2000, ENGAGEMENTS: 100, LIKES: 60, COMMENTS: 15, SHARES: 20, SAVES: 7, REACH: 1400, VIDEO_VIEWS: 600 }, { IMPRESSIONS: 1500, ENGAGEMENTS: 60, LIKES: 30, COMMENTS: 10, SHARES: 15, SAVES: 4, REACH: 1100 }],
  ] as Array<[string, Record<string, number>, Record<string, number>]>) {
    for (const [key, value] of Object.entries(current)) await addFlow(accountId, key, '2026-12-10', value)
    for (const [key, value] of Object.entries(previous)) await addFlow(accountId, key, '2026-11-10', value)
  }
  // Alpha Bluesky has current data only (no previous period) => coverage mismatch if compared.
  for (const [key, value] of Object.entries({ IMPRESSIONS: 500, ENGAGEMENTS: 20, LIKES: 10, COMMENTS: 2, SHARES: 8, REACH: 400 })) {
    await addFlow(alphaBluesky.id, key, '2026-12-12', value)
  }

  // Follower snapshots: current, previous period end (baseline for current), previous period start baseline.
  await addSnapshot(alphaLinkedIn.id, 'FOLLOWERS', '2026-12-21', 1200)
  await addSnapshot(alphaLinkedIn.id, 'FOLLOWERS', '2026-11-20', 1150)
  await addSnapshot(alphaLinkedIn.id, 'FOLLOWERS', '2026-10-20', 1100)
  await addSnapshot(alphaBluesky.id, 'FOLLOWERS', '2026-12-21', 300)
  await addSnapshot(betaLinkedIn.id, 'FOLLOWERS', '2026-12-21', 500)
  await addSnapshot(betaLinkedIn.id, 'FOLLOWERS', '2026-11-20', 470)
  await addSnapshot(betaLinkedIn.id, 'FOLLOWERS', '2026-10-20', 450)

  // Postify publish history + linked content for Alpha LinkedIn.
  const alphaPost = await prisma.post.create({
    data: {
      userId: owner.id,
      text: 'Alpha launch post via Postify',
      mediaUrls: [],
      mediaTypes: [],
      status: 'PUBLISHED',
      publishedAt: day('2026-12-01'),
      targets: {
        create: [{
          socialAccountId: alphaLinkedIn.id,
          status: 'SUCCESS',
          externalPostId: 'li-post-1',
          publishedAt: day('2026-12-01'),
        }],
      },
    },
    include: { targets: true },
  })
  const alphaContent = await prisma.analyticsContent.create({
    data: {
      socialAccountId: alphaLinkedIn.id,
      postTargetId: alphaPost.targets[0].id,
      providerContentId: 'li-post-1',
      providerUrl: 'https://www.linkedin.com/feed/update/urn:li:share:1',
      caption: 'Alpha launch post via Postify',
      mediaType: 'text',
      publishedAt: day('2026-12-01'),
      source: 'POSTIFY',
    },
  })
  for (const [metricKey, value] of Object.entries({ ENGAGEMENTS: 90, IMPRESSIONS: 900, LIKES: 70, COMMENTS: 10, SHARES: 10 })) {
    await prisma.contentMetricSnapshot.create({
      data: {
        contentId: alphaContent.id,
        metricKey,
        providerMetric: `fixture:content:${metricKey}`,
        value,
        unit: 'count',
        snapshotDate: day('2026-12-20'),
        capturedAt: day('2026-12-20'),
        source: 'PROVIDER',
      },
    })
  }
  const historical = await prisma.analyticsContent.create({
    data: {
      socialAccountId: alphaBluesky.id,
      providerContentId: 'at://did:plc:alpha/app.bsky.feed.post/hist-1',
      providerUrl: 'https://bsky.app/profile/alpha/post/hist-1',
      caption: 'Historical Bluesky post',
      mediaType: 'text',
      publishedAt: day('2026-12-05'),
      source: 'HISTORICAL',
    },
  })
  for (const [metricKey, value] of Object.entries({ ENGAGEMENTS: 50, LIKES: 30, COMMENTS: 5 })) {
    await prisma.contentMetricSnapshot.create({
      data: {
        contentId: historical.id,
        metricKey,
        providerMetric: `fixture:content:${metricKey}`,
        value,
        unit: 'count',
        snapshotDate: day('2026-12-21'),
        capturedAt: day('2026-12-21'),
        source: 'PROVIDER',
      },
    })
  }
  // Two provider metrics map to canonical SHARES (e.g. reposts + quotes); both
  // must be aggregated rather than DISTINCT ON dropping one of them.
  for (const [providerMetric, value] of [['fixture:content:repost', 11], ['fixture:content:quote', 4]] as const) {
    await prisma.contentMetricSnapshot.create({
      data: {
        contentId: historical.id,
        metricKey: 'SHARES',
        providerMetric,
        value,
        unit: 'count',
        snapshotDate: day('2026-12-21'),
        capturedAt: day('2026-12-21'),
        source: 'PROVIDER',
      },
    })
  }

  // Sync states/runs: Alpha LinkedIn fresh, Alpha Bluesky never synced, Beta stale.
  await prisma.analyticsSyncState.create({
    data: {
      socialAccountId: alphaLinkedIn.id,
      lastAttemptAt: new Date('2026-12-22T10:00:00.000Z'),
      lastSuccessAt: new Date('2026-12-22T10:00:00.000Z'),
      historyStartAt: day('2026-10-24'),
    },
  })
  await prisma.analyticsSyncRun.create({
    data: {
      socialAccountId: alphaLinkedIn.id,
      kind: 'INCREMENTAL',
      status: 'SUCCESS',
      startedAt: new Date('2026-12-22T09:59:00.000Z'),
      completedAt: new Date('2026-12-22T10:00:00.000Z'),
      windowStart: day('2026-11-22'),
      windowEnd: day('2026-12-22'),
      recordsFetched: 12,
      snapshotsWritten: 12,
      httpRequests: 4,
    },
  })
  await prisma.analyticsSyncState.create({
    data: {
      socialAccountId: betaLinkedIn.id,
      lastAttemptAt: new Date('2026-12-19T10:00:00.000Z'),
      lastSuccessAt: new Date('2026-12-19T10:00:00.000Z'),
    },
  })
  await prisma.analyticsSyncRun.create({
    data: {
      socialAccountId: betaLinkedIn.id,
      kind: 'INCREMENTAL',
      status: 'SUCCESS',
      startedAt: new Date('2026-12-19T09:59:00.000Z'),
      completedAt: new Date('2026-12-19T10:00:00.000Z'),
      recordsFetched: 5,
      snapshotsWritten: 5,
    },
  })
  return { prisma, owner, brandAlpha, brandBeta, alphaLinkedIn, alphaBluesky, alphaBlockedFacebook, betaLinkedIn, alphaPost }
}

async function cleanup(fixture: Fixture) {
  const { prisma, owner } = fixture
  await prisma.post.deleteMany({ where: { userId: owner.id } })
  await prisma.socialAccount.deleteMany({ where: { userId: owner.id } })
  await prisma.brand.deleteMany({ where: { ownerId: owner.id } })
  await prisma.user.delete({ where: { id: owner.id } })
}

test('dashboard overview aggregates normalized metrics without fabricating zeros or summing reach', { skip }, async () => {
  const { buildDashboardData } = await import('../lib/analytics/dashboard')
  const fixture = await createFixture()
  try {
    const data = await buildDashboardData({
      owner: { id: fixture.owner.id, email: fixture.owner.email, name: fixture.owner.name },
      now: NOW,
      filters: {},
    })
    assert.equal(data.dataOrigin, 'production')
    assert.equal(data.period.from, '2026-11-23')
    assert.equal(data.period.to, '2026-12-22')
    assert.equal(data.period.previous.from, '2026-10-24')
    assert.equal(data.period.previous.to, '2026-11-22')
    assert.equal(data.scope.accountCount, 4)
    const byKey = Object.fromEntries(data.kpis.map(metric => [metric.metricKey, metric]))

    // Followers are a sum of account snapshots, with explicit caveat and partial coverage.
    assert.equal(byKey.FOLLOWERS.value, 2000)
    assert.equal(byKey.FOLLOWERS.coverage.accountsWithData, 3)
    assert.equal(byKey.FOLLOWERS.coverage.accountsTotal, 4)
    assert.match(byKey.FOLLOWERS.caveat, /not deduplicated/i)
    assert.equal(byKey.FOLLOWERS.comparable, false, 'Alpha Bluesky has no previous snapshot, so period coverage differs')
    assert.equal(byKey.FOLLOWERS.comparisonReason, 'coverage_mismatch')
    assert.equal(byKey.FOLLOWERS.delta, null)
    assert.equal(byKey.FOLLOWERS.previous, 1620)

    // Net growth only from accounts with both period snapshot and baseline.
    assert.equal(byKey.NET_FOLLOWER_GROWTH.value, 80)
    assert.equal(byKey.NET_FOLLOWER_GROWTH.coverage.accountsWithData, 2)
    assert.equal(byKey.NET_FOLLOWER_GROWTH.delta, 10)

    // Missing previous coverage for one account makes period comparisons unavailable.
    assert.equal(byKey.IMPRESSIONS.value, 3500)
    assert.equal(byKey.IMPRESSIONS.coverage.accountsWithData, 3)
    assert.equal(byKey.IMPRESSIONS.previous, 2300)
    assert.equal(byKey.IMPRESSIONS.comparable, false)
    assert.equal(byKey.IMPRESSIONS.comparisonReason, 'coverage_mismatch')
    assert.equal(byKey.IMPRESSIONS.delta, null)

    // Reach is never aggregated to a period total.
    assert.equal(byKey.REACH.value, null)
    assert.equal(byKey.REACH.previous, null)
    assert.equal(byKey.REACH.comparable, false)
    assert.equal(byKey.REACH.comparisonReason, 'non_additive')
    assert.equal(byKey.REACH.coverage.accountsWithData, 3)
    assert.equal(data.series.REACH.aggregation, 'daily_sum_not_unique')
    assert.equal(data.series.REACH.points.find(point => point.date === '2026-12-10')?.value, 2100)
    assert.equal(data.series.REACH.points.find(point => point.date === '2026-12-12')?.value, 400)
    assert.equal(data.series.FOLLOWERS.aggregation, 'snapshot_sum_not_deduplicated')

    // Weighted engagement rate, not average of account rates.
    assert.ok(Math.abs((byKey.ENGAGEMENT_RATE.value ?? 0) - (200 / 3500)) < 1e-12)
    assert.equal(byKey.ENGAGEMENT_RATE.comparable, false)

    // Missing data stays null; metrics present on one account are summed only over that account.
    assert.equal(byKey.SAVES.value, 12)
    assert.equal(byKey.SAVES.coverage.accountsWithData, 2)
    assert.equal(byKey.SAVES.previous, 4)
    assert.equal(byKey.SAVES.comparable, false)
    assert.equal(byKey.SAVES.delta, null)
    assert.equal(byKey.WEBSITE_SESSIONS.value, null)
    assert.equal(byKey.WEBSITE_SESSIONS.coverage.accountsWithData, 0)
    assert.equal(byKey.VIDEO_VIEWS.value, 900)

    // Postify publishing activity is complete for selected accounts (0 is real for the rest).
    assert.equal(byKey.PUBLISHING_ACTIVITY.value, 1)
    assert.equal(byKey.PUBLISHING_ACTIVITY.previous, 0)
    assert.equal(byKey.PUBLISHING_ACTIVITY.comparable, true)
    assert.equal(byKey.PUBLISHING_ACTIVITY.coverage.percent, 100)

    // Brand comparison rows.
    const alphaRow = data.brands.find(row => row.id === fixture.brandAlpha.id)
    const betaRow = data.brands.find(row => row.id === fixture.brandBeta.id)
    assert.ok(alphaRow && betaRow)
    assert.equal(alphaRow.accountCount, 3)
    assert.equal(alphaRow.metrics.FOLLOWERS.value, 1500)
    assert.equal(alphaRow.metrics.FOLLOWERS.coverage.accountsWithData, 2)
    assert.equal(alphaRow.freshness.blockedAccounts, 1)
    assert.equal(betaRow.accountCount, 1)
    assert.equal(betaRow.metrics.FOLLOWERS.value, 500)
    assert.equal(betaRow.metrics.IMPRESSIONS.value, 2000)
    assert.equal(betaRow.metrics.IMPRESSIONS.delta, 500)
    assert.equal(betaRow.metrics.ENGAGEMENT_RATE.comparable, true)
    assert.ok(Math.abs((betaRow.metrics.ENGAGEMENT_RATE.value ?? 0) - 0.05) < 1e-12)

    // Platform comparison rows.
    const linkedInRow = data.platforms.find(row => row.id === 'LINKEDIN')
    assert.ok(linkedInRow)
    assert.equal(linkedInRow.accountCount, 2)
    assert.equal(linkedInRow.metrics.FOLLOWERS.value, 1700)
    assert.equal(linkedInRow.metrics.FOLLOWERS.comparable, true)
    assert.equal(linkedInRow.metrics.ENGAGEMENT_RATE.comparable, true)
    const facebookRow = data.platforms.find(row => row.id === 'FACEBOOK')
    assert.ok(facebookRow)
    assert.equal(facebookRow.freshness.blockedAccounts, 1)

    // Top content combines Postify and historical content; missing metrics are absent keys.
    assert.equal(data.topContent.length, 2)
    assert.equal(data.topContent[0].providerContentId, 'li-post-1')
    assert.equal(data.topContent[0].source, 'POSTIFY')
    assert.equal(data.topContent[0].metrics.ENGAGEMENTS, 90)
    assert.equal(Object.prototype.hasOwnProperty.call(data.topContent[0].metrics, 'SAVES'), false)
    assert.equal(data.topContent[1].providerContentId, 'at://did:plc:alpha/app.bsky.feed.post/hist-1')
    assert.equal(data.topContent[1].source, 'HISTORICAL')
    assert.equal(data.topContent[1].metrics.SHARES, 15, 'multiple providerMetric rows mapping to SHARES are summed')
    assert.equal(data.options.accounts.length, 0, 'account filter options are loaded lazily')
    assert.deepEqual(data.pagination.topContent, { page: 1, pageSize: 10, total: null, hasMore: false })
    assert.equal(data.pagination.brands.total, 2)
    assert.equal(data.pagination.freshness.total, 4)

    // Freshness and blockers.
    assert.equal(data.freshness.summary.accountsTotal, 4)
    assert.equal(data.freshness.summary.accountsAvailable, 3)
    assert.equal(data.freshness.summary.accountsBlocked, 1)
    assert.equal(data.freshness.summary.accountsWithData, 3)
    assert.equal(data.freshness.summary.accountsNeverSynced, 1)
    assert.equal(data.freshness.summary.accountsStale, 1)
    assert.equal(data.freshness.summary.blockedReasons.find(reason => reason.code === 'facebook_integration_paused')?.count, 1)
    const states = Object.fromEntries(data.freshness.accounts.map(account => [account.accountId, account.state]))
    assert.equal(states[fixture.alphaLinkedIn.id], 'ok')
    assert.equal(states[fixture.alphaBluesky.id], 'never_synced')
    assert.equal(states[fixture.betaLinkedIn.id], 'stale')
    assert.equal(states[fixture.alphaBlockedFacebook.id], 'blocked')
    const betaFreshness = data.freshness.accounts.find(account => account.accountId === fixture.betaLinkedIn.id)
    assert.equal(betaFreshness?.staleAfterHours, 24, 'stale threshold uses LinkedIn latency/cadence, not a global constant')
    assert.equal(data.accountCoverage.brandsTotal, 2)
    assert.equal(data.accountCoverage.connectedAccountsTotal, 4)
    assert.equal(data.accountCoverage.publishingConnected, 4)
    assert.equal(data.accountCoverage.analyticsActive, 3, 'available collector accounts with data are analytics-active even before a recorded sync state')
    assert.equal(data.accountCoverage.staleAnalytics, 1)
    assert.equal(data.accountCoverage.policyPausedAccounts, 1)
    assert.equal(data.accountCoverage.connectedAccountsWithoutInventory, 4)
    assert.equal(data.accountCoverage.inventoryIncomplete, true)
    assert.ok(data.accountCoverage.notes.some(note => note.includes('not yet linked to an inventory record')))

    // Capability matrix included; publishing history reflects selected accounts.
    assert.equal(data.capabilities.length, 12)
    assert.equal(data.publishing.summary.totalPosts, 1)
    assert.equal(data.publishing.summary.publishedInPeriod, 1)
    assert.equal(data.summary.successTargets, 1)
    assert.equal(data.topContent[0].brandName, 'Alpha Brand')
  } finally {
    await cleanup(fixture)
  }
})

test('dashboard filters enforce ownership and compatible comparisons', { skip }, async () => {
  const { buildDashboardData, AnalyticsQueryError } = await import('../lib/analytics/dashboard')
  const fixture = await createFixture()
  try {
    const owner = { id: fixture.owner.id, email: fixture.owner.email, name: fixture.owner.name }

    const brandBeta = await buildDashboardData({ owner, now: NOW, filters: { brandId: fixture.brandBeta.id } })
    assert.equal(brandBeta.scope.brandId, fixture.brandBeta.id)
    assert.equal(brandBeta.scope.accountCount, 1)
    assert.equal(brandBeta.brands.length, 1)
    assert.equal(brandBeta.platforms.length, 1)
    assert.equal(brandBeta.platforms[0].id, 'LINKEDIN')
    const betaKpis = Object.fromEntries(brandBeta.kpis.map(metric => [metric.metricKey, metric]))
    assert.equal(betaKpis.IMPRESSIONS.comparable, true)
    assert.equal(betaKpis.IMPRESSIONS.delta, 500)
    assert.ok(Math.abs((betaKpis.IMPRESSIONS.deltaPct ?? 0) - 1 / 3) < 1e-12)
    assert.ok(Math.abs((betaKpis.ENGAGEMENT_RATE.value ?? 0) - 0.05) < 1e-12)
    assert.ok(Math.abs((betaKpis.ENGAGEMENT_RATE.delta ?? 0) - 0.01) < 1e-12)

    const platformLinkedIn = await buildDashboardData({ owner, now: NOW, filters: { platform: 'linkedin' } })
    assert.equal(platformLinkedIn.scope.platform, 'LINKEDIN')
    assert.equal(platformLinkedIn.scope.accountCount, 2)
    assert.deepEqual(platformLinkedIn.platforms.map(row => row.id), ['LINKEDIN'])
    assert.equal(platformLinkedIn.topContent.length, 1)
    assert.equal(platformLinkedIn.topContent[0].providerContentId, 'li-post-1')

    const accountAlphaBluesky = await buildDashboardData({ owner, now: NOW, filters: { accountId: fixture.alphaBluesky.id } })
    assert.equal(accountAlphaBluesky.scope.accountCount, 1)
    const blueskyKpis = Object.fromEntries(accountAlphaBluesky.kpis.map(metric => [metric.metricKey, metric]))
    assert.equal(blueskyKpis.FOLLOWERS.value, 300)
    assert.equal(blueskyKpis.FOLLOWERS.previous, null)
    assert.equal(blueskyKpis.FOLLOWERS.comparable, false)
    assert.equal(blueskyKpis.IMPRESSIONS.comparable, false)
    assert.equal(blueskyKpis.IMPRESSIONS.comparisonReason, 'missing_period_data')
    assert.equal(blueskyKpis.SAVES.value, null)
    assert.equal(accountAlphaBluesky.topContent[0].providerContentId, 'at://did:plc:alpha/app.bsky.feed.post/hist-1')

    const customRange = await buildDashboardData({
      owner,
      now: NOW,
      filters: { accountId: fixture.alphaLinkedIn.id, from: '2026-12-01', to: '2026-12-10' },
    })
    assert.equal(customRange.period.days, 10)
    assert.equal(customRange.period.previous.from, '2026-11-21')
    assert.equal(customRange.period.previous.to, '2026-11-30')

    await assert.rejects(
      () => buildDashboardData({ owner, now: NOW, filters: { brandId: 'missing-brand' } }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'brand_not_found' && error.status === 404,
    )
    await assert.rejects(
      () => buildDashboardData({ owner, now: NOW, filters: { from: '2026-13-01' } }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'invalid_date',
    )
    await assert.rejects(
      () => buildDashboardData({ owner, now: NOW, filters: { from: '2026-12-10', to: '2026-12-01' } }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'invalid_date_range',
    )
    await assert.rejects(
      () => buildDashboardData({ owner, now: NOW, filters: { from: '2024-01-01', to: '2026-12-22' } }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'date_range_too_large',
    )
    await assert.rejects(
      () => buildDashboardData({ owner, now: NOW, filters: { accountId: 'not-a-real-account' } }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'account_not_found' && error.status === 404,
    )
    await assert.rejects(
      () => buildDashboardData({
        owner, now: NOW,
        filters: { brandId: fixture.brandAlpha.id, accountId: fixture.betaLinkedIn.id },
      }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'account_brand_mismatch',
    )
    await assert.rejects(
      () => buildDashboardData({
        owner, now: NOW,
        filters: { accountId: fixture.betaLinkedIn.id, platform: 'BLUESKY' },
      }),
      (error: unknown) => error instanceof AnalyticsQueryError && error.code === 'account_platform_mismatch',
    )

    // A different owner cannot see this fixture's brands/accounts.
    const otherOwner = await fixture.prisma.user.create({
      data: { email: `analytics-other-${Date.now()}@test.invalid`, name: 'Other Owner', emailVerified: new Date() },
    })
    try {
      const otherData = await buildDashboardData({ owner: { id: otherOwner.id, email: otherOwner.email }, now: NOW, filters: {} })
      assert.equal(otherData.scope.accountCount, 0)
      assert.equal(otherData.options.accounts.length, 0)
      assert.equal(otherData.brands.length, 0)
      await assert.rejects(
        () => buildDashboardData({ owner: { id: otherOwner.id, email: otherOwner.email }, now: NOW, filters: { accountId: fixture.alphaLinkedIn.id } }),
        (error: unknown) => error instanceof AnalyticsQueryError && error.status === 404,
      )
      await assert.rejects(
        () => buildDashboardData({ owner: { id: otherOwner.id, email: otherOwner.email }, now: NOW, filters: { brandId: fixture.brandAlpha.id } }),
        (error: unknown) => error instanceof AnalyticsQueryError && error.status === 404,
      )
    } finally {
      await fixture.prisma.user.delete({ where: { id: otherOwner.id } })
    }
  } finally {
    await cleanup(fixture)
  }
})

test('brand resolution reuses explicit brands, OpenClaw allowlist and default brand without DB writes', async () => {
  const { parseInternalBrands, resolveBrandGroups } = await import('../lib/analytics/brands')
  const parsed = parseInternalBrands({
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': { ownerEmail: 'Owner@Example.com', accounts: [{ postifyAccountId: 'acc-2', providerAccountId: 'ext-2' }] },
      'other': { ownerEmail: 'other@example.com', accounts: [] },
      'bad key': { ownerEmail: 'x@y.z', accounts: [] },
    }),
  })
  assert.deepEqual(Object.keys(parsed), ['9cv9', 'other'])
  const groups = resolveBrandGroups({
    ownerId: 'user-1',
    ownerEmail: 'owner@example.com',
    brands: [{ id: 'brand-1', key: 'alpha', name: 'Alpha', ownerId: 'user-1', isActive: true }],
    accounts: [
      { id: 'acc-1', userId: 'user-1', platform: 'LINKEDIN', accountType: 'PAGE', name: 'A1', externalId: 'ext-1', brandId: 'brand-1' },
      { id: 'acc-2', userId: 'user-1', platform: 'BLUESKY', accountType: 'PERSONAL', name: 'A2', externalId: 'ext-2', brandId: null },
      { id: 'acc-3', userId: 'user-1', platform: 'TELEGRAM', accountType: 'CHANNEL', name: 'A3', externalId: 'ext-3', brandId: null },
      { id: 'acc-4', userId: 'user-2', platform: 'LINKEDIN', accountType: 'PAGE', name: 'Other', externalId: 'ext-4', brandId: 'brand-1' },
    ],
    internalBrands: parsed,
  })
  assert.equal(groups.length, 3)
  const explicit = groups.find(group => group.id === 'brand-1')
  assert.deepEqual(explicit?.accountIds, ['acc-1'])
  const openclaw = groups.find(group => group.source === 'openclaw')
  assert.equal(openclaw?.key, '9cv9')
  assert.deepEqual(openclaw?.accountIds, ['acc-2'])
  const fallback = groups.find(group => group.source === 'default')
  assert.deepEqual(fallback?.accountIds, ['acc-3'])
  assert.ok(groups.every(group => !group.accountIds.includes('acc-4')), 'other owners are never included')

  // OpenClaw mapping lookup matches account id or provider external id, case-insensitive owner email.
  const { openClawKeysForAccount } = await import('../lib/analytics/brands')
  assert.deepEqual(openClawKeysForAccount('OWNER@example.com', { id: 'acc-2', externalId: 'ext-2' }, parsed), ['9cv9'])
  assert.deepEqual(openClawKeysForAccount('other@example.com', { id: 'acc-2', externalId: 'ext-2' }, parsed), [])
  assert.deepEqual(openClawKeysForAccount('owner@example.com', { id: 'acc-3', externalId: 'ext-3' }, parsed), [])
})

test('dashboard labels fixture brands as development fixtures', { skip }, async () => {
  const { buildDashboardData } = await import('../lib/analytics/dashboard')
  const { prisma } = await import('../lib/prisma')
  const owner = await prisma.user.create({
    data: { email: `analytics-fixture-label-${Date.now()}@test.invalid`, name: 'Fixture Label Owner', emailVerified: new Date() },
  })
  try {
    await prisma.brand.create({ data: { key: `fixture-label-${Date.now()}`, name: 'Fixture Brand', ownerId: owner.id } })
    const data = await buildDashboardData({ owner: { id: owner.id, email: owner.email }, now: NOW, filters: {} })
    assert.equal(data.dataOrigin, 'fixture')
    assert.equal(data.kpis.find(metric => metric.metricKey === 'FOLLOWERS')?.value, null)
  } finally {
    await prisma.brand.deleteMany({ where: { ownerId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})


test('dashboard paginates brands, freshness and top content deterministically', { skip }, async () => {
  const { buildDashboardData } = await import('../lib/analytics/dashboard')
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `analytics-pagination-${suffix}@test.invalid`, name: 'Pagination Owner', emailVerified: new Date() },
  })
  try {
    const brandA = await prisma.brand.create({ data: { key: `page-a-${suffix}`, name: 'Page A', ownerId: owner.id } })
    const brandB = await prisma.brand.create({ data: { key: `page-b-${suffix}`, name: 'Page B', ownerId: owner.id } })
    const accountA = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brandA.id, platform: 'BLUESKY', accountType: 'PERSONAL',
        externalId: `did:plc:page-a-${suffix}`, name: 'Page A Bluesky', accessToken: '', isActive: true,
      },
    })
    await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brandB.id, platform: 'TELEGRAM', accountType: 'CHANNEL',
        externalId: `-100${suffix.replace(/\D/g, '').slice(-9)}`, name: 'Page B Telegram', accessToken: 'token', isActive: true,
      },
    })
    for (let i = 0; i < 3; i++) {
      const content = await prisma.analyticsContent.create({
        data: {
          socialAccountId: accountA.id,
          providerContentId: `post-${i}`,
          caption: `Post ${i}`,
          mediaType: 'text',
          publishedAt: new Date('2026-12-10T00:00:00.000Z'),
          source: 'HISTORICAL',
        },
      })
      await prisma.contentMetricSnapshot.create({
        data: {
          contentId: content.id,
          metricKey: 'ENGAGEMENTS',
          providerMetric: 'fixture:content:ENGAGEMENTS',
          value: (i + 1) * 10,
          unit: 'count',
          snapshotDate: new Date('2026-12-20T00:00:00.000Z'),
          capturedAt: new Date('2026-12-20T00:00:00.000Z'),
          source: 'PROVIDER',
        },
      })
    }
    const ownerInput = { id: owner.id, email: owner.email, name: owner.name }
    const first = await buildDashboardData({
      owner: ownerInput, now: NOW,
      filters: { brandsPageSize: '1', freshnessPageSize: '1', contentPageSize: '2', contentPage: '1' },
    })
    assert.equal(first.brands.length, 1)
    assert.deepEqual(first.pagination.brands, { page: 1, pageSize: 1, total: 2, hasMore: true })
    assert.equal(first.freshness.accounts.length, 1)
    assert.deepEqual(first.pagination.freshness, { page: 1, pageSize: 1, total: 2, hasMore: true })
    assert.equal(first.topContent.length, 2)
    assert.equal(first.topContent[0].providerContentId, 'post-2')
    assert.deepEqual(first.pagination.topContent, { page: 1, pageSize: 2, total: null, hasMore: true })
    assert.equal(first.options.accounts.length, 0)

    const second = await buildDashboardData({
      owner: ownerInput, now: NOW,
      filters: { brandsPageSize: '1', brandsPage: '2', freshnessPageSize: '1', freshnessPage: '2', contentPageSize: '2', contentPage: '2' },
    })
    assert.equal(second.brands.length, 1)
    assert.notEqual(second.brands[0].id, first.brands[0].id)
    assert.equal(second.pagination.brands.hasMore, false)
    assert.equal(second.freshness.accounts.length, 1)
    assert.notEqual(second.freshness.accounts[0].accountId, first.freshness.accounts[0].accountId)
    assert.equal(second.pagination.freshness.hasMore, false)
    assert.equal(second.topContent.length, 1)
    assert.equal(second.topContent[0].providerContentId, 'post-0')
    assert.equal(second.pagination.topContent.hasMore, false)
  } finally {
    await prisma.socialAccount.deleteMany({ where: { userId: owner.id } })
    await prisma.brand.deleteMany({ where: { ownerId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('dashboard cache returns warm hits and invalidates on version bump', { skip }, async () => {
  const { getDashboardDataCached, invalidateAnalyticsCache } = await import('../lib/analytics/cache')
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `analytics-cache-${suffix}@test.invalid`, name: 'Cache Owner', emailVerified: new Date() },
  })
  try {
    const env: Record<string, string | undefined> = { ...process.env, ANALYTICS_CACHE_TTL_SECONDS: '60' }
    delete env.ANALYTICS_CACHE_DISABLED
    const input = { owner: { id: owner.id, email: owner.email, name: owner.name }, now: NOW, env, filters: {} }
    const cold = await getDashboardDataCached(input)
    assert.equal(cold.cacheStatus, 'MISS')
    assert.equal(cold.data.scope.accountCount, 0)
    const warm = await getDashboardDataCached(input)
    assert.equal(warm.cacheStatus, 'HIT')
    assert.ok(['memory', 'redis'].includes(warm.cacheSource ?? ''))
    assert.equal(warm.data.generatedAt, cold.data.generatedAt, 'warm hit returns the cached snapshot')
    const { getSharedRedis } = await import('../lib/redis')
    const redis = await getSharedRedis()
    if (redis) {
      const keys = await redis.keys(`postify:analytics:dashboard:v3:${owner.id}:*`)
      assert.ok(keys.length >= 1, 'cold computation stores a versioned Redis cache entry')
      const raw = await redis.get(keys[0])
      const parsedEnvelope = raw ? JSON.parse(raw) : null
      assert.ok(parsedEnvelope && parsedEnvelope.data?.scope?.accountCount === 0, 'Redis entry stores the SWR envelope with data')
    }
    await invalidateAnalyticsCache(owner.id)
    const afterInvalidate = await getDashboardDataCached(input)
    assert.equal(afterInvalidate.cacheStatus, 'MISS')
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})


test('dashboard cache supports stale-while-revalidate, prewarming and freshness statistics', { skip, timeout: 30_000 }, async () => {
  const { getDashboardDataCached, invalidateAnalyticsCache, prewarmDashboardCache, getAnalyticsCacheStats } = await import('../lib/analytics/cache')
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `analytics-swr-${suffix}@test.invalid`, name: 'SWR Owner', emailVerified: new Date() },
  })
  try {
    const env: Record<string, string | undefined> = {
      ...process.env,
      ANALYTICS_CACHE_TTL_SECONDS: '1',
      ANALYTICS_SWR_SECONDS: '5',
    }
    delete env.ANALYTICS_CACHE_DISABLED
    const input = { owner: { id: owner.id, email: owner.email, name: owner.name }, now: new Date(), env, filters: {} }
    const cold = await getDashboardDataCached(input)
    assert.equal(cold.cacheStatus, 'MISS')
    assert.equal(cold.ageSeconds, 0)
    assert.ok(cold.freshUntil)
    const fresh = await getDashboardDataCached(input)
    assert.equal(fresh.cacheStatus, 'HIT')
    assert.equal(fresh.data.generatedAt, cold.data.generatedAt)
    await new Promise(resolve => setTimeout(resolve, 1150))
    const stale = await getDashboardDataCached(input)
    assert.equal(stale.cacheStatus, 'STALE')
    assert.equal(stale.refreshing, true)
    assert.equal(stale.data.generatedAt, cold.data.generatedAt, 'stale response returns cached snapshot immediately')
    assert.ok(stale.ageSeconds >= 1)
    let refreshed = stale
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150))
      refreshed = await getDashboardDataCached(input)
      if (refreshed.cacheStatus === 'HIT' && refreshed.freshUntil !== stale.freshUntil) break
    }
    assert.equal(refreshed.cacheStatus, 'HIT')
    assert.notEqual(refreshed.freshUntil, stale.freshUntil, 'background refresh extends the fresh window')

    await invalidateAnalyticsCache(owner.id)
    const afterInvalidate = await getDashboardDataCached(input)
    assert.equal(afterInvalidate.cacheStatus, 'MISS')

    const prewarmed = await prewarmDashboardCache({ ...input, env: { ...env, ANALYTICS_CACHE_TTL_SECONDS: '60' } })
    assert.equal(prewarmed.cacheStatus, 'MISS')
    const afterPrewarm = await getDashboardDataCached({ ...input, env: { ...env, ANALYTICS_CACHE_TTL_SECONDS: '60' } })
    assert.equal(afterPrewarm.cacheStatus, 'HIT')
    assert.equal(afterPrewarm.data.generatedAt, prewarmed.data.generatedAt)
    const stats = await getAnalyticsCacheStats()
    assert.ok(stats.process.total > 0)
    assert.ok(stats.process.stale > 0)
    assert.ok(stats.process.prewarm > 0)
    assert.ok(stats.process.backgroundRefresh > 0)
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
