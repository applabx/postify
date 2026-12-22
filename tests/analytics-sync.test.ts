import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-sync-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false
const NOW = new Date('2026-12-22T12:00:00.000Z')

async function createOwnerAccount(platform: 'LINKEDIN' | 'FACEBOOK' | 'BLUESKY' = 'LINKEDIN', accountType: 'PAGE' | 'PERSONAL' = 'PAGE') {
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const user = await prisma.user.create({
    data: { email: `analytics-sync-${suffix}@test.invalid`, name: 'Sync Owner', emailVerified: new Date() },
  })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id,
      platform,
      accountType,
      externalId: platform === 'FACEBOOK' ? 'fb-1' : platform === 'BLUESKY' ? 'did:plc:sync' : '12345',
      pageId: platform === 'LINKEDIN' ? 'urn:li:organization:12345' : null,
      name: 'Sync Test Account',
      accessToken: platform === 'BLUESKY' ? '' : 'test-token',
      refreshToken: null,
      tokenExpiry: new Date('2099-01-01T00:00:00.000Z'),
      scopes: platform === 'FACEBOOK'
        ? ['pages_read_engagement', 'read_insights', 'pages_read_engagement', 'pages_read_engagement']
        : platform === 'LINKEDIN'
          ? ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social']
          : [],
      isActive: true,
    },
  })
  return { prisma, user, account }
}

async function cleanup(prisma: Awaited<ReturnType<typeof createOwnerAccount>>['prisma'], userId: string) {
  await prisma.post.deleteMany({ where: { userId } })
  await prisma.socialAccount.deleteMany({ where: { userId } })
  await prisma.user.delete({ where: { id: userId } })
}

function collectionResult(overrides: Partial<import('../lib/analytics/types').CollectorCollectionResult> = {}): import('../lib/analytics/types').CollectorCollectionResult {
  return {
    accountSnapshots: [{
      metricKey: 'FOLLOWERS',
      providerMetric: 'networkSizes.firstDegreeSize',
      value: 1500,
      unit: 'count',
      isEstimated: false,
      source: 'PROVIDER',
      snapshotDate: '2026-12-22',
      capturedAt: NOW.toISOString(),
    }],
    dailyMetrics: [
      { metricKey: 'IMPRESSIONS', providerMetric: 'org.impressionCount', value: 1200, unit: 'count', isEstimated: false, source: 'PROVIDER', metricDate: '2026-12-21' },
      { metricKey: 'REACH', providerMetric: 'org.uniqueImpressionsCount', value: 800, unit: 'count', isEstimated: true, source: 'PROVIDER', metricDate: '2026-12-21' },
      { metricKey: 'LIKES', providerMetric: 'org.likeCount', value: 45, unit: 'count', isEstimated: false, source: 'PROVIDER', metricDate: '2026-12-21' },
    ],
    content: [{
      providerContentId: 'li-post-1',
      providerUrl: 'https://www.linkedin.com/feed/update/urn:li:share:1',
      caption: 'Provider content',
      mediaType: 'text',
      publishedAt: '2026-12-20T10:00:00.000Z',
      source: 'HISTORICAL',
    }],
    contentMetrics: [
      { metricKey: 'ENGAGEMENTS', providerMetric: 'derived', value: 55, unit: 'count', isEstimated: false, source: 'DERIVED', providerContentId: 'li-post-1', snapshotDate: '2026-12-22' },
      { metricKey: 'LIKES', providerMetric: 'content.likeCount', value: 40, unit: 'count', isEstimated: false, source: 'PROVIDER', providerContentId: 'li-post-1', snapshotDate: '2026-12-22' },
    ],
    httpRequests: 4,
    ...overrides,
  }
}

