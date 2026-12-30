import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getIntelligenceConfig } from '../lib/analytics/intelligence/config'
import { buildScoreBreakdown, evidenceHashForOpportunity, priorityFromScore } from '../lib/analytics/intelligence/scoring'
import {
  classifyContent,
  contentCanonicalUrl,
  detectTimeSensitivity,
  normalizeUrlForCanonical,
  sanitizeForAi,
} from '../lib/analytics/intelligence/text'
import {
  analyzeAnomalies,
  analyzeGrowth,
  analyzeRepurposing,
  analyzeTimeFormat,
  analyzeTopics,
  type DailyMetricRow,
  type FollowerSeriesRow,
  type FlowTotalRow,
  type PublishingDailyRow,
} from '../lib/analytics/intelligence/analysis'
import { activeOpportunity, mergeReviewStates, type ReviewStateRecord } from '../lib/analytics/intelligence/opportunities'
import { enrichIntelligenceWithAi, isBlockedPaidAiEndpoint, type AiCacheAdapter, type AiRequestPacket } from '../lib/analytics/intelligence/ai'
import type {
  AccountRecord,
  ContentRecord,
  IntelligencePeriod,
  Opportunity,
} from '../lib/analytics/intelligence/types'

const NOW = new Date('2026-12-30T12:00:00.000Z')
const PERIOD: IntelligencePeriod = {
  from: '2026-12-01',
  to: '2026-12-29',
  days: 29,
  previous: { from: '2026-11-02', to: '2026-11-30', days: 29 },
  timezone: 'UTC',
}

function account(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: 'acct-1',
    name: 'Primary LinkedIn',
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    handle: 'primary',
    brandId: 'brand-1',
    brandKey: 'alpha',
    brandName: 'Alpha',
    isActive: true,
    capabilityStatus: 'available',
    capabilityCode: 'available',
    capabilityReason: 'Available',
    missingScopes: [],
    syncEnabled: true,
    lastAttemptAt: '2026-12-30T06:00:00.000Z',
    lastSuccessAt: '2026-12-30T06:00:00.000Z',
    lastErrorCode: null,
    lastErrorAt: null,
    isStale: false,
    staleAfterHours: 36,
    ...overrides,
  }
}

function content(id: string, overrides: Partial<ContentRecord> = {}): ContentRecord {
  return {
    id,
    accountId: 'acct-1',
    accountName: 'Primary LinkedIn',
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    brandId: 'brand-1',
    brandKey: 'alpha',
    brandName: 'Alpha',
    providerContentId: `provider-${id}`,
    providerUrl: `https://www.linkedin.com/feed/update/${id}`,
    caption: `Caption for ${id}`,
    mediaType: 'image',
    publishedAt: '2026-06-01T09:00:00.000Z',
    source: 'HISTORICAL',
    postTargetId: null,
    postId: null,
    postStatus: null,
    postUrl: null,
    metrics: { ENGAGEMENTS: 100, IMPRESSIONS: 1000 },
    metricCount: 2,
    snapshotDate: '2026-12-29',
    ...overrides,
  }
}

