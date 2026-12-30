import type { CanonicalMetricKey } from '../metrics'

/**
 * POSTIFY-ANALYTICS-09 — deterministic social intelligence contracts.
 *
 * Everything in this module is derived from existing analytics/content data.
 * Missing metrics remain absent/null and are never converted into zero or
 * treated as under-performance. Recommendations never publish content and
 * never claim causal or predictive lift.
 */

export const INTELLIGENCE_STATUSES = [
  'NEW',
  'REVIEWED',
  'ACCEPTED',
  'REJECTED',
  'DISMISSED',
  'EXPIRED',
  'COMPLETED',
] as const
export type IntelligenceStatus = typeof INTELLIGENCE_STATUSES[number]

export const OPPORTUNITY_TYPES = [
  'REPURPOSE_HIGH_PERFORMER',
  'EVERGREEN_REFRESH',
  'CROSS_PLATFORM_GAP',
  'UNDERREPRESENTED_TOPIC',
  'DISTRIBUTION_TIME_WINDOW',
  'ANOMALY_REVIEW',
  'GROWTH_ACTION',
  'COVERAGE_ACTION',
] as const
export type OpportunityType = typeof OPPORTUNITY_TYPES[number]

export type OpportunityPriority = 'critical' | 'high' | 'medium' | 'low' | 'insufficient_evidence'

export interface IntelligencePeriod {
  from: string
  to: string
  days: number
  previous: { from: string; to: string; days: number }
  timezone: 'UTC'
}

export interface ScoreComponent {
  key: 'engagement' | 'relevance' | 'freshness' | 'distribution' | 'confidence'
  label: string
  weight: number
  available: boolean
  score: number | null
  weightedContribution: number | null
  reason: string
}

export interface ScoreBreakdown {
  weights: Record<ScoreComponent['key'], number>
  components: ScoreComponent[]
  availableWeight: number
  rawScore: number | null
  score: number | null
  sufficientEvidence: boolean
  gateReason: string | null
  missingComponents: ScoreComponent['key'][]
  caveats: string[]
}

export interface EvidenceMetric {
  key: string
  label: string
  value: number
  unit: 'count' | 'ratio' | 'seconds'
  period: string
  caveat?: string
}

export interface IntelligenceEvidence {
  supportingMetrics: EvidenceMetric[]
  evidencePeriod: string
  dataOrigin: 'production' | 'fixture'
  contentId?: string
  providerContentId?: string
  canonicalUrl?: string | null
  sourceUrl?: string | null
  snapshotDate?: string | null
  metricCoverage?: {
    present: number
    expected: number
    percent: number | null
  }
  providerLimitations: string[]
}

export interface ContentRecord {
  id: string
  accountId: string
  accountName: string
  platform: string
  accountType: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: string | null
  source: string
  postTargetId: string | null
  postId: string | null
  postStatus: string | null
  postUrl: string | null
  metrics: Partial<Record<CanonicalMetricKey, number>>
  metricCount: number
  snapshotDate: string | null
}

export interface AccountRecord {
  id: string
  name: string
  platform: string
  accountType: string
  handle: string | null
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  isActive: boolean
  capabilityStatus: string
  capabilityCode: string
  capabilityReason: string
  missingScopes: string[]
  syncEnabled: boolean
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastErrorCode: string | null
  lastErrorAt: string | null
  isStale: boolean
  staleAfterHours: number
}

export interface TopicTag {
  key: string
  label: string
  source: 'taxonomy' | 'hashtag' | 'keyword' | 'brand'
  brandSpecific: boolean
}

export interface ClassificationResult {
  classifierVersion: string
  contentHash: string
  keywords: string[]
  hashtags: string[]
  tags: TopicTag[]
  primaryTopic: TopicTag | null
}

export interface RepurposingCandidate {
  id: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  accountId: string
  accountName: string
  platform: string
  contentId: string
  providerContentId: string
  providerUrl: string | null
  canonicalUrl: string | null
  captionExcerpt: string
  mediaType: string | null
  publishedAt: string | null
  ageDays: number | null
  source: string
  metrics: Partial<Record<CanonicalMetricKey, number>>
  metricCount: number
  metricCoveragePercent: number | null
  snapshotDate: string | null
  performance: {
    cohortSize: number
    medianEngagements: number | null
    medianImpressions: number | null
    engagementsVsMedian: number | null
    highPerformer: boolean
    insufficientMetrics: boolean
  }
  priorDistribution: {
    occurrences: number
    duplicateUrl: boolean
    variants: string[]
    platforms: string[]
    accountIds: string[]
    latestPublishedAt: string | null
  }
  crossPlatformGaps: Array<{ platform: string; accountId: string | null; reason: string }>
  brandRelevance: { score: number; reason: string }
  evergreen: boolean
  timeSensitive: { flagged: boolean; expired: boolean; signals: string[] }
  cooldown: { days: number; until: string | null; eligible: boolean; reason: string | null }
  eligible: boolean
  ineligibleReason: string | null
  confidence: number
  limitations: string[]
  evidencePeriod: string
  generatedAt: string
  expiresAt: string
  reviewDate: string
  evidenceHash: string
}

