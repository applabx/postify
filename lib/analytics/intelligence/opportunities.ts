import type { CanonicalMetricKey } from '../metrics'
import type { IntelligenceConfig } from './config'
import { median, round } from './analysis'
import { buildScoreBreakdown, hashEvidencePayload, evidenceHashForOpportunity, priorityFromScore, priorityRank } from './scoring'
import { captionExcerpt, contentCanonicalUrl } from './text'
import type {
  AccountRecord,
  AnomalySummary,
  ContentRecord,
  EvidenceMetric,
  GrowthIntelligence,
  IntelligenceEvidence,
  IntelligencePeriod,
  IntelligenceStatus,
  Opportunity,
  OpportunityPriority,
  OpportunityType,
  RepurposingCandidate,
  TimeFormatAnalysis,
  TimeFormatCohort,
} from './types'
import type { RepurposingAnalysis, TopicsAnalysis } from './analysis'

export interface ReviewStateRecord {
  recommendationId: string
  status: IntelligenceStatus
  evidenceHash: string
  reviewedAt: string | null
  completedAt: string | null
  title?: string
  summary?: string
  action?: string
  score?: number | null
  priority?: string | null
  linkedContentId?: string | null
  expiresAt?: string | null
  reviewNote?: string | null
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function freshnessFromAgeDays(ageDays: number | null): { score: number | null; reason: string } {
  if (ageDays === null) return { score: null, reason: 'Content age unavailable (missing publication date).' }
  // Bounded decay; old evergreen evidence can still be useful via other components.
  const score = Math.max(0.15, Math.min(1, 1 - ageDays / 365))
  return { score: round(score, 3), reason: `Content age ${ageDays}d; freshness = max(0.15, 1 - age/365).` }
}

function snapshotFreshness(snapshotDate: string | null, now: Date): { score: number | null; reason: string } {
  if (!snapshotDate) return { score: null, reason: 'Metric snapshot date unavailable.' }
  const ms = Date.parse(snapshotDate)
  if (!Number.isFinite(ms)) return { score: null, reason: 'Invalid metric snapshot date.' }
  const days = Math.max(0, Math.floor((now.getTime() - ms) / (24 * 60 * 60 * 1000)))
  const score = days <= 14 ? 1 : days <= 45 ? 0.75 : days <= 90 ? 0.5 : 0.25
  return { score, reason: `Metric snapshot is ${days}d old at generation time.` }
}

function periodFreshness(period: IntelligencePeriod, now: Date): { score: number; reason: string } {
  const end = Date.parse(`${period.to}T23:59:59.000Z`)
  const days = Number.isFinite(end) ? Math.max(0, Math.floor((now.getTime() - end) / (24 * 60 * 60 * 1000))) : 0
  return {
    score: days <= 7 ? 1 : days <= 30 ? 0.75 : 0.5,
    reason: `Evidence period ends ${period.to} (${days}d before generation).`,
  }
}

function metricValue(
  key: string,
  label: string,
  value: number,
  unit: 'count' | 'ratio' | 'seconds',
  period: string,
  caveat?: string,
): EvidenceMetric {
  return { key, label, value, unit, period, ...(caveat ? { caveat } : {}) }
}

function contentSupportingMetrics(content: ContentRecord, period: string, includeBaseline?: { key: string; label: string; value: number }): EvidenceMetric[] {
  const metrics: EvidenceMetric[] = []
  const definitions: Array<[CanonicalMetricKey, string, 'count' | 'ratio' | 'seconds']> = [
    ['ENGAGEMENTS', 'Engagements', 'count'],
    ['IMPRESSIONS', 'Impressions', 'count'],
    ['LINK_CLICKS', 'Link clicks', 'count'],
    ['LIKES', 'Likes', 'count'],
    ['COMMENTS', 'Comments', 'count'],
    ['SHARES', 'Shares', 'count'],
    ['SAVES', 'Saves', 'count'],
    ['VIDEO_VIEWS', 'Video views', 'count'],
    ['CONTENT_VIEWS', 'Content views', 'count'],
  ]
  for (const [key, label, unit] of definitions) {
    const value = content.metrics[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      metrics.push(metricValue(key, label, value, unit, content.snapshotDate ?? period))
    }
  }
  if (includeBaseline) metrics.push(metricValue(includeBaseline.key, includeBaseline.label, includeBaseline.value, 'count', period))
  return metrics
}

interface OpportunityDraft {
  id?: string
  type: OpportunityType
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  accountId: string | null
  accountName: string | null
  platform: string | null
  originalContent: Opportunity['originalContent']
  title: string
  summary: string
  action: string
  supportingMetrics: EvidenceMetric[]
  evidencePeriod: string
  confidence: number
  limitations: string[]
  expiresAt: string
  reviewDate: string
  evidenceHash: string
  evidence: IntelligenceEvidence
  scoreInputs: Parameters<typeof buildScoreBreakdown>[0]['inputs']
  targetScope?: string | null
  generatedAt: string
}

export interface BuiltOpportunities {
  opportunities: Opportunity[]
  insufficientEvidenceCount: number
  scoringConfig: { weights: IntelligenceConfig['weights']; minAvailableComponents: number; minConfidence: number }
}

export function buildOpportunities(input: {
  content: ContentRecord[]
  accounts: AccountRecord[]
  period: IntelligencePeriod
  config: IntelligenceConfig
  now: Date
  dataOrigin: 'production' | 'fixture'
  repurposing: RepurposingAnalysis
  topics: TopicsAnalysis
  timeFormat: TimeFormatAnalysis
  growth: GrowthIntelligence
  anomalies: AnomalySummary
}): BuiltOpportunities {
  const { content, accounts, period, config, now, repurposing, topics, timeFormat, growth, anomalies } = input
  const drafts: OpportunityDraft[] = []
  const expiresAt = new Date(now.getTime() + config.opportunityExpiryDays * 24 * 60 * 60 * 1000).toISOString()
  const reviewDate = new Date(now.getTime() + config.reviewDateDays * 24 * 60 * 60 * 1000).toISOString()
  const providerLimitations = [
    'Provider metric definitions and coverage differ by platform; missing metrics are never treated as zero.',
    'Content metrics are latest provider lifetime snapshots, not reconstructed daily series.',
  ]
  const contentById = new Map(content.map(item => [item.id, item]))
  const accountById = new Map(accounts.map(item => [item.id, item]))

  const contentEngagements = content
    .map(item => item.metrics.ENGAGEMENTS)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const portfolioMedianEngagements = median(contentEngagements)
  const periodContent = content.filter(item => {
    if (!item.publishedAt) return false
    const date = item.publishedAt.slice(0, 10)
    return date >= period.from && date <= period.to
  })
  const periodMedianEngagements = median(
    periodContent
      .map(item => item.metrics.ENGAGEMENTS)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value)),
  )

  const pushContentOpportunity = (
    candidate: RepurposingCandidate,
    type: 'REPURPOSE_HIGH_PERFORMER' | 'EVERGREEN_REFRESH' | 'CROSS_PLATFORM_GAP',
  ) => {
    const original = contentById.get(candidate.contentId)
    if (!original) return
    const gaps = candidate.crossPlatformGaps
    const supporting = contentSupportingMetrics(original, `${period.from}..${period.to}`, candidate.performance.medianEngagements !== null
      ? { key: 'cohort_median_engagements', label: 'Brand/portfolio median engagements', value: candidate.performance.medianEngagements }
      : undefined)
    if (gaps.length > 0) supporting.push(metricValue('cross_platform_gaps', 'Mapped brand accounts/platforms without this URL', gaps.length, 'count', period.to))
    if (supporting.length === 0) return

    const ratio = candidate.performance.engagementsVsMedian
    const hasEngagements = typeof original.metrics.ENGAGEMENTS === 'number' && Number.isFinite(original.metrics.ENGAGEMENTS)
    const engagementScore = !hasEngagements
      ? null
      : ratio !== null
        ? clamp01(ratio / 2)
        : candidate.performance.highPerformer
          ? 0.65
          : 0.35
    const engagementReason = !hasEngagements
      ? 'No ENGAGEMENTS metric is available for this content; component excluded (not scored as zero).'
      : ratio !== null
        ? `Engagements are ${ratio}x the brand/portfolio median (${candidate.performance.medianEngagements ?? 'n/a'} median).`
        : candidate.performance.highPerformer
          ? 'Available engagement value meets the high-performer threshold; no median ratio available.'
          : 'Available metrics are below the high-performer threshold in the current cohort.'

    const snapshot = snapshotFreshness(candidate.snapshotDate, now)
    const contentFresh = freshnessFromAgeDays(candidate.ageDays)
    const freshnessScore = snapshot.score !== null && contentFresh.score !== null
      ? round((snapshot.score + contentFresh.score) / 2, 3)
      : snapshot.score ?? contentFresh.score
    const freshnessReason = `${contentFresh.reason} ${snapshot.reason}`.trim()

    const relevanceScore = candidate.brandRelevance.score
    const distributionScore = candidate.canonicalUrl
      ? clamp01(0.4 + (gaps.length > 0 ? Math.min(0.5, gaps.length * 0.2) : 0))
      : null
    const distributionReason = candidate.canonicalUrl
      ? gaps.length > 0
        ? `${gaps.length} mapped brand account(s)/platform(s) have not observed this canonical URL.`
        : 'Canonical article identity exists; no cross-platform gap observed in mapped brand accounts.'
      : 'No canonical URL available; distribution opportunity is unavailable.'

    const title = type === 'CROSS_PLATFORM_GAP'
      ? `Cross-platform gap: ${candidate.captionExcerpt.slice(0, 70) || candidate.providerContentId} → ${gaps.map(gap => gap.platform).join(', ')}`
      : `${type === 'EVERGREEN_REFRESH' ? 'Refresh evergreen' : 'Repurpose'} ${candidate.platform} content: ${candidate.captionExcerpt.slice(0, 80) || candidate.providerContentId}`
    const summary = type === 'CROSS_PLATFORM_GAP'
      ? `${candidate.platform} content from ${candidate.accountName} has ${supporting.filter(metric => metric.key === 'ENGAGEMENTS' || metric.key === 'IMPRESSIONS').map(metric => `${metric.label.toLowerCase()} ${metric.value}`).join(', ') || 'available metrics'} and the same canonical URL is not observed on ${gaps.map(gap => gap.platform).join(', ')}.`
      : `${candidate.accountName} (${candidate.platform}) content meets the high-performer heuristic${candidate.evergreen ? ' and is old enough to be evergreen' : ''} using available metrics; age ${candidate.ageDays ?? 'unknown'}d, canonical URL ${candidate.canonicalUrl ?? 'missing'}.`
    const action = type === 'CROSS_PLATFORM_GAP'
      ? `Review adapting this item for ${gaps.map(gap => gap.platform).join(', ')} and schedule manually through the existing approval workflow. No automatic publication.`
      : `Review adapting this ${candidate.mediaType || 'content'} item for reuse on mapped brand accounts and schedule it manually after approval. No automatic publication.`

    const limitations = [
      ...candidate.limitations,
      'Repurposing recommendation is based on descriptive lifetime snapshot metrics and is not a forecast of performance.',
      'Approval and publishing controls remain unchanged; owner review is required.',
      ...(gaps.length > 0 ? ['Cross-platform gap is based on recorded AnalyticsContent URLs; an unrecorded manual post may exist.'] : []),
    ]

    const evidenceHash = evidenceHashForOpportunity({
      type,
      brandId: candidate.brandId,
      accountId: candidate.accountId,
      contentId: candidate.contentId,
      providerContentId: candidate.providerContentId,
      canonicalUrl: candidate.canonicalUrl,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: type === 'CROSS_PLATFORM_GAP' ? gaps.map(gap => `${gap.platform}:${gap.accountId ?? ''}`).join('|') : 'repurpose',
      extra: { evergreen: candidate.evergreen, timeSensitive: candidate.timeSensitive.flagged },
    })
    drafts.push({
      type,
      brandId: candidate.brandId,
      brandKey: candidate.brandKey,
      brandName: candidate.brandName,
      accountId: candidate.accountId,
      accountName: candidate.accountName,
      platform: candidate.platform,
      originalContent: {
        contentId: candidate.contentId,
        providerContentId: candidate.providerContentId,
        canonicalUrl: candidate.canonicalUrl,
        providerUrl: candidate.providerUrl,
        captionExcerpt: candidate.captionExcerpt,
        mediaType: candidate.mediaType,
        publishedAt: candidate.publishedAt,
      },
      title,
      summary,
      action,
      supportingMetrics: supporting,
      evidencePeriod: candidate.evidencePeriod,
      confidence: candidate.confidence,
      limitations,
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: candidate.evidencePeriod,
        dataOrigin: input.dataOrigin,
        contentId: candidate.contentId,
        providerContentId: candidate.providerContentId,
        canonicalUrl: candidate.canonicalUrl,
        sourceUrl: candidate.providerUrl,
        snapshotDate: candidate.snapshotDate,
        metricCoverage: {
          present: candidate.metricCount,
          expected: 6,
          percent: candidate.metricCoveragePercent,
        },
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: engagementScore, reason: engagementReason },
        relevance: { score: relevanceScore, reason: candidate.brandRelevance.reason },
        freshness: { score: freshnessScore, reason: freshnessReason },
        distribution: { score: distributionScore, reason: distributionReason },
        confidence: { score: candidate.confidence, reason: `Evidence confidence from ${candidate.metricCount} metric value(s), snapshot freshness, cohort size (${candidate.performance.cohortSize}), and brand mapping.` },
      },
      targetScope: type === 'CROSS_PLATFORM_GAP' ? gaps.map(gap => gap.platform).join(',') : 'repurpose',
      generatedAt: now.toISOString(),
    })
  }

  for (const candidate of repurposing.candidates) {
    if (!candidate.eligible) continue
    const isHigh = candidate.performance.highPerformer
    if (isHigh || candidate.evergreen) {
      pushContentOpportunity(candidate, candidate.evergreen ? 'EVERGREEN_REFRESH' : 'REPURPOSE_HIGH_PERFORMER')
    }
    if (candidate.crossPlatformGaps.length > 0 && (isHigh || candidate.metricCount > 0)) {
      pushContentOpportunity(candidate, 'CROSS_PLATFORM_GAP')
    }
  }

  // Underrepresented topics with above-median engagement evidence.
  for (const topic of topics.underrepresented) {
    if (topic.averageEngagements === null) continue
    const supporting = [
      metricValue('topic_content_count', 'Content items in topic', topic.contentCount, 'count', topic.evidencePeriod),
      metricValue('topic_with_metrics', 'Items with provider metrics', topic.withMetrics, 'count', topic.evidencePeriod),
      metricValue('topic_avg_engagements', 'Average engagements per item', topic.averageEngagements, 'count', topic.evidencePeriod),
    ]
    const comparator = portfolioMedianEngagements ?? 0
    const engagementScore = comparator > 0 ? clamp01(topic.averageEngagements / (comparator * 2)) : 0.6
    const periodFresh = periodFreshness(period, now)
    const distributionScore = topic.frequencyShare !== null ? clamp01(1 - topic.frequencyShare) : 0.5
    const confidence = round(Math.min(0.9, 0.35 + Math.min(0.25, topic.withMetrics / 12) + (topic.metricCoveragePercent ?? 0) / 400), 2)
    const evidenceHash = evidenceHashForOpportunity({
      type: 'UNDERREPRESENTED_TOPIC',
      brandId: topic.brandId,
      accountId: null,
      contentId: null,
      providerContentId: null,
      canonicalUrl: null,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: `${topic.brandKey ?? ''}:${topic.key}`,
    })
    drafts.push({
      type: 'UNDERREPRESENTED_TOPIC',
      brandId: topic.brandId,
      brandKey: topic.brandKey,
      brandName: topic.brandName,
      accountId: null,
      accountName: null,
      platform: null,
      originalContent: null,
      title: `Underrepresented topic: ${topic.label}`,
      summary: `${topic.contentCount} item(s) across ${topic.brandContentCount} brand item(s) (${Math.round((topic.frequencyShare ?? 0) * 100)}% share) with available metrics averaging ${topic.averageEngagements} engagements. Limited volume with above-median engagement is an opportunity to review, not proof of demand.`,
      action: `Plan and manually approve a post on "${topic.label}" for the brand; use existing composer/approval controls. No automatic publication or schedule change.`,
      supportingMetrics: supporting,
      evidencePeriod: topic.evidencePeriod,
      confidence,
      limitations: [...topic.limitations, 'Association is descriptive; no causal or external market-demand claim is made.'],
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: topic.evidencePeriod,
        dataOrigin: input.dataOrigin,
        metricCoverage: { present: topic.withMetrics, expected: topic.contentCount, percent: topic.metricCoveragePercent },
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: round(engagementScore, 3), reason: `Topic average engagements ${topic.averageEngagements} compared with portfolio median ${portfolioMedianEngagements ?? 'unavailable'}.` },
        relevance: { score: topic.brandId && !topic.brandId.startsWith('default:') ? 0.72 : 0.45, reason: topic.brandId ? 'Topic is scoped to a mapped brand cohort.' : 'Topic is in the unclassified brand bucket.' },
        freshness: { score: periodFresh.score, reason: periodFresh.reason },
        distribution: { score: round(distributionScore, 3), reason: `Topic frequency share is ${Math.round((topic.frequencyShare ?? 0) * 100)}% of brand content.` },
        confidence: { score: confidence, reason: `Evidence confidence from ${topic.withMetrics} item(s) with metrics and ${topic.metricCoveragePercent ?? 0}% metric coverage.` },
      },
      targetScope: `${topic.brandKey ?? ''}:${topic.key}`,
      generatedAt: now.toISOString(),
    })
  }

  // Descriptive publishing time/format cohorts (never "optimal time" claims).
  const eligibleCohorts: TimeFormatCohort[] = [
    ...timeFormat.dayOfWeek,
    ...timeFormat.timeOfDay,
    ...timeFormat.formats,
    ...timeFormat.platforms,
  ].filter(cohort => cohort.eligible && cohort.averageEngagements !== null)
  const baselineMedian = periodMedianEngagements ?? portfolioMedianEngagements
  const strongCohorts = eligibleCohorts
    .filter(cohort => baselineMedian !== null && baselineMedian > 0 && (cohort.averageEngagements as number) >= baselineMedian * 1.2)
    .sort((a, b) => (b.averageEngagements ?? 0) - (a.averageEngagements ?? 0) || b.sampleSize - a.sampleSize)
    .slice(0, 3)
  for (const cohort of strongCohorts) {
    const supporting = [
      metricValue('cohort_sample_size', 'Cohort sample size', cohort.sampleSize, 'count', timeFormat.observationPeriod),
      metricValue('cohort_with_metrics', 'Cohort items with metrics', cohort.withMetrics, 'count', timeFormat.observationPeriod),
      metricValue('cohort_avg_engagements', 'Average engagements', cohort.averageEngagements as number, 'count', timeFormat.observationPeriod),
      ...(cohort.medianEngagements !== null ? [metricValue('cohort_median_engagements', 'Median engagements', cohort.medianEngagements, 'count', timeFormat.observationPeriod)] : []),
    ]
    const confidence = round(Math.min(0.85, 0.35 + Math.min(0.25, cohort.sampleSize / 40) + ((cohort.coveragePercent ?? 0) / 100) * 0.25), 2)
    const evidenceHash = evidenceHashForOpportunity({
      type: 'DISTRIBUTION_TIME_WINDOW',
      brandId: null,
      accountId: null,
      contentId: null,
      providerContentId: null,
      canonicalUrl: null,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: `${cohort.dimension}:${cohort.key}`,
    })
    drafts.push({
      type: 'DISTRIBUTION_TIME_WINDOW',
      brandId: null,
      brandKey: null,
      brandName: null,
      accountId: null,
      accountName: null,
      platform: cohort.dimension === 'platform' ? cohort.key : null,
      originalContent: null,
      title: `Publishing pattern to review: ${cohort.dimension.replace('_', ' ')} ${cohort.label}`,
      summary: `Cohort ${cohort.label} has ${cohort.sampleSize} item(s) (${cohort.withMetrics} with metrics) averaging ${cohort.averageEngagements} engagements versus period median ${baselineMedian ?? 'unavailable'}. Descriptive association only — not a causal or guaranteed optimal-time result.`,
      action: `Optionally test this ${cohort.dimension.replace('_', ' ')} window/format manually in the composer; do not apply an automatic schedule change.`,
      supportingMetrics: supporting,
      evidencePeriod: timeFormat.observationPeriod,
      confidence,
      limitations: [...cohort.limitations, 'No optimal publishing time is claimed and no automatic schedule change is made.'],
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: timeFormat.observationPeriod,
        dataOrigin: input.dataOrigin,
        metricCoverage: { present: cohort.withMetrics, expected: cohort.sampleSize, percent: cohort.coveragePercent },
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: round(clamp01((cohort.averageEngagements as number) / ((baselineMedian ?? 1) * 2)), 3), reason: `Cohort average engagements vs period median (${baselineMedian ?? 'unavailable'}).` },
        relevance: { score: 0.65, reason: 'Cohort is derived from the owner-scoped content set.' },
        freshness: { score: periodFreshness(period, now).score, reason: periodFreshness(period, now).reason },
        distribution: { score: 0.65, reason: `Cohort coverage is ${cohort.coveragePercent ?? 0}% across ${cohort.sampleSize} item(s); apply only after manual review.` },
        confidence: { score: confidence, reason: `Evidence confidence from ${cohort.sampleSize} sample items and ${cohort.coveragePercent ?? 0}% metric coverage.` },
      },
      targetScope: `${cohort.dimension}:${cohort.key}`,
      generatedAt: now.toISOString(),
    })
  }

  // Material growth declines.
  const growthDeclines = growth.observations.filter(observation =>
    observation.scope !== 'portfolio'
    && observation.comparable
    && observation.material
    && observation.direction === 'decline'
    && observation.metricKey !== 'PUBLISHING_ACTIVITY',
  ).sort((a, b) => Math.abs(b.deltaPct ?? 0) - Math.abs(a.deltaPct ?? 0)).slice(0, 8)
  for (const observation of growthDeclines) {
    if (observation.current === null && observation.previous === null) continue
    const supporting: EvidenceMetric[] = []
    if (observation.current !== null) supporting.push(metricValue('current', `Current period ${observation.label}`, observation.current, 'count', period.to))
    if (observation.previous !== null) supporting.push(metricValue('previous', `Previous period ${observation.label}`, observation.previous, 'count', period.previous.to))
    if (observation.delta !== null) supporting.push(metricValue('delta', 'Change vs previous period', observation.delta, 'count', `${period.from}..${period.to}`))
    if (supporting.length === 0) continue
    const magnitude = Math.min(1, Math.abs(observation.deltaPct ?? 0) / 75)
    const confidence = round(clamp01(0.35 + ((observation.coverage.percent ?? 0) / 100) * 0.45 + magnitude * 0.15), 2)
    const evidenceHash = evidenceHashForOpportunity({
      type: 'GROWTH_ACTION',
      brandId: observation.brandId,
      accountId: observation.scope === 'account' ? observation.scopeId : null,
      contentId: null,
      providerContentId: null,
      canonicalUrl: null,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: `${observation.scope}:${observation.scopeId}:${observation.metricKey}`,
    })
    drafts.push({
      type: 'GROWTH_ACTION',
      brandId: observation.brandId,
      brandKey: null,
      brandName: observation.scope === 'brand' ? observation.scopeLabel : null,
      accountId: observation.scope === 'account' ? observation.scopeId : null,
      accountName: observation.scope === 'account' ? observation.scopeLabel : null,
      platform: observation.platform,
      originalContent: null,
      title: `${observation.label} declined ${Math.abs(observation.deltaPct ?? 0).toFixed(1)}% — ${observation.scopeLabel}`,
      summary: `${observation.label} moved from ${observation.previous} to ${observation.current} between comparable periods (${observation.period}). This is a descriptive change; inspect content mix, publishing cadence, data completeness and provider changes before acting.`,
      action: 'Review the changed metric, confirm sync coverage is complete, and choose a manual content or publishing adjustment if appropriate. No automatic publishing changes.',
      supportingMetrics: supporting,
      evidencePeriod: `${period.from}..${period.to} vs ${period.previous.from}..${period.previous.to} (UTC)`,
      confidence,
      limitations: [...observation.caveats, 'Growth observations are descriptive and do not establish causation.'],
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: `${period.from}..${period.to}`,
        dataOrigin: input.dataOrigin,
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: round(magnitude, 3), reason: `Material decline magnitude is ${Math.abs(observation.deltaPct ?? 0).toFixed(1)}% vs prior comparable period.` },
        relevance: { score: observation.brandId ? 0.7 : 0.5, reason: observation.brandId ? 'Observation is scoped to a mapped brand/account.' : 'Observation is in the unclassified scope.' },
        freshness: { score: periodFreshness(period, now).score, reason: periodFreshness(period, now).reason },
        distribution: { score: 0.6, reason: 'Action can be reviewed in the existing composer/analytics workflow; no automatic changes.' },
        confidence: { score: confidence, reason: `Evidence confidence from comparable period coverage ${observation.coverage.percent ?? 0}%.` },
      },
      targetScope: `${observation.scope}:${observation.scopeId}:${observation.metricKey}`,
      generatedAt: now.toISOString(),
    })
  }

  // Account coverage / permission / underutilization actions.
  const coverageSignals = growth.accountSignals.filter(signal => signal.signal !== 'healthy')
  for (const signal of coverageSignals) {
    const account = accountById.get(signal.accountId)
    if (!account) continue
    const supporting: EvidenceMetric[] = [
      metricValue('published_in_period', 'Successful Postify publications in period', signal.publishedInPeriod ?? 0, 'count', `${period.from}..${period.to}`),
    ]
    if (signal.lastSuccessAt) {
      const days = Math.max(0, Math.round((now.getTime() - Date.parse(signal.lastSuccessAt)) / (24 * 60 * 60 * 1000)))
      if (Number.isFinite(days)) supporting.push(metricValue('days_since_last_success', 'Days since last analytics success', days, 'count', period.to))
    }
    const statePenalty = signal.signal === 'underutilized' ? 0 : 0.25
    const confidence = round(signal.signal === 'underutilized' ? 0.62 : 0.85, 2)
    const evidenceHash = evidenceHashForOpportunity({
      type: 'COVERAGE_ACTION',
      brandId: account.brandId,
      accountId: account.id,
      contentId: null,
      providerContentId: null,
      canonicalUrl: null,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: signal.signal,
    })
    const titlePrefix = signal.signal === 'permission_blocked'
      ? 'Permission blocker'
      : signal.signal === 'stale_analytics'
        ? 'Stale analytics'
        : signal.signal === 'never_synced'
          ? 'Never synced analytics'
          : signal.signal === 'sync_error'
            ? 'Analytics sync error'
            : 'Underutilized account'
    drafts.push({
      type: 'COVERAGE_ACTION',
      brandId: account.brandId,
      brandKey: account.brandKey,
      brandName: account.brandName,
      accountId: account.id,
      accountName: account.name,
      platform: account.platform,
      originalContent: null,
      title: `${titlePrefix}: ${account.name}`,
      summary: signal.detail,
      action: signal.signal === 'permission_blocked'
        ? 'Review provider permissions/reconnect requirements in Accounts. Do not call paid APIs or bypass provider approvals.'
        : signal.signal === 'underutilized'
          ? 'Review whether this connected account should receive planned content through the normal composer/approval workflow.'
          : 'Check the analytics sync status/freshness for this account before relying on its metrics; no automatic publishing changes.',
      supportingMetrics: supporting,
      evidencePeriod: `${period.from}..${period.to} (UTC)`,
      confidence,
      limitations: [
        'Account state observations come from capability evaluation and stored sync receipts.',
        signal.signal === 'underutilized' ? 'Zero recorded Postify publications may be intentional; this is not a performance judgment.' : 'Permission/sync blockers are not invented anomalies; state evidence only.',
        'No credentials are exposed and no provider permission is changed.',
      ],
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: `${period.from}..${period.to}`,
        dataOrigin: input.dataOrigin,
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: signal.signal === 'underutilized' ? 0.35 : 0.55 - statePenalty * 0.2, reason: signal.signal === 'underutilized' ? 'No engagement metric is attached to an account-state observation; not treated as poor performance.' : 'Action urgency is based on capability/sync state, not engagement performance.' },
        relevance: { score: account.brandId && !account.brandId.startsWith('default:') ? 0.75 : 0.45, reason: 'Account belongs to the selected owner/brand scope.' },
        freshness: { score: signal.signal === 'underutilized' ? 0.75 : 0.95, reason: 'State evidence is evaluated at generation time.' },
        distribution: { score: signal.signal === 'underutilized' ? 0.75 : 0.5, reason: signal.signal === 'underutilized' ? 'Connected account recorded no successful Postify post in the period.' : 'Remedial action is available in existing analytics/accounts workflows.' },
        confidence: { score: confidence, reason: 'Evidence confidence from stored sync/capability state and publication counts.' },
      },
      targetScope: `${signal.signal}:${account.id}`,
      generatedAt: now.toISOString(),
    })
  }

  // Statistical and content anomalies (state anomalies already became COVERAGE_ACTION).
  const anomalyItems = anomalies.items.filter(item => !['sync_staleness', 'coverage_gap'].includes(item.type))
  for (const anomaly of anomalyItems.slice(0, 15)) {
    const supporting = anomaly.evidence.length > 0
      ? anomaly.evidence
      : anomaly.observed !== null
        ? [metricValue('observed', 'Observed value', anomaly.observed, 'count', anomaly.evidencePeriod)]
        : []
    if (supporting.length === 0) continue
    if (anomaly.observed !== null && anomaly.baseline !== null) {
      supporting.push(metricValue('baseline', 'Robust baseline median', anomaly.baseline, 'count', anomaly.evidencePeriod))
    }
    const magnitude = anomaly.relativeChange !== null
      ? clamp01(Math.abs(anomaly.relativeChange))
      : anomaly.robustScore !== null
        ? clamp01(Math.abs(anomaly.robustScore) / 8)
        : 0.5
    const evidenceHash = evidenceHashForOpportunity({
      type: 'ANOMALY_REVIEW',
      brandId: anomaly.brandId,
      accountId: anomaly.scope === 'account' ? anomaly.scopeId : null,
      contentId: anomaly.scope === 'content' ? anomaly.scopeId : null,
      providerContentId: null,
      canonicalUrl: null,
      supportingMetrics: supporting.map(metric => ({ key: metric.key, value: metric.value })),
      targetScope: `${anomaly.type}:${anomaly.direction}`,
    })
    drafts.push({
      type: 'ANOMALY_REVIEW',
      brandId: anomaly.brandId,
      brandKey: null,
      brandName: null,
      accountId: anomaly.scope === 'account' ? anomaly.scopeId : null,
      accountName: anomaly.scope === 'account' ? anomaly.scopeLabel : null,
      platform: anomaly.platform,
      originalContent: anomaly.scope === 'content'
        ? {
            contentId: anomaly.scopeId,
            providerContentId: null,
            canonicalUrl: contentCanonicalUrlFor(contentById.get(anomaly.scopeId)),
            providerUrl: contentById.get(anomaly.scopeId)?.providerUrl ?? null,
            captionExcerpt: captionExcerpt(contentById.get(anomaly.scopeId)?.caption, 120) || null,
            mediaType: contentById.get(anomaly.scopeId)?.mediaType ?? null,
            publishedAt: contentById.get(anomaly.scopeId)?.publishedAt ?? null,
          }
        : null,
      title: `${anomaly.type.replace(/_/g, ' ')} (${anomaly.direction}): ${anomaly.scopeLabel}`,
      summary: `Observed ${anomaly.observed ?? 'n/a'} vs robust baseline ${anomaly.baseline ?? 'n/a'}${anomaly.relativeChange !== null ? ` (${(anomaly.relativeChange * 100).toFixed(1)}% change)` : ''} using ${anomaly.baselineMethod} over ${anomaly.baselineSamples} baseline sample(s). Suppressed explanations are excluded from active anomalies.`,
      action: 'Review data completeness and context before acting. Investigate content, publishing cadence or provider changes manually; no automatic changes or causal claims.',
      supportingMetrics: supporting,
      evidencePeriod: anomaly.evidencePeriod,
      confidence: anomaly.confidence,
      limitations: [...anomaly.limitations, 'No invented causation; anomaly review does not change schedules or publish content.'],
      expiresAt,
      reviewDate,
      evidenceHash,
      evidence: {
        supportingMetrics: supporting,
        evidencePeriod: anomaly.evidencePeriod,
        dataOrigin: input.dataOrigin,
        contentId: anomaly.scope === 'content' ? anomaly.scopeId : undefined,
        providerLimitations,
      },
      scoreInputs: {
        engagement: { score: round(magnitude, 3), reason: `Anomaly magnitude relative to robust baseline (${anomaly.relativeChange !== null ? `${(anomaly.relativeChange * 100).toFixed(1)}%` : `robust score ${anomaly.robustScore ?? 'n/a'}`}).` },
        relevance: { score: anomaly.brandId ? 0.7 : 0.5, reason: anomaly.brandId ? 'Anomaly belongs to a mapped brand scope.' : 'Anomaly belongs to the unclassified scope.' },
        freshness: { score: periodFreshness(period, now).score, reason: periodFreshness(period, now).reason },
        distribution: { score: 0.5, reason: 'Review action is available in Analytics; no automated distribution action.' },
        confidence: { score: anomaly.confidence, reason: `Anomaly confidence from ${anomaly.baselineSamples} baseline sample(s) and threshold ${anomaly.threshold}.` },
      },
      targetScope: `${anomaly.type}:${anomaly.direction}`,
      generatedAt: now.toISOString(),
    })
  }

  // Score and gate every draft; duplicate ids keep strongest score.
  let insufficientEvidenceCount = 0
  const byId = new Map<string, Opportunity>()
  for (const draft of drafts) {
    const breakdown = buildScoreBreakdown({
      inputs: draft.scoreInputs,
      weights: config.weights,
      minAvailableComponents: config.minAvailableComponents,
      minConfidence: config.minConfidence,
    })
    if (!breakdown.sufficientEvidence || breakdown.score === null) {
      insufficientEvidenceCount++
      continue
    }
    const priority = priorityFromScore(breakdown.score, draft.confidence)
    const idSuffix = hashEvidencePayload({
      type: draft.type,
      brandId: draft.brandId,
      accountId: draft.accountId,
      contentId: draft.originalContent?.contentId ?? null,
      providerContentId: draft.originalContent?.providerContentId ?? null,
      canonicalUrl: draft.originalContent?.canonicalUrl ?? null,
      targetScope: draft.targetScope ?? null,
    }).slice(0, 16)
    const id = `intel_${idSuffix}`
    const opportunity: Opportunity = {
      id,
      brandId: draft.brandId,
      brandKey: draft.brandKey,
      brandName: draft.brandName,
      accountId: draft.accountId,
      accountName: draft.accountName,
      platform: draft.platform,
      originalContent: draft.originalContent,
      opportunityType: draft.type,
      title: draft.title,
      summary: draft.summary,
      action: draft.action,
      supportingMetrics: draft.supportingMetrics,
      evidencePeriod: draft.evidencePeriod,
      confidence: draft.confidence,
      priority,
      score: breakdown.score,
      scoreBreakdown: breakdown,
      limitations: [...new Set(draft.limitations)],
      generatedAt: draft.generatedAt,
      expiresAt: draft.expiresAt,
      reviewDate: draft.reviewDate,
      evidenceHash: draft.evidenceHash,
      evidence: draft.evidence,
      status: 'NEW',
      previousStatus: null,
      suppressed: false,
      suppressedReason: null,
      resurfaced: false,
      reviewedAt: null,
      completedAt: null,
      reviewNote: null,
      linkedContentId: draft.originalContent?.contentId ?? null,
    }
    const existing = byId.get(id)
    if (!existing || priorityRank(opportunity.priority) > priorityRank(existing.priority) || (opportunity.score ?? 0) > (existing.score ?? 0)) {
      byId.set(id, opportunity)
    }
  }

  const opportunities = [...byId.values()].sort((a, b) =>
    priorityRank(b.priority) - priorityRank(a.priority)
    || (b.score ?? 0) - (a.score ?? 0)
    || b.confidence - a.confidence
    || a.id.localeCompare(b.id),
  ).slice(0, config.maxOpportunities)

  return {
    opportunities,
    insufficientEvidenceCount,
    scoringConfig: {
      weights: config.weights,
      minAvailableComponents: config.minAvailableComponents,
      minConfidence: config.minConfidence,
    },
  }
}