test('intelligence scoring excludes missing components and never treats them as zero', () => {
  const config = getIntelligenceConfig({})
  assert.deepEqual(config.weights, { engagement: 0.30, relevance: 0.25, freshness: 0.15, distribution: 0.15, confidence: 0.15 })

  const breakdown = buildScoreBreakdown({
    inputs: {
      engagement: { score: 0.8, reason: 'x' },
      relevance: { score: null, reason: 'missing' },
      freshness: { score: null, reason: 'missing' },
      distribution: { score: null, reason: 'missing' },
      confidence: { score: 0.7, reason: 'x' },
    },
    weights: config.weights,
    minAvailableComponents: 2,
    minConfidence: 0.35,
  })
  assert.equal(breakdown.sufficientEvidence, true)
  assert.deepEqual(breakdown.missingComponents, ['relevance', 'freshness', 'distribution'])
  // (0.30*0.8 + 0.15*0.7) / (0.30 + 0.15) = 0.7667 — not diluted by zeroed components.
  assert.ok(Math.abs((breakdown.score ?? 0) - 0.767) < 0.002)

  const gated = buildScoreBreakdown({
    inputs: {
      engagement: { score: 0.8, reason: 'x' },
      relevance: { score: null, reason: 'missing' },
      freshness: { score: null, reason: 'missing' },
      distribution: { score: null, reason: 'missing' },
      confidence: { score: 0.7, reason: 'x' },
    },
    weights: config.weights,
    minAvailableComponents: 3,
    minConfidence: 0.35,
  })
  assert.equal(gated.sufficientEvidence, false)
  assert.equal(gated.score, null)
  assert.equal(gated.gateReason, 'insufficient_components:2/3')

  const lowConfidence = buildScoreBreakdown({
    inputs: {
      engagement: { score: 0.9, reason: 'x' },
      relevance: { score: 0.9, reason: 'x' },
      freshness: { score: 0.9, reason: 'x' },
      distribution: { score: 0.9, reason: 'x' },
      confidence: { score: 0.2, reason: 'x' },
    },
    weights: config.weights,
    minAvailableComponents: 2,
    minConfidence: 0.35,
  })
  assert.equal(lowConfidence.sufficientEvidence, false)
  assert.equal(lowConfidence.score, null)
  assert.match(lowConfidence.gateReason ?? '', /confidence_below_gate/)

  assert.equal(priorityFromScore(null, 0.9), 'insufficient_evidence')
  assert.equal(priorityFromScore(0.9, 0.4), 'medium')
  assert.equal(priorityFromScore(0.9, 0.8), 'critical')

  const weights = getIntelligenceConfig({ ANALYTICS_INTELLIGENCE_SCORING_WEIGHTS: JSON.stringify({ engagement: 50, relevance: 25, freshness: 10, distribution: 10, confidence: 5 }) })
  assert.equal(weights.weightSource, 'env')
  assert.ok(Math.abs(weights.weights.engagement - 0.5) < 0.0001)
})

test('canonical URL identity strips UTM/tracking params, fragments and trailing slashes', () => {
  assert.equal(normalizeUrlForCanonical('https://WWW.Example.com/post/?utm_source=x&utm_campaign=y#top'), 'example.com/post')
  assert.equal(normalizeUrlForCanonical('https://example.com/post?b=2&a=1&fbclid=abc'), 'example.com/post?a=1&b=2')
  const identity = contentCanonicalUrl({
    caption: 'Read our analysis https://example.com/articles/growth?utm_source=linkedin',
    providerUrl: 'https://www.linkedin.com/feed/update/123',
  })
  assert.equal(identity.canonicalUrl, 'example.com/articles/growth')
  assert.match(identity.rawUrl ?? '', /articles\/growth/)
  const duplicate = contentCanonicalUrl({
    caption: 'Different framing https://www.example.com/articles/growth/?utm_medium=social#section',
    providerUrl: 'https://x.com/brand/status/456',
  })
  assert.equal(duplicate.canonicalUrl, identity.canonicalUrl)
})

test('time sensitivity detects deadline/relative/expired wording and ignores evergreen captions', () => {
  const evergreen = detectTimeSensitivity('A practical guide to sustainable property investment', NOW)
  assert.equal(evergreen.flagged, false)
  const live = detectTimeSensitivity('Webinar starts tomorrow — register by Friday', NOW)
  assert.equal(live.flagged, true)
  assert.equal(live.expired, false)
  const expired = detectTimeSensitivity('Deadline: 2025-11-30 for applications', NOW)
  assert.equal(expired.flagged, true)
  assert.equal(expired.expired, true)
})