test('resolveSyncWindow handles incremental, explicit backfill, retention clamps and validation', { skip }, async () => {
  const { resolveSyncWindow, AnalyticsSyncError } = await import('../lib/analytics/sync')
  const incremental = resolveSyncWindow({
    mode: 'INCREMENTAL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 365, env: {}, now: NOW,
  })
  assert.deepEqual(incremental, { startDate: '2026-11-23', endDate: '2026-12-22' })
  const afterSuccess = resolveSyncWindow({
    mode: 'INCREMENTAL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 365,
    state: { lastSuccessAt: new Date('2026-12-20T10:00:00Z') }, env: {}, now: NOW,
  })
  assert.deepEqual(afterSuccess, { startDate: '2026-12-19', endDate: '2026-12-22' })
  const backfill = resolveSyncWindow({
    mode: 'BACKFILL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 365, env: { ANALYTICS_BACKFILL_DAYS: '90' }, now: NOW,
  })
  assert.deepEqual(backfill, { startDate: '2026-09-24', endDate: '2026-12-22' })
  const clamped = resolveSyncWindow({
    mode: 'BACKFILL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 30,
    windowStart: '2026-01-01', windowEnd: '2026-12-22', env: {}, now: NOW,
  })
  assert.equal(clamped.startDate, '2026-11-22', 'clamped to provider retention boundary')
  assert.throws(
    () => resolveSyncWindow({
      mode: 'MANUAL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 365,
      windowStart: '2026-12-22', windowEnd: '2026-12-01', env: {}, now: NOW,
    }),
    (error: unknown) => error instanceof AnalyticsSyncError && error.code === 'invalid_window_order',
  )
  assert.throws(
    () => resolveSyncWindow({
      mode: 'MANUAL', providerKey: 'LINKEDIN_PAGE', maxBackfillDays: 365,
      windowStart: 'bad-date', env: {}, now: NOW,
    }),
    (error: unknown) => error instanceof AnalyticsSyncError && error.code === 'invalid_window_start',
  )
})

test('blocked providers record SKIPPED sync runs without calling any collector', { skip }, async () => {
  const { syncAccount } = await import('../lib/analytics/sync')
  const fixture = await createOwnerAccount('FACEBOOK', 'PAGE')
  try {
    let collectorCalled = false
    const result = await syncAccount(fixture.account.id, {
      now: NOW,
      env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' },
      collector: {
        id: 'should-not-run',
        providerKey: 'FACEBOOK_PAGE',
        async collect() {
          collectorCalled = true
          return collectionResult()
        },
      },
    })
    assert.equal(result.status, 'skipped')
    assert.equal(result.code, 'facebook_integration_paused')
    assert.equal(collectorCalled, false)
    const runs = await fixture.prisma.analyticsSyncRun.findMany({ where: { socialAccountId: fixture.account.id } })
    assert.equal(runs.length, 1)
    assert.equal(runs[0].status, 'SKIPPED')
    assert.equal(runs[0].errorCode, 'facebook_integration_paused')
    const state = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.ok(state?.lastAttemptAt)
    assert.equal(state?.lastSuccessAt, null)

    // LinkedIn Personal missing r_member_postAnalytics is also blocked, not errored.
    const personal = await createOwnerAccount('LINKEDIN', 'PERSONAL')
    try {
      const personalResult = await syncAccount(personal.account.id, { now: NOW, env: {} })
      assert.equal(personalResult.status, 'skipped')
      assert.equal(personalResult.code?.startsWith('missing_scope:'), true)
    } finally {
      await cleanup(personal.prisma, personal.user.id)
    }
  } finally {
    await cleanup(fixture.prisma, fixture.user.id)
  }
})