function contentCanonicalUrlFor(content: ContentRecord | undefined): string | null {
  if (!content) return null
  return contentCanonicalUrl({
    caption: content.caption,
    providerUrl: content.providerUrl,
    postUrl: content.postUrl,
  }).canonicalUrl
}

/**
 * Merge persisted owner lifecycle states. Dismissed recommendations and
 * recently completed recommendations are suppressed while evidence is
 * unchanged; material evidence changes resurface them as NEW for fresh review.
 */
export function mergeReviewStates(input: {
  opportunities: Opportunity[]
  states: Map<string, ReviewStateRecord>
  config: IntelligenceConfig
  now: Date
}): {
  opportunities: Opportunity[]
  suppressedCount: number
  autoExpiredCount: number
} {
  const { opportunities, states, config, now } = input
  let suppressedCount = 0
  let autoExpiredCount = 0
  const merged = opportunities.map(opportunity => {
    const state = states.get(opportunity.id)
    if (!state) {
      if (Date.parse(opportunity.expiresAt) < now.getTime()) {
        autoExpiredCount++
        return { ...opportunity, status: 'EXPIRED' as IntelligenceStatus }
      }
      return opportunity
    }
    const materialChanged = state.evidenceHash !== opportunity.evidenceHash
    let status = state.status
    let suppressed = false
    let suppressedReason: string | null = null
    let resurfaced = false
    let previousStatus: IntelligenceStatus | null = null

    if (status === 'DISMISSED') {
      if (!materialChanged) {
        suppressed = true
        suppressedReason = 'dismissed_unchanged_evidence'
      } else {
        previousStatus = 'DISMISSED'
        resurfaced = true
        status = 'NEW'
      }
    } else if (status === 'COMPLETED') {
      const completedMs = state.completedAt ? Date.parse(state.completedAt) : NaN
      const withinSuppression = Number.isFinite(completedMs)
        && now.getTime() - completedMs < config.completedSuppressionDays * 24 * 60 * 60 * 1000
      if (withinSuppression && !materialChanged) {
        suppressed = true
        suppressedReason = 'recently_completed_unchanged_evidence'
      } else if (materialChanged) {
        previousStatus = 'COMPLETED'
        resurfaced = true
        status = 'NEW'
      }
    }

    const terminalStatus = status === 'REJECTED' || status === 'DISMISSED' || status === 'EXPIRED' || status === 'COMPLETED'
    if (!terminalStatus && Date.parse(opportunity.expiresAt) < now.getTime()) {
      status = 'EXPIRED'
      autoExpiredCount++
    }
    if (suppressed) suppressedCount++
    return {
      ...opportunity,
      status,
      previousStatus,
      suppressed,
      suppressedReason,
      resurfaced,
      reviewedAt: state.reviewedAt,
      completedAt: state.completedAt,
      reviewNote: state.reviewNote ?? null,
      linkedContentId: state.linkedContentId ?? opportunity.linkedContentId,
    }
  })
  return { opportunities: merged, suppressedCount, autoExpiredCount }
}

export function activeOpportunity(opportunity: Opportunity): boolean {
  return !opportunity.suppressed && ['NEW', 'REVIEWED', 'ACCEPTED'].includes(opportunity.status)
}

export function priorityOfScore(score: number | null, confidence: number): OpportunityPriority {
  return priorityFromScore(score, confidence)
}