test('repurposing dedupes canonical URL variants, enforces cooldown and flags time-sensitive content', () => {
  const config = getIntelligenceConfig({ ANALYTICS_INTELLIGENCE_COOLDOWN_DAYS: '90' })
  const contentItems = [
    content('hit', {
      caption: 'Deep dive https://example.com/guide?utm_source=a',
      metrics: { ENGAGEMENTS: 500, IMPRESSIONS: 5000 },
      publishedAt: '2026-06-01T09:00:00.000Z',
      snapshotDate: '2026-12-29',
    }),
    content('variant', {
      caption: 'Same guide, another framing https://www.example.com/guide/?utm_source=b#top',
      metrics: { ENGAGEMENTS: 120, IMPRESSIONS: 1200 },
      publishedAt: '2026-06-02T09:00:00.000Z',
      snapshotDate: '2026-12-28',
    }),
    content('mid', { metrics: { ENGAGEMENTS: 90, IMPRESSIONS: 900 }, publishedAt: '2026-06-03T09:00:00.000Z' }),
    content('low', { metrics: { ENGAGEMENTS: 80, IMPRESSIONS: 800 }, publishedAt: '2026-06-04T09:00:00.000Z' }),
    content('dated', {
      caption: 'Limited time offer ends soon — register by 2025-12-01',
      metrics: { ENGAGEMENTS: 900, IMPRESSIONS: 9000 },
      publishedAt: '2026-06-05T09:00:00.000Z',
    }),
    content('nometrics', {
      caption: 'No provider metrics https://example.com/new-item',
      metrics: {},
      metricCount: 0,
      snapshotDate: null,
    }),
  ]
  const analysis = analyzeRepurposing({
    content: contentItems,
    accounts: [account()],
    brandMeta: new Map([['brand-1', { id: 'brand-1', key: 'alpha', name: 'Alpha', defaultHashtags: ['#alpha'] }]]),
    now: NOW,
    period: PERIOD,
    config,
  })
  const hit = analysis.candidates.find(item => item.contentId === 'hit')
  assert.ok(hit)
  assert.equal(hit?.canonicalUrl, 'example.com/guide')
  assert.equal(hit?.performance.highPerformer, true)
  assert.equal(hit?.eligible, true)
  assert.equal(hit?.evergreen, true)
  assert.equal(hit?.priorDistribution.occurrences, 2)
  assert.equal(analysis.duplicateGroups.length, 1)
  assert.equal(analysis.duplicateGroups[0].count, 2)

  const dated = analysis.candidates.find(item => item.contentId === 'dated')
  assert.equal(dated?.timeSensitive.expired, true)
  assert.equal(dated?.eligible, false)
  assert.equal(dated?.ineligibleReason, 'expired_time_sensitive_content')
  assert.ok(analysis.timeSensitiveWarnings.some(warning => warning.contentId === 'dated' && warning.expired))

  const noMetrics = analysis.candidates.find(item => item.contentId === 'nometrics')
  assert.equal(noMetrics?.eligible, false)
  assert.equal(noMetrics?.ineligibleReason, 'missing_metrics')

  // Fresh distribution inside cooldown is ineligible even when high-performing.
  const recent = analyzeRepurposing({
    content: [
      ...contentItems.slice(0, 4).map(item => ({ ...item, publishedAt: '2026-12-20T09:00:00.000Z' })),
    ],
    accounts: [account()],
    brandMeta: new Map(),
    now: NOW,
    period: PERIOD,
    config,
  })
  const recentHit = recent.candidates.find(item => item.contentId === 'hit')
  assert.equal(recentHit?.cooldown.eligible, false)
  assert.equal(recentHit?.ineligibleReason, 'within_cooldown')
})

