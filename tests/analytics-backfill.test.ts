import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import type Bull from 'bull'
import { Prisma } from '@prisma/client'
import { encryptSecret } from '../lib/secrets'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-backfill-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('backfill progress, resumable cursor chunks, cancellation and safe restart work end-to-end', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { runSyncForAccount } = await import('../lib/analytics/sync')
  const { runBackfillAction, getBackfillProgress } = await import('../lib/analytics/backfill')
  const { buildProviderActionCenter } = await import('../lib/analytics/action-center')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `backfill-owner-${suffix}@test.invalid`, name: 'Backfill Owner', emailVerified: new Date() },
  })
  try {
    const brand = await prisma.brand.create({ data: { key: `bf-${suffix}`, name: 'Backfill Brand', ownerId: owner.id } })
    const urnNumber = suffix.replace(/\D/g, '').slice(-10) || '1234567890'
    const account = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: urnNumber, pageId: `urn:li:organization:${urnNumber}`, name: 'Backfill LinkedIn Page',
        accessToken: encryptSecret('backfill-token'),
        scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
        tokenExpiry: new Date('2099-01-01T00:00:00Z'), isActive: true,
      },
    })
    const accountLike = {
      id: account.id, userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE',
      externalId: account.externalId, pageId: account.pageId, name: account.name,
      accessToken: account.accessToken, scopes: account.scopes, isActive: true,
      tokenExpiry: account.tokenExpiry, brandId: account.brandId,
    }
    let calls = 0
    const fakeCollector = {
      id: 'fake-backfill',
      providerKey: 'LINKEDIN_PAGE' as const,
      async collect(context: { mode: string; cursor?: string | null; window: { startDate: string; endDate: string } }) {
        calls++
        const continuation = context.cursor !== 'chunk-2'
        return {
          accountSnapshots: [{
            metricKey: 'FOLLOWERS', providerMetric: 'fake:followers', value: 100 + calls, unit: 'count',
            isEstimated: false, source: 'PROVIDER' as const, snapshotDate: context.window.endDate,
          }],
          dailyMetrics: [{
            metricKey: 'IMPRESSIONS', providerMetric: 'fake:impressions', value: 10 * calls, unit: 'count',
            isEstimated: false, source: 'PROVIDER' as const, metricDate: '2026-12-20',
          }],
          content: [{
            providerContentId: `urn:li:share:${calls}`,
            providerUrl: `https://www.linkedin.com/feed/update/urn:li:share:${calls}`,
            caption: `Historical post ${calls}`, mediaType: 'text', publishedAt: '2026-12-01T10:00:00Z',
            source: 'HISTORICAL' as const,
          }],
          contentMetrics: [{
            providerContentId: `urn:li:share:${calls}`, metricKey: 'LIKES', providerMetric: 'fake:like',
            value: 5, unit: 'count', isEstimated: false, source: 'PROVIDER' as const,
            snapshotDate: context.window.endDate,
          }],
          cursorAfter: continuation ? 'chunk-2' : null,
          httpRequests: 1,
          metadata: { fake: true },
        }
      },
    }
    const env = { ANALYTICS_BACKFILL_DAYS: '90' }
    // First chunk persists partial progress and cursor.
    const first = await runSyncForAccount(accountLike, {
      mode: 'BACKFILL', windowStart: '2026-12-01', windowEnd: '2026-12-22',
      collector: fakeCollector, env, now: new Date('2026-12-22T10:00:00Z'),
    })
    assert.equal(first.status, 'success')
    assert.equal(first.cursorAfter, 'chunk-2')
    assert.equal(first.backfillComplete, false)
    let state = await prisma.analyticsSyncState.findUniqueOrThrow({ where: { socialAccountId: account.id } })
    assert.equal(state.backfillStatus, 'PARTIAL')
    assert.equal(state.cursor, 'chunk-2')
    assert.equal(state.backfillWindowStart?.toISOString().slice(0, 10), '2026-12-01')

    // Second chunk resumes from stored cursor and completes safely; upserts are idempotent.
    const resumeRun = await runSyncForAccount(accountLike, {
      mode: 'BACKFILL', windowStart: '2026-12-01', windowEnd: '2026-12-22',
      collector: fakeCollector, env, now: new Date('2026-12-22T11:00:00Z'),
    })
    assert.equal(resumeRun.status, 'success')
    assert.equal(resumeRun.backfillComplete, true)
    state = await prisma.analyticsSyncState.findUniqueOrThrow({ where: { socialAccountId: account.id } })
    assert.equal(state.backfillStatus, 'COMPLETED')
    assert.equal(state.cursor, null)
    assert.ok(state.backfillCompletedAt)
    // Repeating should not duplicate content rows.
    const contentCount = await prisma.analyticsContent.count({ where: { socialAccountId: account.id } })
    assert.equal(contentCount, 2)

    // Action helper: start/resume/cancel + queue jobs using an injected fake queue.
    const jobs: Array<{ name: string; data: Record<string, unknown>; opts: Record<string, unknown> }> = []
    const fakeQueue = {
      add: async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
        jobs.push({ name, data, opts })
        return { id: `${name}-${jobs.length}` }
      },
    } as unknown as Bull.Queue
    const started = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'start', accountId: account.id,
      env, now: new Date('2026-12-22T12:00:00Z'), queue: fakeQueue,
    })
    assert.equal(started.queued.length, 1)
    assert.equal(started.queued[0].windowStart, '2026-09-24')
    assert.equal(jobs.length, 1)
    assert.equal(jobs[0].data.mode, 'BACKFILL')
    state = await prisma.analyticsSyncState.findUniqueOrThrow({ where: { socialAccountId: account.id } })
    assert.equal(state.backfillStatus, 'QUEUED')
    assert.equal(state.cursor, null, 'explicit start resets cursor safely')

    // Cancellation skips queued/running work and preserves cursor for resume.
    await prisma.analyticsSyncState.update({ where: { socialAccountId: account.id }, data: { cursor: 'chunk-2', backfillStatus: 'RUNNING' } })
    const cancel = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'cancel', accountId: account.id,
      env, now: new Date('2026-12-22T12:05:00Z'), queue: fakeQueue,
    })
    assert.equal(cancel.cancelled.length, 1)
    assert.equal(cancel.cancelled[0].backfillStatus, 'CANCELLING')
    const cancelledRun = await runSyncForAccount(accountLike, {
      mode: 'BACKFILL', collector: fakeCollector, env, now: new Date('2026-12-22T12:06:00Z'),
    })
    assert.equal(cancelledRun.status, 'skipped')
    assert.equal(cancelledRun.code, 'backfill_cancelled')
    state = await prisma.analyticsSyncState.findUniqueOrThrow({ where: { socialAccountId: account.id } })
    assert.equal(state.backfillStatus, 'CANCELLED')
    assert.equal(state.cursor, 'chunk-2')

    const resumed = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'resume', accountId: account.id,
      from: '2026-11-01', to: '2026-12-22', env, now: new Date('2026-12-22T12:10:00Z'), queue: fakeQueue,
    })
    assert.equal(resumed.queued.length, 1)
    state = await prisma.analyticsSyncState.findUniqueOrThrow({ where: { socialAccountId: account.id } })
    assert.equal(state.backfillStatus, 'QUEUED')
    assert.equal(state.backfillCancelRequestedAt, null)
    assert.equal(state.cursor, 'chunk-2', 'resume keeps the cursor')
    assert.equal(state.backfillWindowStart?.toISOString().slice(0, 10), '2026-11-01')

    // Progress reports counts/dates/retention and excludes blocked accounts from start.
    const progress = await getBackfillProgress({ id: owner.id, email: owner.email }, { accountId: account.id }, new Date('2026-12-22T12:11:00Z'))
    assert.equal(progress.items.length, 1)
    const item = progress.items[0]
    assert.ok(item.postsDiscovered >= 2)
    assert.ok(item.postsImported >= 2)
    assert.ok(item.metricsRetrieved >= 4)
    assert.ok(item.earliestContentDate)
    assert.equal(item.eligible, true)
    assert.equal(item.retentionDays, 365)
    assert.match(item.retentionNote, /12 months/i)
    assert.equal(item.backfillStatus, 'QUEUED')
    assert.equal(item.canCancel, true)
    assert.equal(progress.summary.inProgress, 1)
    assert.equal(progress.summary.partial, 0)

    // A terminal PARTIAL backfill (provider warnings, no cursor) is complete,
    // not in progress or cancellable, and resume skips it instead of re-running.
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: { cursor: Prisma.DbNull, backfillStatus: 'PARTIAL', backfillCompletedAt: new Date('2026-12-22T12:11:30Z') },
    })
    const terminalProgress = await getBackfillProgress({ id: owner.id, email: owner.email }, { accountId: account.id }, new Date('2026-12-22T12:11:45Z'))
    assert.equal(terminalProgress.summary.inProgress, 0)
    assert.equal(terminalProgress.summary.partial, 1)
    assert.equal(terminalProgress.items[0].canCancel, false)
    assert.equal(terminalProgress.items[0].canResume, false)
    const jobsBeforeResume = jobs.length
    const resumeTerminal = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'resume', accountId: account.id,
      env, now: new Date('2026-12-22T12:11:50Z'), queue: fakeQueue,
    })
    assert.equal(resumeTerminal.queued.length, 0)
    assert.equal(resumeTerminal.skipped[0].code, 'backfill_completed_with_warnings')
    assert.equal(jobs.length, jobsBeforeResume, 'resume of terminal partial does not queue a job')

    // A completed backfill is also skipped by resume (only incomplete accounts resume).
    await prisma.analyticsSyncState.update({
      where: { socialAccountId: account.id },
      data: { cursor: Prisma.DbNull, backfillStatus: 'COMPLETED', backfillCompletedAt: new Date('2026-12-22T12:11:55Z') },
    })
    const resumeCompleted = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'resume', accountId: account.id,
      env, now: new Date('2026-12-22T12:11:58Z'), queue: fakeQueue,
    })
    assert.equal(resumeCompleted.queued.length, 0)
    assert.equal(resumeCompleted.skipped[0].code, 'backfill_not_incomplete')
    assert.equal(jobs.length, jobsBeforeResume, 'resume of completed backfill does not queue a job')

    // Blocked providers are skipped by start without queueing or network calls.
    const blockedAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brand.id, platform: 'INSTAGRAM', accountType: 'PERSONAL',
        externalId: `ig-blocked-${suffix}`, name: 'Blocked Instagram', accessToken: encryptSecret('token'),
        scopes: ['instagram_basic', 'instagram_content_publish'], tokenExpiry: new Date('2099-01-01T00:00:00Z'), isActive: true,
      },
    })
    const blockedResult = await runBackfillAction({
      owner: { id: owner.id, email: owner.email }, action: 'start', accountId: blockedAccount.id,
      env, now: new Date('2026-12-22T12:12:00Z'), queue: fakeQueue,
    })
    assert.equal(blockedResult.queued.length, 0)
    assert.equal(blockedResult.skipped.length, 1)
    assert.match(blockedResult.skipped[0].code, /^missing_scope:/)

    // Provider action center aggregates actual account capabilities without secrets.
    const actionCenter = await buildProviderActionCenter({ id: owner.id, email: owner.email }, env)
    assert.equal(actionCenter.providers.length, 12)
    const linkedInPage = actionCenter.providers.find(provider => provider.providerKey === 'LINKEDIN_PAGE')!
    assert.equal(linkedInPage.connectedAccounts, 1)
    assert.equal(linkedInPage.accountsAvailable, 1)
    assert.equal(linkedInPage.analyticsStatus, 'available')
    const instagram = actionCenter.providers.find(provider => provider.providerKey === 'INSTAGRAM')!
    assert.equal(instagram.analyticsStatus, 'needs_scope')
    assert.equal(instagram.reconnectRequired, true)
    assert.ok(instagram.missingScopes.includes('instagram_manage_insights'))
    const facebook = actionCenter.providers.find(provider => provider.providerKey === 'FACEBOOK_PAGE')!
    assert.equal(facebook.analyticsStatus, 'paused_policy')
    assert.equal(facebook.publishingStatus, 'paused_policy')
    assert.match(facebook.nextAction, /paused/i)
    const twitter = actionCenter.providers.find(provider => provider.providerKey === 'TWITTER')!
    assert.equal(twitter.analyticsStatus, 'paid_not_approved')
    assert.match(twitter.nextAction, /paid/i)
    const serialized = JSON.stringify(actionCenter)
    assert.ok(!serialized.includes('backfill-token'))
    assert.ok(!serialized.includes('encrypted-placeholder'))
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