test('successful sync persists idempotently, links Postify content and records partial warnings', { skip }, async () => {
  const { syncAccount } = await import('../lib/analytics/sync')
  const fixture = await createOwnerAccount('LINKEDIN', 'PAGE')
  try {
    // Create a Postify target with the same provider content id; sync must link it and preserve origin.
    const post = await fixture.prisma.post.create({
      data: {
        userId: fixture.user.id,
        text: 'Publish via Postify',
        mediaUrls: [],
        mediaTypes: [],
        status: 'PUBLISHED',
        publishedAt: new Date('2026-12-20T10:00:00Z'),
        targets: {
          create: [{
            socialAccountId: fixture.account.id,
            status: 'SUCCESS',
            externalPostId: 'li-post-1',
            publishedAt: new Date('2026-12-20T10:00:00Z'),
          }],
        },
      },
      include: { targets: true },
    })
    const collector = {
      id: 'test-linkedin',
      providerKey: 'LINKEDIN_PAGE' as const,
      async collect() { return collectionResult() },
    }
    const first = await syncAccount(fixture.account.id, {
      mode: 'INCREMENTAL', now: NOW, env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' }, collector,
    })
    assert.equal(first.status, 'success')
    assert.equal(first.snapshotsWritten, 6)
    assert.equal(first.contentWritten, 1)
    assert.equal(first.warningCount, 0)
    assert.deepEqual(first.window, { startDate: '2026-11-23', endDate: '2026-12-22' })

    const state = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.ok(state?.lastSuccessAt)
    assert.equal(state?.historyStartAt?.toISOString().slice(0, 10), '2026-11-23')
    assert.equal(state?.lastErrorCode, null)

    const snapshot = await fixture.prisma.accountMetricSnapshot.findMany({ where: { socialAccountId: fixture.account.id } })
    assert.equal(snapshot.length, 1)
    assert.equal(snapshot[0].metricKey, 'FOLLOWERS')
    assert.equal(snapshot[0].value, 1500)
    const daily = await fixture.prisma.metricDailyAggregate.findMany({ where: { socialAccountId: fixture.account.id } })
    assert.equal(daily.length, 3)
    const reaches = daily.filter(row => row.metricKey === 'REACH')
    assert.equal(reaches[0].isEstimated, true)
    assert.equal(reaches[0].providerMetric, 'org.uniqueImpressionsCount')

    const content = await fixture.prisma.analyticsContent.findUnique({
      where: { socialAccountId_providerContentId: { socialAccountId: fixture.account.id, providerContentId: 'li-post-1' } },
      include: { metricSnapshots: true },
    })
    assert.ok(content)
    assert.equal(content.postTargetId, post.targets[0].id)
    assert.equal(content.source, 'POSTIFY', 'Postify origin is preserved when provider collector upserts the same content')
    assert.equal(content.caption, 'Publish via Postify', 'link step owns caption for Postify target; provider update overwrites only common fields as supplied')
    assert.equal(content.metricSnapshots.length, 2)

    const run = await fixture.prisma.analyticsSyncRun.findFirst({ where: { socialAccountId: fixture.account.id }, orderBy: { startedAt: 'desc' } })
    assert.equal(run?.status, 'SUCCESS')
    assert.equal(run?.httpRequests, 4)
    assert.equal(run?.recordsFetched, 7)

    // Re-running the same sync updates rows rather than duplicating them.
    const second = await syncAccount(fixture.account.id, {
      mode: 'INCREMENTAL', now: NOW, env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' }, collector,
    })
    assert.equal(second.status, 'success')
    assert.equal(await fixture.prisma.accountMetricSnapshot.count({ where: { socialAccountId: fixture.account.id } }), 1)
    assert.equal(await fixture.prisma.metricDailyAggregate.count({ where: { socialAccountId: fixture.account.id } }), 3)
    assert.equal(await fixture.prisma.analyticsContent.count({ where: { socialAccountId: fixture.account.id } }), 1)
    assert.equal(await fixture.prisma.contentMetricSnapshot.count({ where: { content: { socialAccountId: fixture.account.id } } }), 2)
    assert.equal(await fixture.prisma.analyticsSyncRun.count({ where: { socialAccountId: fixture.account.id } }), 2)

    // Warnings make the run PARTIAL but still persist data and update lastSuccessAt.
    const partialResult = await syncAccount(fixture.account.id, {
      mode: 'MANUAL',
      now: NOW,
      env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' },
      collector: {
        ...collector,
        async collect() {
          return collectionResult({
            dailyMetrics: [{ metricKey: 'IMPRESSIONS', providerMetric: 'org.impressionCount', value: 1300, unit: 'count', isEstimated: false, source: 'PROVIDER', metricDate: '2026-12-21' }],
            warnings: [{ code: 'page_statistics_forbidden', message: 'forbidden' }],
          })
        },
      },
    })
    assert.equal(partialResult.status, 'partial')
    assert.equal(partialResult.warningCount, 1)
    const partialRun = await fixture.prisma.analyticsSyncRun.findUnique({ where: { id: partialResult.runId } })
    assert.equal(partialRun?.status, 'PARTIAL')
    const updatedImpression = await fixture.prisma.metricDailyAggregate.findFirst({
      where: { socialAccountId: fixture.account.id, metricKey: 'IMPRESSIONS' },
    })
    assert.equal(updatedImpression?.value, 1300)
  } finally {
    await cleanup(fixture.prisma, fixture.user.id)
  }
})