test('topic classifier is deterministic and cached-key stable; topics compute coverage and frequency', () => {
  const first = classifyContent({
    caption: 'We are hiring engineers! Join our careers webinar #jobs #recruitment',
    providerUrl: 'https://example.com/careers/hiring',
    mediaType: 'image',
  })
  const second = classifyContent({
    caption: 'We are hiring engineers! Join our careers webinar #jobs #recruitment',
    providerUrl: 'https://example.com/careers/hiring',
    mediaType: 'image',
  })
  assert.deepEqual(first, second)
  assert.ok(first.tags.some(tag => tag.key === 'taxonomy:careers_hiring'))
  assert.ok(first.hashtags.includes('jobs'))
  assert.ok(first.primaryTopic)

  const config = getIntelligenceConfig({ ANALYTICS_INTELLIGENCE_MIN_SAMPLE: '2' })
  const items = [
    content('t1', { caption: 'Hiring engineers and recruitment event #jobs', metrics: { ENGAGEMENTS: 100 } }),
    content('t2', { caption: 'Career tips for recruitment interviews #jobs', metrics: { ENGAGEMENTS: 200 } }),
    content('t3', { caption: 'Product release walkthrough', metrics: { ENGAGEMENTS: 80 } }),
    content('t4', { caption: 'No metrics content', metrics: {}, metricCount: 0, snapshotDate: null }),
  ]
  const topics = analyzeTopics({
    content: items,
    brandMeta: new Map(),
    period: PERIOD,
    config,
    now: NOW,
  })
  const careers = topics.items.find(topic => topic.key === 'taxonomy:careers_hiring')
  assert.ok(careers)
  assert.equal(careers?.contentCount, 2)
  assert.equal(careers?.withMetrics, 2)
  assert.equal(careers?.totalEngagements, 300)
  assert.ok(topics.classifications.size === 4)
  assert.ok(topics.caveats.some(caveat => /not external market research/i.test(caveat)))
})

test('time/format cohorts enforce minimum sample and metric coverage; below-threshold cohorts are ineligible', () => {
  const config = getIntelligenceConfig({ ANALYTICS_INTELLIGENCE_MIN_SAMPLE: '4', ANALYTICS_INTELLIGENCE_MIN_COVERAGE_PERCENT: '60' })
  const mondayItems = Array.from({ length: 4 }, (_, index) => content(`mon-${index}`, {
    publishedAt: '2026-12-07T09:00:00.000Z', // Monday 09:00 UTC
    mediaType: 'image',
    metrics: { ENGAGEMENTS: 100 + index * 10, IMPRESSIONS: 1000 },
  }))
  const sparse = content('sparse', {
    publishedAt: '2026-12-08T09:00:00.000Z',
    mediaType: 'video',
    metrics: {},
    metricCount: 0,
    snapshotDate: null,
  })
  const analysis = analyzeTimeFormat({
    content: [...mondayItems, sparse],
    accounts: [account()],
    period: PERIOD,
    config,
    contentWindowBounded: false,
  })
  const monday = analysis.dayOfWeek.find(cohort => cohort.label === 'Monday')
  assert.equal(monday?.sampleSize, 4)
  assert.equal(monday?.eligible, true)
  const tuesday = analysis.dayOfWeek.find(cohort => cohort.label === 'Tuesday')
  assert.equal(tuesday?.eligible, false)
  assert.match(tuesday?.ineligibleReason ?? '', /insufficient_sample|insufficient_metric_coverage/)
  const imageFormat = analysis.formats.find(cohort => cohort.key === 'image')
  assert.equal(imageFormat?.eligible, true)
  const videoFormat = analysis.formats.find(cohort => cohort.key === 'video')
  assert.equal(videoFormat?.eligible, false)
  assert.equal(analysis.timezone, 'UTC')
  assert.ok(analysis.caveats.some(caveat => /descriptive associations/i.test(caveat)))
})

