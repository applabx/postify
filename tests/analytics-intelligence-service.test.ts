import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-intelligence-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

const NOW = new Date('2026-12-30T12:00:00.000Z')
const FROM = '2026-12-01'
const TO = '2026-12-29'

test('intelligence snapshot, reviews, outcomes, brand isolation and read-only internal API', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    buildIntelligenceSnapshot,
    reviewIntelligenceRecommendation,
    refreshIntelligenceForOwner,
    loadReviewHistory,
    loadReviewOutcomes,
    resetIntelligenceCachesForTests,
  } = await import('../lib/analytics/intelligence/service')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`

  const owner = await prisma.user.create({
    data: { email: `intel-owner-${suffix}@test.invalid`, name: 'Intelligence Owner', emailVerified: new Date() },
  })
  const alphaBrand = await prisma.brand.create({
    data: { key: `alpha-${suffix}`, name: `Alpha ${suffix}`, ownerId: owner.id, defaultHashtags: ['#alpha'] },
  })
  const betaBrand = await prisma.brand.create({
    data: { key: `beta-${suffix}`, name: `Beta ${suffix}`, ownerId: owner.id, defaultHashtags: ['#beta'] },
  })
  const makeAccount = (externalId: string, name: string, brandId: string) => prisma.socialAccount.create({
    data: {
      userId: owner.id,
      platform: 'LINKEDIN',
      accountType: 'PAGE',
      externalId,
      pageId: `urn:li:organization:${externalId}`,
      name,
      accessToken: `secret-access-token-${suffix}`,
      tokenExpiry: new Date('2099-01-01T00:00:00.000Z'),
      scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
      isActive: true,
      brandId,
    },
  })
  const alphaAccount = await makeAccount(`alpha-${suffix}`, `Alpha Page ${suffix}`, alphaBrand.id)
  const betaAccount = await makeAccount(`beta-${suffix}`, `Beta Page ${suffix}`, betaBrand.id)

  await prisma.analyticsSyncState.createMany({
    data: [alphaAccount.id, betaAccount.id].map(accountId => ({
      socialAccountId: accountId,
      enabled: true,
      syncFrequencyMinutes: 360,
      lastAttemptAt: new Date('2026-12-30T06:00:00.000Z'),
      lastSuccessAt: new Date('2026-12-30T06:00:00.000Z'),
    })),
  })

  const snapshotDate = new Date('2026-12-29T00:00:00.000Z')
  async function seedContent(accountId: string, prefix: string, engagements: number[], accountSlug: string) {
    const ids: string[] = []
    for (let i = 0; i < engagements.length; i++) {
      const item = await prisma.analyticsContent.create({
        data: {
          socialAccountId: accountId,
          providerContentId: `${prefix}-content-${i}-${suffix}`,
          providerUrl: `https://www.linkedin.com/feed/update/${prefix}-${i}-${suffix}`,
          caption: `${prefix} insight ${i} https://example.com/${prefix}/story-${i}?utm_source=${i === 0 ? 'linkedin' : 'social'}&utm_campaign=${suffix}`,
          mediaType: i % 2 === 0 ? 'image' : 'video',
          publishedAt: new Date(`2026-06-0${i + 1}T09:00:00.000Z`),
          source: 'HISTORICAL',
        },
      })
      ids.push(item.id)
      await prisma.contentMetricSnapshot.createMany({
        data: [
          {
            contentId: item.id,
            metricKey: 'ENGAGEMENTS',
            providerMetric: 'fixture:engagements',
            value: engagements[i],
            unit: 'count',
            snapshotDate,
            capturedAt: new Date('2026-12-29T06:00:00.000Z'),
            source: 'PROVIDER',
          },
          {
            contentId: item.id,
            metricKey: 'IMPRESSIONS',
            providerMetric: 'fixture:impressions',
            value: engagements[i] * 10,
            unit: 'count',
            snapshotDate,
            capturedAt: new Date('2026-12-29T06:00:00.000Z'),
            source: 'PROVIDER',
          },
        ],
      })
    }
    void accountSlug
    return ids
  }
  const alphaContentIds = await seedContent(alphaAccount.id, 'alpha', [100, 100, 100, 500], 'alpha')
  const betaContentIds = await seedContent(betaAccount.id, 'beta', [50, 50, 50, 900], 'beta')

  // Follower snapshots + daily aggregates for growth/anomaly paths.
  const followerDates = ['2026-11-01', '2026-11-30', '2026-12-29']
  const followerValues = [1000, 1100, 1250]
  for (let i = 0; i < followerDates.length; i++) {
    await prisma.accountMetricSnapshot.create({
      data: {
        socialAccountId: alphaAccount.id,
        metricKey: 'FOLLOWERS',
        providerMetric: 'fixture:followers',
        value: followerValues[i],
        unit: 'count',
        snapshotDate: new Date(`${followerDates[i]}T00:00:00.000Z`),
        capturedAt: new Date(`${followerDates[i]}T06:00:00.000Z`),
        source: 'PROVIDER',
      },
    })
  }
  for (let day = 1; day <= 29; day++) {
    const date = `2026-12-${String(day).padStart(2, '0')}`
    await prisma.metricDailyAggregate.createMany({
      data: [
        {
          socialAccountId: alphaAccount.id,
          metricKey: 'IMPRESSIONS',
          providerMetric: 'fixture:impressions',
          value: 100 + day,
          unit: 'count',
          metricDate: new Date(`${date}T00:00:00.000Z`),
          capturedAt: new Date(`${date}T06:00:00.000Z`),
          source: 'PROVIDER',
        },
        {
          socialAccountId: alphaAccount.id,
          metricKey: 'ENGAGEMENTS',
          providerMetric: 'fixture:engagements',
          value: 20 + day,
          unit: 'count',
          metricDate: new Date(`${date}T00:00:00.000Z`),
          capturedAt: new Date(`${date}T06:00:00.000Z`),
          source: 'PROVIDER',
        },
      ],
    })
  }

  const env: Record<string, string | undefined> = {
    ...process.env,
    ANALYTICS_INTELLIGENCE_ENABLED: 'false',
  }
  resetIntelligenceCachesForTests()

  try {
    // 1) Brand-filtered owner snapshot: strict isolation, stable scores, GA4 blocked, cache.
    const alphaSnapshot = await buildIntelligenceSnapshot({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: FROM, to: TO, brandId: alphaBrand.id },
      now: NOW,
      env,
    })
    assert.equal(alphaSnapshot.dataOrigin, 'production')
    assert.equal(alphaSnapshot.period.from, FROM)
    assert.equal(alphaSnapshot.period.previous.from, '2026-11-02')
    assert.equal(alphaSnapshot.scope.accountCount, 1)
    assert.equal(alphaSnapshot.coverage.accountsTotal, 1)
    assert.equal(alphaSnapshot.coverage.ga4Status.included, false)
    assert.match(alphaSnapshot.coverage.ga4Status.reason, /permission-blocked/i)
    assert.ok(alphaSnapshot.contentWindow.loaded <= alphaSnapshot.contentWindow.maxContent)
    assert.equal(alphaSnapshot.opportunities.length > 0, true)
    assert.ok(alphaSnapshot.repurposing.candidates.some(candidate => candidate.eligible && candidate.canonicalUrl?.includes('alpha/story')))
    const { options: alphaOptions, ...alphaData } = alphaSnapshot
    void alphaOptions
    const serializedAlpha = JSON.stringify(alphaData)
    assert.equal(serializedAlpha.includes(`Beta Page ${suffix}`), false)
    assert.equal(serializedAlpha.includes(`beta/story`), false)
    assert.equal(serializedAlpha.includes('secret-access-token'), false)
    assert.equal(serializedAlpha.includes('accessToken'), false)

    const firstOpportunity = alphaSnapshot.opportunities[0]
    assert.ok(firstOpportunity)
    assert.ok(['production'].includes(firstOpportunity.evidence.dataOrigin))
    assert.ok(firstOpportunity.evidence.supportingMetrics.length > 0)
    assert.ok(firstOpportunity.evidenceHash.length >= 16)
    assert.equal(firstOpportunity.scoreBreakdown.components.length, 5)
    assert.equal(alphaSnapshot.ai.status, 'disabled_deterministic_fallback')
    assert.equal(alphaSnapshot.ai.deterministicAuthoritative, true)
    assert.equal(alphaSnapshot.ai.estimatedCostUsd, 0)
    assert.ok(alphaSnapshot.scoring.caveats.some(caveat => /not probabilities or forecasts/i.test(caveat)))

    const cached = await buildIntelligenceSnapshot({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: FROM, to: TO, brandId: alphaBrand.id },
      now: NOW,
      env,
    })
    assert.equal(cached.performance.cacheStatus, 'HIT')

    // 2) Review lifecycle: ACCEPTED persists review state only, no Post/PostTarget side effects.
    const postsBefore = await prisma.post.count({ where: { userId: owner.id } })
    const targetsBefore = await prisma.postTarget.count({ where: { post: { userId: owner.id } } })
    const accepted = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: firstOpportunity.id,
      action: 'ACCEPTED',
      note: 'Looks worth adapting manually.',
      now: NOW,
      env,
    })
    assert.equal(accepted.ok, true)
    assert.equal(accepted.status, 'ACCEPTED')
    assert.equal(accepted.noPublish, true)
    assert.equal(accepted.event?.toStatus, 'ACCEPTED')
    const postsAfter = await prisma.post.count({ where: { userId: owner.id } })
    const targetsAfter = await prisma.postTarget.count({ where: { post: { userId: owner.id } } })
    assert.equal(postsAfter, postsBefore)
    assert.equal(targetsAfter, targetsBefore)
    const persisted = await prisma.intelligenceRecommendation.findUnique({
      where: { ownerId_recommendationId: { ownerId: owner.id, recommendationId: firstOpportunity.id } },
    })
    assert.equal(persisted?.status, 'ACCEPTED')
    assert.equal(persisted?.linkedContentId, firstOpportunity.linkedContentId ?? null)

    const afterAccept = await buildIntelligenceSnapshot({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: FROM, to: TO, brandId: alphaBrand.id },
      now: NOW,
      env,
    })
    const acceptedItem = afterAccept.opportunities.find(item => item.id === firstOpportunity.id)
    assert.equal(acceptedItem?.status, 'ACCEPTED')
    assert.equal(afterAccept.reviewHistory.some(event => event.recommendationId === firstOpportunity.id && event.toStatus === 'ACCEPTED'), true)

    // Review outcomes link persisted recommendation to content metrics without causal claims.
    const outcomes = await loadReviewOutcomes(owner.id, 20)
    const outcome = outcomes.find(item => item.recommendationId === firstOpportunity.id)
    assert.ok(outcome)
    assert.equal(outcome?.status, 'ACCEPTED')
    if (firstOpportunity.linkedContentId) {
      assert.ok(outcome?.subsequentMetrics && typeof outcome.subsequentMetrics.ENGAGEMENTS === 'number')
    }
    assert.match(outcome?.note ?? '', /does not publish/i)

    // 3) Dismissed recommendation suppressed on unchanged evidence; resurfaced on material change.
    const dismissed = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: firstOpportunity.id,
      action: 'DISMISSED',
      note: 'Not relevant this quarter.',
      now: NOW,
      env,
    })
    assert.equal(dismissed.status, 'DISMISSED')
    const afterDismiss = await buildIntelligenceSnapshot({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: FROM, to: TO, brandId: alphaBrand.id, includeSuppressed: 'true' },
      now: NOW,
      env,
    })
    const dismissedItem = afterDismiss.opportunities.find(item => item.id === firstOpportunity.id)
    assert.equal(dismissedItem?.suppressed, true)
    assert.equal(dismissedItem?.suppressedReason, 'dismissed_unchanged_evidence')
    const history = await loadReviewHistory(owner.id, 20)
    assert.ok(history.length >= 2)
    assert.ok(history.some(event => event.fromStatus === 'ACCEPTED' && event.toStatus === 'DISMISSED'))

    // 4) Batch refresh creates persisted lifecycle rows only; still no publishing.
    const refresh = await refreshIntelligenceForOwner({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      now: NOW,
      env,
      includeAi: false,
    })
    assert.ok(refresh.opportunities > 0)
    assert.equal(await prisma.post.count({ where: { userId: owner.id } }), postsBefore)

    // 4b) Complete lifecycle coverage: REVIEWED, REJECTED, COMPLETED and SYSTEM expiry,
    // preserving append-only history and never creating publishing side effects.
    const secondOpportunity = afterDismiss.opportunities.find(item => item.id !== firstOpportunity.id)
    assert.ok(secondOpportunity)
    const reviewed = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: secondOpportunity.id,
      action: 'REVIEWED',
      note: 'Reviewed by owner.',
      now: NOW,
      env,
    })
    assert.equal(reviewed.status, 'REVIEWED')
    const rejected = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: secondOpportunity.id,
      action: 'REJECTED',
      note: 'Not a fit.',
      now: NOW,
      env,
    })
    assert.equal(rejected.status, 'REJECTED')
    assert.equal(rejected.event?.fromStatus, 'REVIEWED')
    const completed = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: secondOpportunity.id,
      action: 'COMPLETED',
      note: 'Handled manually.',
      now: NOW,
      env,
    })
    assert.equal(completed.status, 'COMPLETED')
    assert.equal(completed.event?.fromStatus, 'REJECTED')
    assert.ok(completed.completedAt)

    const reopened = await reviewIntelligenceRecommendation({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      recommendationId: firstOpportunity.id,
      action: 'REVIEWED',
      note: 'Reopened for expiry verification.',
      now: NOW,
      env,
    })
    assert.equal(reopened.status, 'REVIEWED')
    await prisma.intelligenceRecommendation.update({
      where: { ownerId_recommendationId: { ownerId: owner.id, recommendationId: firstOpportunity.id } },
      data: { expiresAt: new Date('2026-12-29T00:00:00.000Z') },
    })
    const expiryRefresh = await refreshIntelligenceForOwner({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      now: NOW,
      env,
      includeAi: false,
    })
    assert.ok(expiryRefresh.expired >= 1)
    const expiredRow = await prisma.intelligenceRecommendation.findUnique({
      where: { ownerId_recommendationId: { ownerId: owner.id, recommendationId: firstOpportunity.id } },
    })
    assert.equal(expiredRow?.status, 'EXPIRED')
    const lifecycleHistory = await loadReviewHistory(owner.id, 50)
    const secondHistory = lifecycleHistory.filter(event => event.recommendationId === secondOpportunity.id)
    assert.deepEqual(
      secondHistory.map(event => [event.fromStatus, event.toStatus]).slice(0, 3),
      [['REJECTED', 'COMPLETED'], ['REVIEWED', 'REJECTED'], ['NEW', 'REVIEWED']],
    )
    assert.ok(lifecycleHistory.some(event => event.recommendationId === firstOpportunity.id && event.toStatus === 'EXPIRED' && event.actorType === 'SYSTEM'))
    assert.ok(lifecycleHistory.filter(event => event.recommendationId === firstOpportunity.id).length >= 4)
    assert.equal(await prisma.post.count({ where: { userId: owner.id } }), postsBefore)
    assert.equal(await prisma.postTarget.count({ where: { post: { userId: owner.id } } }), targetsBefore)

    // 5) Internal OpenClaw read-only API: auth, allowlist, brand isolation, no publishing grant.
    const secret = `intel-internal-secret-${suffix}`
    const internalBrandKey = `internal-alpha-${suffix}`
    const oldSecret = process.env.POSTIFY_INTERNAL_SERVICE_SECRET
    const oldBrands = process.env.POSTIFY_INTERNAL_BRANDS
    process.env.POSTIFY_INTERNAL_SERVICE_SECRET = secret
    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      [internalBrandKey]: {
        ownerEmail: owner.email,
        platforms: ['linkedin'],
        accounts: [{ postifyAccountId: alphaAccount.id, providerAccountId: alphaAccount.externalId }],
        articleHosts: ['example.com'],
        mediaHosts: ['example.com'],
      },
    })
    try {
      const { NextRequest } = await import('next/server')
      const { GET } = await import('../app/api/internal/analytics/intelligence/route')
      const call = (query: string, auth?: string) => {
        const headers: Record<string, string> = {}
        if (auth !== undefined) headers.authorization = auth
        return GET(new NextRequest(`http://localhost/api/internal/analytics/intelligence${query}`, { headers }))
      }
      process.env.POSTIFY_INTERNAL_SERVICE_SECRET = ''
      assert.equal((await call(`?brandId=${internalBrandKey}`, `Bearer ${secret}`)).status, 503)
      process.env.POSTIFY_INTERNAL_SERVICE_SECRET = secret

      assert.equal((await call(`?brandId=${internalBrandKey}`)).status, 401)
      assert.equal((await call(`?brandId=${internalBrandKey}`, 'Bearer wrong')).status, 401)
      assert.equal((await call('', `Bearer ${secret}`)).status, 400)
      assert.equal((await call(`?brandId=not-allowed-${suffix}`, `Bearer ${secret}`)).status, 403)
      const mismatch = await call(`?brandId=${internalBrandKey}&accountId=${betaAccount.id}`, `Bearer ${secret}`)
      assert.equal(mismatch.status, 404)
      const mismatchBody = await mismatch.json() as { ok: boolean; error: string }
      assert.equal(mismatchBody.ok, false)

      const res = await call(`?brandId=${internalBrandKey}&from=${FROM}&to=${TO}`, `Bearer ${secret}`)
      assert.equal(res.status, 200)
      assert.match(res.headers.get('cache-control') ?? '', /no-store/)
      const body = await res.json() as Record<string, unknown>
      assert.equal(body.ok, true)
      assert.equal(body.readOnly, true)
      assert.equal(body.publishingGranted, false)
      assert.equal(body.brandId, internalBrandKey)
      assert.ok(body.views && typeof body.views === 'object')
      const views = body.views as Record<string, unknown>
      assert.ok(views.pulse && views.relay && views.friday && views.sunny)
      const serializedBody = JSON.stringify(body)
      assert.equal(serializedBody.includes(`Beta Page ${suffix}`), false)
      assert.equal(serializedBody.includes('beta/story'), false)
      assert.equal(serializedBody.includes(betaAccount.id), false)
      assert.equal(serializedBody.includes('secret-access-token'), false)
      assert.equal(serializedBody.includes(alphaAccount.id), true)
    } finally {
      if (oldSecret === undefined) delete process.env.POSTIFY_INTERNAL_SERVICE_SECRET
      else process.env.POSTIFY_INTERNAL_SERVICE_SECRET = oldSecret
      if (oldBrands === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
      else process.env.POSTIFY_INTERNAL_BRANDS = oldBrands
    }

    // 6) Unfiltered owner snapshot exposes both brands, filtered snapshot never leaks sibling data.
    const allSnapshot = await buildIntelligenceSnapshot({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: FROM, to: TO },
      now: NOW,
      env,
    })
    assert.equal(allSnapshot.scope.accountCount, 2)
    assert.equal(JSON.stringify(allSnapshot).includes(`Alpha Page ${suffix}`), true)
    assert.equal(JSON.stringify(allSnapshot).includes(`Beta Page ${suffix}`), true)
    void alphaContentIds
    void betaContentIds
  } finally {
    await prisma.intelligenceReviewEvent.deleteMany({ where: { ownerId: owner.id } })
    await prisma.intelligenceRecommendation.deleteMany({ where: { ownerId: owner.id } })
    await prisma.analyticsContent.deleteMany({ where: { socialAccountId: { in: [alphaAccount.id, betaAccount.id] } } })
    await prisma.socialAccount.deleteMany({ where: { userId: owner.id } })
    await prisma.brand.deleteMany({ where: { ownerId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
