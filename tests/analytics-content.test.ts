import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-content-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

function day(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

test('advanced content analytics supports pagination, search, filters, sorting, detail ownership and deterministic analysis', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { buildContentAnalytics, getContentDetailForOwner, parseContentFilters, ContentAnalyticsError } = await import('../lib/analytics/content-analytics')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `content-owner-${suffix}@test.invalid`, name: 'Content Owner', emailVerified: new Date() },
  })
  const other = await prisma.user.create({
    data: { email: `content-other-${suffix}@test.invalid`, name: 'Content Other', emailVerified: new Date() },
  })
  try {
    const brand = await prisma.brand.create({ data: { key: `content-a-${suffix}`, name: 'Verified Brand A', ownerId: owner.id } })
    const accountA = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `li-a-${suffix}`, name: 'Verified Page A', handle: 'verified-a', accessToken: 'encrypted-test', isActive: true,
      },
    })
    const accountB = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `li-b-${suffix}`, name: 'Unclassified Page B', handle: 'unclassified-b', accessToken: 'encrypted-test', isActive: true,
      },
    })
    const otherAccount = await prisma.socialAccount.create({
      data: {
        userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `li-other-${suffix}`, name: 'Other Page', accessToken: 'encrypted-test', isActive: true,
      },
    })
    const makeContent = async (input: {
      accountId: string; providerContentId: string; caption: string; mediaType: string; publishedAt: string; source: string
    }) => prisma.analyticsContent.create({
      data: {
        socialAccountId: input.accountId,
        providerContentId: input.providerContentId,
        providerUrl: `https://www.linkedin.com/feed/update/${input.providerContentId}`,
        caption: input.caption,
        mediaType: input.mediaType,
        publishedAt: new Date(input.publishedAt),
        source: input.source,
      },
    })
    const sharedUrl = 'https://example.com/repeated-guide'
    const c1 = await makeContent({ accountId: accountA.id, providerContentId: 'urn:li:share:1', caption: `Article one ${sharedUrl}`, mediaType: 'image', publishedAt: '2026-12-01T09:10:00.000Z', source: 'POSTIFY' })
    const c2 = await makeContent({ accountId: accountA.id, providerContentId: 'urn:li:share:2', caption: `Article two ${sharedUrl}`, mediaType: 'text', publishedAt: '2026-12-02T15:20:00.000Z', source: 'HISTORICAL' })
    const c3 = await makeContent({ accountId: accountB.id, providerContentId: 'urn:li:share:3', caption: 'Post with no provider metrics', mediaType: 'video', publishedAt: '2026-12-03T22:40:00.000Z', source: 'HISTORICAL' })
    const c4 = await makeContent({ accountId: accountB.id, providerContentId: 'urn:li:share:4', caption: `Article three ${sharedUrl}`, mediaType: 'text', publishedAt: '2026-11-20T10:15:00.000Z', source: 'HISTORICAL' })
    await makeContent({ accountId: otherAccount.id, providerContentId: 'urn:li:share:other', caption: 'Other owner content', mediaType: 'text', publishedAt: '2026-12-04T10:00:00.000Z', source: 'HISTORICAL' })

    const addMetrics = async (contentId: string, metrics: Array<[string, string, number]>, snapshotDate = '2026-12-20') => {
      for (const [metricKey, providerMetric, value] of metrics) {
        await prisma.contentMetricSnapshot.create({
          data: {
            contentId, metricKey, providerMetric, value, unit: metricKey === 'ENGAGEMENT_RATE' ? 'ratio' : 'count',
            snapshotDate: day(snapshotDate), source: 'PROVIDER',
          },
        })
      }
    }
    await addMetrics(c1.id, [
      ['ENGAGEMENTS', 'postShareStatistics.derivedEngagement', 100],
      ['IMPRESSIONS', 'postShareStatistics.impressionCount', 1000],
      ['LIKES', 'postShareStatistics.likeCount', 80],
      ['SHARES', 'fixture:repost', 5],
      ['SHARES', 'fixture:quote', 3],
    ])
    await addMetrics(c2.id, [
      ['ENGAGEMENTS', 'postShareStatistics.derivedEngagement', 20],
      ['IMPRESSIONS', 'postShareStatistics.impressionCount', 200],
    ])
    await addMetrics(c4.id, [
      ['ENGAGEMENTS', 'postShareStatistics.derivedEngagement', 50],
      ['IMPRESSIONS', 'postShareStatistics.impressionCount', 500],
    ])
    // A later snapshot for c1 must replace (not sum) the older value for the same provider metric.
    await addMetrics(c1.id, [['ENGAGEMENTS', 'postShareStatistics.derivedEngagement', 120]], '2026-12-21')

    const ownerRef = { id: owner.id, email: owner.email }
    const now = new Date('2026-12-23T12:00:00.000Z')
    const base = parseContentFilters(new URLSearchParams({ pageSize: '25' }))
    const all = await buildContentAnalytics(ownerRef, base, { now })
    assert.equal(all.dataOrigin, 'production')
    assert.equal(all.summary.total, 4)
    assert.equal(all.summary.withMetrics, 3)
    assert.equal(all.summary.withoutMetrics, 1)
    assert.equal(all.summary.postifyCount, 1)
    assert.equal(all.summary.historicalCount, 3)
    assert.equal(all.summary.coveragePercent, 75)
    assert.equal(all.items.length, 4)
    assert.equal(all.scope.accountCount, 2)
    assert.deepEqual(all.items.map(item => item.id), [c3.id, c2.id, c1.id, c4.id])
    const c1Row = all.items.find(item => item.id === c1.id)!
    assert.equal(c1Row.metrics.ENGAGEMENTS, 120)
    assert.equal(c1Row.metrics.IMPRESSIONS, 1000)
    assert.equal(c1Row.metrics.SHARES, 8, 'multiple provider metrics mapping to SHARES are summed')
    assert.equal(c1Row.metricSnapshotDate, '2026-12-21')
    assert.equal(c1Row.origin, 'POSTIFY')
    assert.equal(c1Row.brandName, 'Verified Brand A')
    const c3Row = all.items.find(item => item.id === c3.id)!
    assert.equal(c3Row.hasMetrics, false)
    assert.equal(c3Row.metrics.ENGAGEMENTS, undefined, 'missing metrics are absent, never zero')

    // Brand, search, format and metric coverage filters.
    const brandA = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ brandId: brand.id })), { now })
    assert.equal(brandA.summary.total, 2)
    assert.equal(brandA.scope.accountCount, 1)
    assert.ok(brandA.items.every(item => item.accountId === accountA.id))
    const searched = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ q: 'repeated-guide' })), { now })
    assert.equal(searched.summary.total, 3)
    const textOnly = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ format: 'text' })), { now })
    assert.deepEqual(textOnly.items.map(item => item.id).sort(), [c2.id, c4.id].sort())
    const missing = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ coverage: 'without_metrics' })), { now })
    assert.deepEqual(missing.items.map(item => item.id), [c3.id])
    const withMetrics = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ coverage: 'with_metrics' })), { now })
    assert.equal(withMetrics.summary.total, 3)

    // Sorting and low-performing view exclude missing metrics from the bottom ranking.
    const top = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ sort: 'engagements_desc' })), { now })
    assert.deepEqual(top.items.map(item => item.id), [c1.id, c4.id, c2.id, c3.id])
    const low = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ sort: 'engagements_asc', coverage: 'with_metrics' })), { now })
    assert.deepEqual(low.items.map(item => item.id), [c2.id, c4.id, c1.id])
    assert.equal(low.items.some(item => item.id === c3.id), false, 'missing metrics are not classified as underperforming')

    // Pagination metadata.
    const page1 = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ pageSize: '2', page: '1' })), { now })
    assert.equal(page1.pagination.total, 4)
    assert.equal(page1.pagination.hasMore, true)
    assert.equal(page1.items.length, 2)
    const page2 = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ pageSize: '2', page: '2' })), { now })
    assert.equal(page2.pagination.hasMore, false)
    assert.equal(page2.items.length, 2)
    const outOfRange = await buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ pageSize: '25', page: '9' })), { now })
    assert.equal(outOfRange.items.length, 0)
    assert.equal(outOfRange.summary.total, 4)

    // Filter validation and brand/account mismatch.
    await assert.rejects(
      () => buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ accountId: accountB.id, brandId: brand.id })), { now }),
      (error: unknown) => error instanceof ContentAnalyticsError && error.code === 'account_brand_mismatch',
    )
    await assert.rejects(
      async () => buildContentAnalytics(ownerRef, parseContentFilters(new URLSearchParams({ from: '2026-13-40' })), { now }),
      (error: unknown) => error instanceof ContentAnalyticsError && error.code === 'invalid_date',
    )

    // Deterministic analysis.
    const analysis = all.analysis
    assert.equal(analysis.publishingFrequency.totalWithPublishedAt, 4)
    assert.ok(analysis.publishingFrequency.weeks.length > 0)
    const imageFormat = analysis.byFormat.find(row => row.format === 'image')!
    assert.equal(imageFormat.count, 1)
    assert.equal(imageFormat.withMetrics, 1)
    assert.equal(imageFormat.averageEngagements, 120)
    const videoFormat = analysis.byFormat.find(row => row.format === 'video')!
    assert.equal(videoFormat.withMetrics, 0)
    assert.equal(videoFormat.averageEngagements, null, 'missing metrics are excluded from averages')
    assert.equal(analysis.byDayOfWeek.reduce((sum, row) => sum + row.count, 0), 4)
    assert.equal(analysis.byTimeOfDay.reduce((sum, row) => sum + row.count, 0), 4)
    assert.equal(analysis.engagementDistribution.reduce((sum, row) => sum + row.count, 0), 3)
    assert.equal(analysis.contentAge.find(row => row.bucket === '7-29 days')?.count, 3)
    assert.equal(analysis.contentAge.find(row => row.bucket === '30-89 days')?.count, 1)
    assert.equal(analysis.repeatedUrls.length, 1)
    assert.equal(analysis.repeatedUrls[0].url, sharedUrl)
    assert.equal(analysis.repeatedUrls[0].count, 3)
    assert.equal(analysis.repeatedUrls[0].withMetrics, 3)
    assert.equal(analysis.repeatedUrls[0].totalEngagements, 190)
    assert.ok(analysis.caveats.some(caveat => caveat.includes('not establish causality') || caveat.includes('do not establish causality')))

    // Detail view: owner-scoped, latest snapshots, provider metric names preserved, shares summed.
    const detail = await getContentDetailForOwner(ownerRef, c1.id)
    assert.equal(detail.item.id, c1.id)
    assert.equal(detail.item.origin, 'POSTIFY')
    assert.equal(detail.item.metricSnapshots.length, 5)
    assert.ok(detail.item.metricSnapshots.some(snapshot => snapshot.providerMetric === 'fixture:repost'))
    assert.equal(detail.item.metrics.SHARES, 8)
    assert.equal(detail.item.metrics.ENGAGEMENTS, 120)
    assert.ok(detail.notes.some(note => note.includes('Lifetime') || note.includes('lifetime')))
    await assert.rejects(
      () => getContentDetailForOwner({ id: other.id, email: other.email }, c1.id),
      (error: unknown) => error instanceof ContentAnalyticsError && error.code === 'content_not_found',
    )
    const otherContent = await prisma.analyticsContent.findFirstOrThrow({ where: { socialAccountId: otherAccount.id } })
    await assert.rejects(
      () => getContentDetailForOwner(ownerRef, otherContent.id),
      (error: unknown) => error instanceof ContentAnalyticsError && error.code === 'content_not_found',
    )
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
    await prisma.user.delete({ where: { id: other.id } })
  }
})

after(async () => {
  if (!skip) {
    const { prisma } = await import('../lib/prisma')
    await prisma.$disconnect()
  }
})