test('growth comparisons require equal account and day coverage and guard denominators', () => {
  const config = getIntelligenceConfig({ ANALYTICS_INTELLIGENCE_GROWTH_MIN_BASELINE: '20' })
  const accounts = [
    account({ id: 'a1', name: 'A1' }),
    account({ id: 'a2', name: 'A2' }),
  ]
  const current: FlowTotalRow[] = [
    { accountId: 'a1', metricKey: 'IMPRESSIONS', value: 1200, days: 29 },
    { accountId: 'a2', metricKey: 'IMPRESSIONS', value: 800, days: 29 },
  ]
  const previous: FlowTotalRow[] = [
    { accountId: 'a1', metricKey: 'IMPRESSIONS', value: 1000, days: 29 },
    { accountId: 'a2', metricKey: 'IMPRESSIONS', value: 1000, days: 29 },
  ]
  const growth = analyzeGrowth({
    accounts,
    currentFlow: current,
    previousFlow: previous,
    followers: new Map(),
    publishingCurrent: new Map([['a1', 4], ['a2', 2]]),
    publishingPrevious: new Map([['a1', 4], ['a2', 2]]),
    period: PERIOD,
    config,
  })
  const portfolioImpressions = growth.observations.find(item => item.scope === 'portfolio' && item.metricKey === 'IMPRESSIONS')
  assert.equal(portfolioImpressions?.comparable, true)
  assert.equal(portfolioImpressions?.delta, 0)
  assert.equal(portfolioImpressions?.material, false)

  // Drop a2 from previous coverage -> coverage mismatch withholds comparison.
  const mismatched = analyzeGrowth({
    accounts,
    currentFlow: current,
    previousFlow: [previous[0]],
    followers: new Map(),
    publishingCurrent: new Map(),
    publishingPrevious: new Map(),
    period: PERIOD,
    config,
  })
  const mismatch = mismatched.observations.find(item => item.scope === 'portfolio' && item.metricKey === 'IMPRESSIONS')
  assert.equal(mismatch?.comparable, false)
  assert.equal(mismatch?.comparisonReason, 'coverage_mismatch')
  assert.equal(mismatch?.delta, null)

  // Insignificant denominator withholds percentage/material claims.
  const tiny = analyzeGrowth({
    accounts: [accounts[0]],
    currentFlow: [{ accountId: 'a1', metricKey: 'IMPRESSIONS', value: 15, days: 29 }],
    previousFlow: [{ accountId: 'a1', metricKey: 'IMPRESSIONS', value: 5, days: 29 }],
    followers: new Map(),
    publishingCurrent: new Map(),
    publishingPrevious: new Map(),
    period: PERIOD,
    config,
  })
  const tinyObs = tiny.observations.find(item => item.scope === 'account' && item.metricKey === 'IMPRESSIONS')
  assert.equal(tinyObs?.comparable, true)
  assert.equal(tinyObs?.deltaPct, null)
  assert.equal(tinyObs?.material, false)
  assert.ok(tinyObs?.caveats.some(caveat => /insignificant denominator/i.test(caveat)))
})

test('anomaly detector requires robust thresholds/min samples and suppresses stale or incomplete sources', () => {
  const config = getIntelligenceConfig({})
  const baselineStart = new Date('2026-11-24T00:00:00.000Z')
  const daily: DailyMetricRow[] = []
  const followers: FollowerSeriesRow[] = []
  const publishing: PublishingDailyRow[] = []
  for (let i = 0; i < 28; i++) {
    const date = new Date(baselineStart.getTime() + i * 86_400_000).toISOString().slice(0, 10)
    daily.push({ accountId: 'acct-ok', metricKey: 'IMPRESSIONS', date, value: 100 })
  }
  for (let i = 28; i < 35; i++) {
    const date = new Date(baselineStart.getTime() + i * 86_400_000).toISOString().slice(0, 10)
    daily.push({ accountId: 'acct-ok', metricKey: 'IMPRESSIONS', date, value: 400 })
  }
  daily.push({ accountId: 'acct-stale', metricKey: 'IMPRESSIONS', date: '2026-12-01', value: 5 })

  const live = analyzeAnomalies({
    accounts: [account({ id: 'acct-ok', name: 'OK Account' })],
    daily,
    followers,
    publishingDaily: publishing,
    content: [],
    period: PERIOD,
    config,
    now: NOW,
  })
  assert.ok(live.items.some(item => item.type === 'impression_anomaly' && item.direction === 'spike'))
  assert.ok(live.thresholds.robustZ >= 3)

  // Stale account metrics are suppressed, not presented as active spikes.
  const staleDaily = daily.filter(row => row.accountId === 'acct-ok')
  const stale = analyzeAnomalies({
    accounts: [account({ id: 'acct-ok', name: 'OK Account', isStale: true, lastSuccessAt: '2026-11-20T00:00:00.000Z' })],
    daily: staleDaily,
    followers,
    publishingDaily: publishing,
    content: [],
    period: PERIOD,
    config,
    now: NOW,
  })
  assert.ok(stale.items.some(item => item.type === 'sync_staleness'))
  assert.equal(stale.items.some(item => item.type === 'impression_anomaly'), false)
  assert.ok(stale.suppressed.some(item => item.type === 'impression_anomaly' && item.suppressionReason === 'sync_stale'))

  // Permission-blocked account produces coverage gap, never metric anomaly.
  const blocked = analyzeAnomalies({
    accounts: [account({ id: 'acct-blocked', capabilityStatus: 'unavailable', capabilityCode: 'ga4_permission_blocked' })],
    daily: [],
    followers,
    publishingDaily: publishing,
    content: [],
    period: PERIOD,
    config,
    now: NOW,
  })
  assert.ok(blocked.items.some(item => item.type === 'coverage_gap'))
})