test('failed sync records sanitized errors, retries safely and clears error on next success', { skip }, async () => {
  const { syncAccount } = await import('../lib/analytics/sync')
  const fixture = await createOwnerAccount('LINKEDIN', 'PAGE')
  try {
    await assert.rejects(
      () => syncAccount(fixture.account.id, {
        mode: 'INCREMENTAL',
        now: NOW,
        env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' },
        collector: {
          id: 'failing',
          providerKey: 'LINKEDIN_PAGE',
          async collect() {
            throw new Error('Provider error Bearer super-secret-token enc:v1:iv:cipher:tag')
          },
        },
      }),
    )
    const failedRun = await fixture.prisma.analyticsSyncRun.findFirst({
      where: { socialAccountId: fixture.account.id }, orderBy: { startedAt: 'desc' },
    })
    assert.equal(failedRun?.status, 'FAILED')
    assert.equal(failedRun?.errorCode, 'sync_error')
    assert.ok(!String(failedRun?.errorMessage).includes('super-secret-token'))
    assert.ok(!String(failedRun?.errorMessage).includes('enc:v1:'))
    const failedState = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.equal(failedState?.lastSuccessAt, null)
    assert.ok(failedState?.lastErrorAt)
    assert.ok(!String(failedState?.lastErrorMessage).includes('super-secret-token'))

    const recovered = await syncAccount(fixture.account.id, {
      mode: 'INCREMENTAL',
      now: NOW,
      env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' },
      collector: {
        id: 'recovered',
        providerKey: 'LINKEDIN_PAGE',
        async collect() { return collectionResult() },
      },
    })
    assert.equal(recovered.status, 'success')
    const recoveredState = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.ok(recoveredState?.lastSuccessAt)
    assert.equal(recoveredState?.lastErrorCode, null)
    assert.equal(recoveredState?.lastErrorMessage, null)
    const statuses = (await fixture.prisma.analyticsSyncRun.findMany({
      where: { socialAccountId: fixture.account.id }, orderBy: { startedAt: 'asc' },
    })).map(run => run.status)
    assert.deepEqual(statuses, ['FAILED', 'SUCCESS'])
  } finally {
    await cleanup(fixture.prisma, fixture.user.id)
  }
})

test('backfill pagination cursor advances and clears on completion; disabled state skips sync', { skip }, async () => {
  const { syncAccount } = await import('../lib/analytics/sync')
  const fixture = await createOwnerAccount('LINKEDIN', 'PAGE')
  try {
    const seenCursors: Array<string | null | undefined> = []
    let page = 0
    const collector = {
      id: 'paginated',
      providerKey: 'LINKEDIN_PAGE' as const,
      async collect(context: import('../lib/analytics/collectors/shared').CollectorContext) {
        seenCursors.push(context.cursor)
        page++
        return collectionResult({
          content: [],
          contentMetrics: [],
          cursorAfter: page === 1 ? 'cursor-next' : null,
        })
      },
    }
    const first = await syncAccount(fixture.account.id, {
      mode: 'BACKFILL', now: NOW, env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' }, collector,
    })
    assert.equal(first.status, 'success')
    let state = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.equal(state?.cursor, 'cursor-next')
    assert.equal(state?.backfillCompletedAt, null)
    const firstRun = await fixture.prisma.analyticsSyncRun.findUnique({ where: { id: first.runId } })
    assert.equal(firstRun?.cursorAfter, 'cursor-next')

    const second = await syncAccount(fixture.account.id, {
      mode: 'BACKFILL', now: NOW, env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' }, collector,
    })
    assert.equal(second.status, 'success')
    state = await fixture.prisma.analyticsSyncState.findUnique({ where: { socialAccountId: fixture.account.id } })
    assert.equal(state?.cursor, null)
    assert.ok(state?.backfillCompletedAt)
    assert.deepEqual(seenCursors, [null, 'cursor-next'])

    await fixture.prisma.analyticsSyncState.update({
      where: { socialAccountId: fixture.account.id },
      data: { enabled: false },
    })
    let called = false
    const disabled = await syncAccount(fixture.account.id, {
      mode: 'INCREMENTAL', now: NOW, env: { ...process.env, POSTIFY_INTERNAL_BRANDS: '' },
      collector: { ...collector, async collect() { called = true; return collectionResult() } },
    })
    assert.equal(disabled.status, 'skipped')
    assert.equal(disabled.code, 'sync_disabled')
    assert.equal(called, false)
  } finally {
    await cleanup(fixture.prisma, fixture.user.id)
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
