/**
 * Seeds an isolated development fixture set for the analytics dashboard.
 * Refuses to run in production or against non-local databases. Fixture brands
 * use keys starting with "fixture" so the dashboard labels them clearly.
 */
import { PrismaClient, type Platform, type AccountType } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { addDaysIso, dateAtUtcMidnight, isoDate, todayUtc } from '../lib/analytics/dates'
import { METRIC_DEFINITIONS, type CanonicalMetricKey } from '../lib/analytics/metrics'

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

  console.log(JSON.stringify({
    fixtureUser: user.email,
    brands: [brandAlpha.key, brandBeta.key],
    accounts: accounts.length,
    dailyMetrics: dailyCount,
    snapshots: snapshotCount,
    content: contentRows.length,
    today: isoDate(new Date()),
  }, null, 2))
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