test('review lifecycle suppresses dismissed/completed unchanged evidence and resurfaces on material change', () => {
  const config = getIntelligenceConfig({})
  const base: Opportunity = {
    id: 'intel_test',
    brandId: 'brand-1',
    brandKey: 'alpha',
    brandName: 'Alpha',
    accountId: 'acct-1',
    accountName: 'Primary LinkedIn',
    platform: 'LINKEDIN',
    originalContent: null,
    opportunityType: 'REPURPOSE_HIGH_PERFORMER',
    title: 'Test opportunity',
    summary: 'Summary',
    action: 'Action',
    supportingMetrics: [],
    evidencePeriod: '2026-12-01..2026-12-29',
    confidence: 0.7,
    priority: 'high',
    score: 0.7,
    scoreBreakdown: buildScoreBreakdown({
      inputs: {
        engagement: { score: 0.7, reason: 'x' },
        relevance: { score: 0.7, reason: 'x' },
        freshness: { score: null, reason: 'missing' },
        distribution: { score: null, reason: 'missing' },
        confidence: { score: 0.7, reason: 'x' },
      },
      weights: config.weights,
      minAvailableComponents: 2,
      minConfidence: 0.35,
    }),
    limitations: [],
    generatedAt: NOW.toISOString(),
    expiresAt: '2027-01-13T00:00:00.000Z',
    reviewDate: '2027-01-06T00:00:00.000Z',
    evidenceHash: 'hash-v1',
    evidence: { supportingMetrics: [], evidencePeriod: '2026-12-01..2026-12-29', dataOrigin: 'production', providerLimitations: [] },
    status: 'NEW',
    previousStatus: null,
    suppressed: false,
    suppressedReason: null,
    resurfaced: false,
    reviewedAt: null,
    completedAt: null,
    reviewNote: null,
    linkedContentId: null,
  }
  const dismissed: ReviewStateRecord = {
    recommendationId: base.id,
    status: 'DISMISSED',
    evidenceHash: 'hash-v1',
    reviewedAt: NOW.toISOString(),
    completedAt: null,
  }
  const unchanged = mergeReviewStates({ opportunities: [base], states: new Map([[base.id, dismissed]]), config, now: NOW })
  assert.equal(unchanged.opportunities[0].suppressed, true)
  assert.equal(unchanged.opportunities[0].suppressedReason, 'dismissed_unchanged_evidence')
  assert.equal(activeOpportunity(unchanged.opportunities[0]), false)
  assert.equal(unchanged.suppressedCount, 1)

  const changed = mergeReviewStates({
    opportunities: [{ ...base, evidenceHash: 'hash-v2' }],
    states: new Map([[base.id, dismissed]]),
    config,
    now: NOW,
  })
  assert.equal(changed.opportunities[0].status, 'NEW')
  assert.equal(changed.opportunities[0].resurfaced, true)
  assert.equal(changed.opportunities[0].suppressed, false)

  const completed: ReviewStateRecord = {
    recommendationId: base.id,
    status: 'COMPLETED',
    evidenceHash: 'hash-v1',
    reviewedAt: NOW.toISOString(),
    completedAt: NOW.toISOString(),
  }
  const completedRecent = mergeReviewStates({ opportunities: [base], states: new Map([[base.id, completed]]), config, now: NOW })
  assert.equal(completedRecent.opportunities[0].suppressed, true)
  assert.equal(completedRecent.opportunities[0].suppressedReason, 'recently_completed_unchanged_evidence')

  const accepted: ReviewStateRecord = { ...completed, status: 'ACCEPTED' }
  const acceptedResult = mergeReviewStates({ opportunities: [base], states: new Map([[base.id, accepted]]), config, now: NOW })
  assert.equal(acceptedResult.opportunities[0].status, 'ACCEPTED')
  assert.equal(activeOpportunity(acceptedResult.opportunities[0]), true)
})