export interface TopicPerformance {
  id: string
  key: string
  label: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  source: TopicTag['source']
  brandSpecific: boolean
  contentCount: number
  withMetrics: number
  metricCoveragePercent: number | null
  totalEngagements: number | null
  totalImpressions: number | null
  averageEngagements: number | null
  averageImpressions: number | null
  medianEngagements: number | null
  highPerformerCount: number
  brandContentCount: number
  frequencyShare: number | null
  underrepresented: boolean
  evidencePeriod: string
  limitations: string[]
}

export interface TimeFormatCohort {
  key: string
  label: string
  dimension: 'day_of_week' | 'time_of_day' | 'format' | 'platform' | 'account' | 'brand'
  sampleSize: number
  withMetrics: number
  coveragePercent: number | null
  averageEngagements: number | null
  medianEngagements: number | null
  averageImpressions: number | null
  eligible: boolean
  ineligibleReason: string | null
  observationPeriod: string
  limitations: string[]
}

export interface TimeFormatAnalysis {
  minSample: number
  minCoveragePercent: number
  observationPeriod: string
  timezone: 'UTC'
  dayOfWeek: TimeFormatCohort[]
  timeOfDay: TimeFormatCohort[]
  formats: TimeFormatCohort[]
  platforms: TimeFormatCohort[]
  accounts: TimeFormatCohort[]
  brands: TimeFormatCohort[]
  publishingFrequency: {
    totalWithPublishedAt: number
    averagePerWeek: number | null
    weeksObserved: number
    truncated: boolean
  }
  caveats: string[]
}

export interface GrowthObservation {
  scope: 'account' | 'brand' | 'portfolio'
  scopeId: string
  scopeLabel: string
  brandId: string | null
  platform: string | null
  metricKey: CanonicalMetricKey
  label: string
  current: number | null
  previous: number | null
  delta: number | null
  deltaPct: number | null
  comparable: boolean
  comparisonReason: string | null
  material: boolean
  direction: 'increase' | 'decline' | 'flat' | 'unknown'
  coverage: { currentAccounts: number; previousAccounts: number; accountsTotal: number; percent: number | null }
  caveats: string[]
  period: string
}

export interface GrowthIntelligence {
  period: IntelligencePeriod
  observations: GrowthObservation[]
  accountSignals: Array<{
    accountId: string
    accountName: string
    brandName: string | null
    platform: string
    signal: 'underutilized' | 'stale_analytics' | 'permission_blocked' | 'never_synced' | 'sync_error' | 'healthy'
    detail: string
    publishedInPeriod: number | null
    lastSuccessAt: string | null
    capabilityCode: string
  }>
  combinedFollowers: {
    value: number | null
    accountsWithData: number
    accountsTotal: number
    caveat: string
  }
  caveats: string[]
}

export interface AnomalyItem {
  id: string
  type:
    | 'impression_anomaly'
    | 'engagement_anomaly'
    | 'follower_anomaly'
    | 'publishing_anomaly'
    | 'sync_staleness'
    | 'coverage_gap'
    | 'content_outlier'
  scope: 'account' | 'brand' | 'portfolio' | 'content'
  scopeId: string
  scopeLabel: string
  brandId: string | null
  platform: string | null
  direction: 'spike' | 'drop' | 'stale' | 'gap' | 'outlier'
  metricKey: string | null
  observed: number | null
  baseline: number | null
  baselineMethod: string
  baselineSamples: number
  robustScore: number | null
  relativeChange: number | null
  threshold: number
  confidence: number
  evidencePeriod: string
  explanationSuppressed: boolean
  suppressionReason: string | null
  evidence: EvidenceMetric[]
  limitations: string[]
  detectedAt: string
}

export interface AnomalySummary {
  items: AnomalyItem[]
  suppressed: AnomalyItem[]
  thresholds: { robustZ: number; relativeChange: number; minBaselineSamples: number; minAbsoluteValue: number }
  caveats: string[]
}

export interface Opportunity {
  id: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  accountId: string | null
  accountName: string | null
  platform: string | null
  originalContent: {
    contentId: string | null
    providerContentId: string | null
    canonicalUrl: string | null
    providerUrl: string | null
    captionExcerpt: string | null
    mediaType: string | null
    publishedAt: string | null
  } | null
  opportunityType: OpportunityType
  title: string
  summary: string
  action: string
  supportingMetrics: EvidenceMetric[]
  evidencePeriod: string
  confidence: number
  priority: OpportunityPriority
  score: number | null
  scoreBreakdown: ScoreBreakdown
  limitations: string[]
  generatedAt: string
  expiresAt: string
  reviewDate: string
  evidenceHash: string
  evidence: IntelligenceEvidence
  status: IntelligenceStatus
  previousStatus: IntelligenceStatus | null
  suppressed: boolean
  suppressedReason: string | null
  resurfaced: boolean
  reviewedAt: string | null
  completedAt: string | null
  reviewNote: string | null
  linkedContentId: string | null
}