function aiPacket(): AiRequestPacket {
  return {
    dataOrigin: 'production',
    brandNames: ['Alpha'],
    counts: { activeOpportunities: 1, highPriority: 1, repurposing: 1, anomalies: 0, growth: 0 },
    opportunities: [{
      recommendationId: 'intel_abc',
      type: 'REPURPOSE_HIGH_PERFORMER',
      title: 'Repurpose post',
      summary: 'Engagements 500 vs median 100',
      action: 'Review manually',
      priority: 'high',
      confidence: 0.7,
      evidencePeriod: '2026-12-01..2026-12-29',
      metrics: [{ key: 'ENGAGEMENTS', value: 500 }, { key: 'cohort_median_engagements', value: 100 }],
      limitations: ['Descriptive only'],
      excerpt: 'Contact ops@example.com or @brand via https://example.com/x?utm_source=a for details',
    }],
  }
}

function memoryCache(): AiCacheAdapter & { store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    async get(key) { return store.get(key) ?? null },
    async set(key, value) { store.set(key, value) },
  }
}

const AI_ENV = {
  ANALYTICS_INTELLIGENCE_AI_ENABLED: 'true',
  ANALYTICS_INTELLIGENCE_AI_PROVIDER: 'opencode-free',
  ANALYTICS_INTELLIGENCE_AI_ENDPOINT: 'http://127.0.0.1:9999/v1/chat/completions',
  ANALYTICS_INTELLIGENCE_AI_MODEL: 'free-model',
  ANALYTICS_INTELLIGENCE_AI_RETRIES: '0',
}

test('FREE_ONLY AI is disabled by default, enforces allowlist/paid-host blocks, validates output and caches by evidence hash', async () => {
  const deterministic = 'Deterministic summary.'
  const disabledConfig = getIntelligenceConfig({})
  const disabled = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config: disabledConfig,
    env: {},
    deterministicSummary: deterministic,
  })
  assert.equal(disabled.status, 'disabled_deterministic_fallback')
  assert.equal(disabled.used, false)
  assert.equal(disabled.deterministicAuthoritative, true)
  assert.equal(disabled.executiveSummary, deterministic)
  assert.equal(disabled.estimatedCostUsd, 0)

  assert.equal(isBlockedPaidAiEndpoint('https://api.openai.com/v1/chat/completions'), true)
  assert.equal(isBlockedPaidAiEndpoint('https://api.anthropic.com/v1/messages'), true)
  assert.equal(isBlockedPaidAiEndpoint('http://127.0.0.1:9999/v1/chat'), false)

  const paidEnv = {
    ...AI_ENV,
    ANALYTICS_INTELLIGENCE_AI_ENDPOINT: 'https://api.openai.com/v1/chat/completions',
  }
  let fetchCalls = 0
  const paid = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config: getIntelligenceConfig(paidEnv),
    env: paidEnv,
    deterministicSummary: deterministic,
    fetchImpl: (async () => { fetchCalls++; throw new Error('must not call paid endpoint') }) as typeof fetch,
  })
  assert.equal(paid.status, 'failed_fallback')
  assert.equal(paid.fallbackReason, 'endpoint_not_allowed')
  assert.equal(fetchCalls, 0)

  // Non-allowlisted provider is disabled even if endpoint/model set.
  const badProviderEnv = { ...AI_ENV, ANALYTICS_INTELLIGENCE_AI_PROVIDER: 'paid-provider' }
  const badProvider = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config: getIntelligenceConfig(badProviderEnv),
    env: badProviderEnv,
    deterministicSummary: deterministic,
  })
  assert.equal(badProvider.used, false)
  assert.equal(badProvider.fallbackReason, 'provider_not_in_free_allowlist')

  // Hallucinated/unsupported number output rejected.
  const config = getIntelligenceConfig(AI_ENV)
  let calls = 0
  const hallucination = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config,
    env: AI_ENV,
    deterministicSummary: deterministic,
    cache: memoryCache(),
    fetchImpl: (async () => {
      calls++
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          executiveSummary: 'Engagements jumped 987% and will increase sales.',
          opportunitySummaries: [{ recommendationId: 'intel_abc', summary: 'Repurpose this.', adaptations: [], nextActions: [] }],
        }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
  })
  assert.equal(calls, 1)
  assert.equal(hallucination.status, 'failed_fallback')
  assert.equal(hallucination.used, false)
  assert.equal(hallucination.executiveSummary, deterministic)

  // Valid output accepted, sanitized request contains no PII/URLs, cached on repeat.
  let sentBody = ''
  const validFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls++
    sentBody = String(init?.body ?? '')
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        executiveSummary: 'One active opportunity with 500 engagements vs 100 median.',
        opportunitySummaries: [{
          recommendationId: 'intel_abc',
          summary: 'High performer relative to 100 median; review for manual repurposing.',
          adaptations: ['Adapt for LinkedIn'],
          nextActions: ['Review evidence and approve manually'],
        }],
      }) } }],
      usage: { prompt_tokens: 12, completion_tokens: 18, total_tokens: 30 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const cache = memoryCache()
  const used = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config,
    env: AI_ENV,
    deterministicSummary: deterministic,
    cache,
    fetchImpl: validFetch,
  })
  assert.equal(used.status, 'used')
  assert.equal(used.used, true)
  assert.equal(used.deterministicAuthoritative, true)
  assert.equal(used.estimatedCostUsd, 0)
  assert.equal(used.tokens.total, 30)
  assert.ok(used.opportunitySummaries.intel_abc)
  assert.equal(sentBody.includes('ops@example.com'), false)
  assert.equal(sentBody.includes('@brand'), false)
  assert.equal(sentBody.includes('https://example.com/x'), false)
  assert.ok(cache.store.size === 1)
  assert.equal(sanitizeForAi('Email ops@example.com @brand https://example.com +1 555 123 4567'), 'Email [email] [handle] [link] [number]')

  const beforeCalls = calls
  const cached = await enrichIntelligenceWithAi({
    packet: aiPacket(),
    config,
    env: AI_ENV,
    deterministicSummary: deterministic,
    cache,
    fetchImpl: validFetch,
  })
  assert.equal(calls, beforeCalls)
  assert.equal(cached.status, 'cached')
  assert.equal(cached.cached, true)
  assert.equal(cached.deterministicAuthoritative, true)
})

test('evidence hashes are stable regardless of metric order and exclude generated timestamps', () => {
  const a = evidenceHashForOpportunity({
    type: 'REPURPOSE_HIGH_PERFORMER',
    brandId: 'b',
    accountId: 'a',
    contentId: 'c',
    providerContentId: 'p',
    canonicalUrl: 'example.com/x',
    supportingMetrics: [{ key: 'ENGAGEMENTS', value: 100 }, { key: 'IMPRESSIONS', value: 1000 }],
  })
  const b = evidenceHashForOpportunity({
    type: 'REPURPOSE_HIGH_PERFORMER',
    brandId: 'b',
    accountId: 'a',
    contentId: 'c',
    providerContentId: 'p',
    canonicalUrl: 'example.com/x',
    supportingMetrics: [{ key: 'IMPRESSIONS', value: 1000 }, { key: 'ENGAGEMENTS', value: 100 }],
  })
  assert.equal(a, b)
  assert.equal(a.length, 32)
})