export interface ReviewEventRecord {
  id: string
  recommendationId: string
  fromStatus: string | null
  toStatus: string
  note: string | null
  evidenceHash: string | null
  actorType: string
  actorId: string | null
  createdAt: string
}

export interface ReviewOutcome {
  recommendationId: string
  title: string
  type: string
  status: IntelligenceStatus
  completedAt: string | null
  reviewedAt: string | null
  linkedContentId: string | null
  subsequentMetrics: Partial<Record<CanonicalMetricKey, number>> | null
  linkedPostStatus: string | null
  linkedPostPublishedAt: string | null
  linkedPostUrl: string | null
  note: string
}

export interface AiEnrichment {
  status: 'disabled_deterministic_fallback' | 'enabled' | 'used' | 'cached' | 'failed_fallback'
  provider: string | null
  model: string | null
  freeOnly: boolean
  deterministicAuthoritative: true
  used: boolean
  cached: boolean
  tokens: { input: number; output: number; total: number }
  estimatedCostUsd: 0
  fallbackReason: string | null
  executiveSummary: string
  opportunitySummaries: Record<string, { summary: string; adaptations: string[]; nextActions: string[] }>
  caveats: string[]
}

export interface IntelligenceFilters {
  from?: string
  to?: string
  brandId?: string
  platform?: string
  accountId?: string
  opportunityType?: string
  priority?: string
  status?: string
  minConfidence?: string
  includeSuppressed?: string
  refresh?: string
}

export interface IntelligenceSnapshot {
  schemaVersion: 1
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  filters: Record<string, string | null>
  period: IntelligencePeriod
  contentWindow: {
    loaded: number
    maxContent: number
    bounded: boolean
    oldestPublishedAt: string | null
    newestPublishedAt: string | null
  }
  scope: {
    accountCount: number
    brandId: string | null
    brandName: string | null
    platform: string | null
    accountId: string | null
    accountName: string | null
    brandCount: number
    platformCount: number
  }
  coverage: {
    accountsTotal: number
    accountsAvailable: number
    accountsBlocked: number
    accountsStale: number
    accountsNeverSynced: number
    accountsError: number
    contentTotal: number
    contentWithMetrics: number
    contentWithoutMetrics: number
    contentCoveragePercent: number | null
    earliestContentAt: string | null
    latestContentAt: string | null
    ga4Status: { included: boolean; reason: string }
    caveats: string[]
  }
  overview: {
    activeOpportunityCount: number
    highPriorityCount: number
    repurposingCandidateCount: number
    topicCount: number
    anomalyCount: number
    suppressedAnomalyCount: number
    growthSignalCount: number
    reviewCounts: Record<IntelligenceStatus, number>
    executiveSummary: string
  }
  opportunities: Opportunity[]
  suppressedOpportunityCount: number
  insufficientEvidenceCount: number
  repurposing: {
    candidates: RepurposingCandidate[]
    duplicateGroups: Array<{ canonicalUrl: string | null; rawUrl: string | null; count: number; platforms: string[]; contentIds: string[]; latestPublishedAt: string | null }>
    timeSensitiveWarnings: Array<{ contentId: string; title: string; signals: string[]; expired: boolean }>
    config: { cooldownDays: number; minAgeDaysForEvergreen: number; highPerformerMultiplier: number }
    caveats: string[]
  }
  topics: {
    classifierVersion: string
    items: TopicPerformance[]
    underrepresented: TopicPerformance[]
    brandCategories: Array<{ brandId: string | null; brandName: string | null; categories: Array<{ label: string; count: number }> }>
    caveats: string[]
  }
  timeFormat: TimeFormatAnalysis
  growth: GrowthIntelligence
  anomalies: AnomalySummary
  reviewHistory: ReviewEventRecord[]
  reviewOutcomes: ReviewOutcome[]
  scoring: {
    weights: Record<ScoreComponent['key'], number>
    method: string
    sufficientEvidenceGate: { minAvailableComponents: number; minConfidence: number }
    weightSource: 'default' | 'env'
    caveats: string[]
  }
  ai: AiEnrichment
  performance: {
    buildDurationMs: number
    queryDurationMs: number
    analysisDurationMs: number
    contentScanned: number
    dailyRowsScanned: number
    cacheStatus?: 'HIT' | 'MISS' | 'BYPASS'
    cacheSource?: 'memory' | 'redis' | null
    generatedAt: string
  }
  options: {
    brands: Array<{ id: string; key: string; name: string; accountCount: number }>
    platforms: string[]
    accounts: Array<{ id: string; name: string; platform: string; brandId: string | null }>
    opportunityTypes: readonly string[]
    priorities: readonly string[]
    statuses: readonly string[]
  }
}
