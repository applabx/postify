import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../../prisma'
import { getSharedRedis } from '../../redis'
import { getIntelligenceConfig, type IntelligenceConfig } from './config'
import {
  analyzeAnomalies,
  analyzeGrowth,
  analyzeRepurposing,
  analyzeTimeFormat,
  analyzeTopics,
  round,
  type RepurposingAnalysis,
} from './analysis'
import { loadIntelligenceDataset, IntelligenceQueryError, type IntelligenceDataset } from './loader'
import { activeOpportunity, buildOpportunities, mergeReviewStates, type ReviewStateRecord } from './opportunities'
import { enrichIntelligenceWithAi, type AiRequestPacket } from './ai'
import {
  CLASSIFIER_VERSION,
  classificationCacheKey,
  classifyContent,
  contentTextForClassification,
} from './text'
import { OPPORTUNITY_TYPES, INTELLIGENCE_STATUSES } from './types'
import type {
  AiEnrichment,
  AnomalySummary,
  ContentRecord,
  GrowthIntelligence,
  IntelligenceEvidence,
  IntelligenceFilters,
  IntelligenceSnapshot,
  IntelligenceStatus,
  Opportunity,
  ReviewEventRecord,
  ReviewOutcome,
  TimeFormatAnalysis,
} from './types'

const KNOWLEDGE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60
const TOPIC_LOCAL_CACHE_MAX = 5000
const SNAPSHOT_CACHE_MAX = 30
const SNAPSHOT_CACHE_PREFIX = 'postify:analytics:intelligence:snapshot:v1'
const SNAPSHOT_VERSION_PREFIX = 'postify:analytics:intelligence:version'

const topicLocalCache = new Map<string, string>()
const snapshotLocalCache = new Map<string, { expiresAt: number; snapshot: IntelligenceSnapshot }>()
const localOwnerVersion = new Map<string, number>()

export class IntelligenceServiceError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'IntelligenceServiceError'
    this.code = code
    this.status = status
  }
}

export function parseIntelligenceFilters(params: URLSearchParams): IntelligenceFilters {
  return {
    from: params.get('from')?.trim() || undefined,
    to: params.get('to')?.trim() || undefined,
    brandId: params.get('brandId')?.trim() || undefined,
    platform: params.get('platform')?.trim().toUpperCase() || undefined,
    accountId: params.get('accountId')?.trim() || undefined,
    opportunityType: params.get('opportunityType')?.trim() || undefined,
    priority: params.get('priority')?.trim() || undefined,
    status: params.get('status')?.trim().toUpperCase() || undefined,
    minConfidence: params.get('minConfidence')?.trim() || undefined,
    includeSuppressed: params.get('includeSuppressed')?.trim() || undefined,
    refresh: params.get('refresh')?.trim() || undefined,
  }
}

function normalizeSnapshotFilters(filters: IntelligenceFilters): Record<string, string | null> {
  return {
    from: filters.from ?? null,
    to: filters.to ?? null,
    brandId: filters.brandId ?? null,
    platform: filters.platform ?? null,
    accountId: filters.accountId ?? null,
    opportunityType: filters.opportunityType ?? null,
    priority: filters.priority ?? null,
    status: filters.status ?? null,
    minConfidence: filters.minConfidence ?? null,
    includeSuppressed: filters.includeSuppressed ?? null,
  }
}

function baseFiltersKey(filters: IntelligenceFilters, allowedAccountIds: string[] | undefined): string {
  return JSON.stringify({
    from: filters.from ?? '',
    to: filters.to ?? '',
    brandId: filters.brandId ?? '',
    platform: filters.platform ?? '',
    accountId: filters.accountId ?? '',
    allowed: allowedAccountIds ? [...allowedAccountIds].sort() : null,
  })
}

async function readSnapshotVersion(ownerId: string): Promise<string> {
  const local = localOwnerVersion.get(ownerId) ?? 0
  try {
    const redis = await getSharedRedis()
    if (redis) {
      const remote = await redis.get(`${SNAPSHOT_VERSION_PREFIX}:${ownerId}`)
      if (remote) return `${remote}:${local}`
    }
  } catch {
    // local version only
  }
  return String(local)
}

export async function bumpIntelligenceVersion(ownerId: string): Promise<void> {
  localOwnerVersion.set(ownerId, (localOwnerVersion.get(ownerId) ?? 0) + 1)
  try {
    const redis = await getSharedRedis()
    if (redis) await redis.incr(`${SNAPSHOT_VERSION_PREFIX}:${ownerId}`)
  } catch {
    // local invalidation still applies
  }
}

export function resetIntelligenceCachesForTests(): void {
  snapshotLocalCache.clear()
  topicLocalCache.clear()
  localOwnerVersion.clear()
}

function readLocalTopicCache(key: string): string | null {
  return topicLocalCache.get(key) ?? null
}

function writeLocalTopicCache(key: string, value: string): void {
  if (topicLocalCache.size >= TOPIC_LOCAL_CACHE_MAX) {
    const first = topicLocalCache.keys().next().value
    if (first !== undefined) topicLocalCache.delete(first)
  }
  topicLocalCache.set(key, value)
}

/**
 * Loads deterministic topic classifications keyed by content hash + classifier
 * version. Local + Redis cache are both best-effort; misses classify locally.
 */
async function buildClassificationMap(
  content: ContentRecord[],
): Promise<Map<string, ReturnType<typeof classifyContent>>> {
  const map = new Map<string, ReturnType<typeof classifyContent>>()
  const hashById = new Map<string, string>()
  const keysToFetch: string[] = []
  for (const item of content) {
    const { contentHash } = contentTextForClassification({
      caption: item.caption,
      providerUrl: item.providerUrl,
      mediaType: item.mediaType,
    })
    hashById.set(item.id, contentHash)
    const key = classificationCacheKey(contentHash, CLASSIFIER_VERSION)
    if (!readLocalTopicCache(key)) keysToFetch.push(key)
  }
  if (keysToFetch.length > 0) {
    try {
      const redis = await getSharedRedis()
      if (redis) {
        const values = await redis.mget(...keysToFetch)
        for (let i = 0; i < keysToFetch.length; i++) {
          if (values[i]) writeLocalTopicCache(keysToFetch[i], values[i] as string)
        }
      }
    } catch {
      // best effort
    }
  }
  const toWrite: Array<[string, string]> = []
  for (const item of content) {
    const hash = hashById.get(item.id) as string
    const key = classificationCacheKey(hash, CLASSIFIER_VERSION)
    const cached = readLocalTopicCache(key)
    if (cached) {
      try {
        map.set(item.id, JSON.parse(cached) as ReturnType<typeof classifyContent>)
        continue
      } catch {
        // fall through to deterministic classification
      }
    }
    const classification = classifyContent({
      caption: item.caption,
      providerUrl: item.providerUrl,
      mediaType: item.mediaType,
    })
    map.set(item.id, classification)
    const serialized = JSON.stringify(classification)
    writeLocalTopicCache(key, serialized)
    toWrite.push([key, serialized])
  }
  if (toWrite.length > 0) {
    void (async () => {
      try {
        const redis = await getSharedRedis()
        if (!redis) return
        const pipeline = redis.pipeline()
        for (const [key, value] of toWrite.slice(0, 200)) {
          pipeline.set(key, value, 'EX', KNOWLEDGE_CACHE_TTL_SECONDS)
        }
        await pipeline.exec()
      } catch {
        // best effort
      }
    })()
  }
  return map
}

interface ComputedIntelligence {
  repurposing: RepurposingAnalysis
  topics: ReturnType<typeof analyzeTopics>
  timeFormat: TimeFormatAnalysis
  growth: GrowthIntelligence
  anomalies: AnomalySummary
  opportunities: Opportunity[]
  insufficientEvidenceCount: number
  analysisDurationMs: number
}

async function runComputation(dataset: IntelligenceDataset, config: IntelligenceConfig, now: Date): Promise<ComputedIntelligence> {
  const startedAt = performance.now()
  const repurposing = analyzeRepurposing({
    content: dataset.content,
    accounts: dataset.accounts,
    brandMeta: dataset.brandMeta,
    now,
    period: dataset.period,
    config,
  })
  const classificationMap = await buildClassificationMap(dataset.content)
  const topics = analyzeTopics({
    content: dataset.content,
    brandMeta: dataset.brandMeta,
    period: dataset.period,
    config,
    now,
    classify: item => classificationMap.get(item.id) ?? classifyContent({
      caption: item.caption,
      providerUrl: item.providerUrl,
      mediaType: item.mediaType,
    }),
  })
  const timeFormat = analyzeTimeFormat({
    content: dataset.content,
    accounts: dataset.accounts,
    period: dataset.period,
    config,
    contentWindowBounded: dataset.contentWindow.bounded,
  })
  const growth = analyzeGrowth({
    accounts: dataset.accounts,
    currentFlow: dataset.currentFlow,
    previousFlow: dataset.previousFlow,
    followers: dataset.followers,
    publishingCurrent: dataset.publishingCurrent,
    publishingPrevious: dataset.publishingPrevious,
    period: dataset.period,
    config,
  })
  const anomalies = analyzeAnomalies({
    accounts: dataset.accounts,
    daily: dataset.daily,
    followers: dataset.followerSeries,
    publishingDaily: dataset.publishingDaily,
    content: dataset.content,
    period: dataset.period,
    config,
    now,
  })
  const built = buildOpportunities({
    content: dataset.content,
    accounts: dataset.accounts,
    period: dataset.period,
    config,
    now,
    dataOrigin: dataset.dataOrigin,
    repurposing,
    topics,
    timeFormat,
    growth,
    anomalies,
  })
  return {
    repurposing,
    topics,
    timeFormat,
    growth,
    anomalies,
    opportunities: built.opportunities,
    insufficientEvidenceCount: built.insufficientEvidenceCount,
    analysisDurationMs: Math.round(performance.now() - startedAt),
  }
}

export interface BuildIntelligenceSnapshotInput {
  owner: { id: string; email?: string | null; name?: string | null }
  filters?: IntelligenceFilters
  allowedAccountIds?: string[]
  restrictOptionsToScope?: boolean
  now?: Date
  env?: Record<string, string | undefined>
  config?: IntelligenceConfig
  /** Used by tests or batch jobs to avoid cache. */
  bypassCache?: boolean
}

function buildDeterministicSummary(input: {
  active: number
  high: number
  repurposingEligible: number
  topicCount: number
  anomalyCount: number
  suppressedAnomalyCount: number
  growthSignalCount: number
  accountCount: number
  contentCount: number
  coveragePercent: number | null
}): string {
  return `Scoped intelligence for ${input.accountCount} account(s) and ${input.contentCount} content item(s) (${input.coveragePercent ?? 0}% content metric coverage): ${input.active} active opportunity recommendation(s) (${input.high} high priority), ${input.repurposingEligible} eligible repurposing candidate(s), ${input.topicCount} topic cohort(s), ${input.anomalyCount} active anomaly observation(s) (${input.suppressedAnomalyCount} suppressed), ${input.growthSignalCount} growth signal(s). Deterministic evidence only; no causal or predictive claims.`
}

function filterOpportunities(
  opportunities: Opportunity[],
  filters: IntelligenceFilters,
): Opportunity[] {
  const includeSuppressed = filters.includeSuppressed === 'true' || filters.includeSuppressed === '1'
  const minConfidence = filters.minConfidence !== undefined && filters.minConfidence !== ''
    ? Number(filters.minConfidence)
    : null
  const validMinConfidence = minConfidence !== null && Number.isFinite(minConfidence) ? minConfidence : null
  const typeFilter = filters.opportunityType && filters.opportunityType !== 'all' ? filters.opportunityType : null
  const priorityFilter = filters.priority && filters.priority !== 'all' ? filters.priority : null
  const statusFilter = filters.status && filters.status !== 'all' ? filters.status.toUpperCase() : null
  return opportunities.filter(item => {
    if (!includeSuppressed && item.suppressed) return false
    if (typeFilter && item.opportunityType !== typeFilter) return false
    if (priorityFilter && item.priority !== priorityFilter) return false
    if (statusFilter && item.status !== statusFilter) return false
    if (validMinConfidence !== null && item.confidence < validMinConfidence) return false
    return true
  })
}

function serializeEvidence(opportunity: Opportunity): IntelligenceEvidence {
  return opportunity.evidence
}

export async function buildIntelligenceSnapshot(input: BuildIntelligenceSnapshotInput): Promise<IntelligenceSnapshot> {
  const startedAt = performance.now()
  const env = input.env ?? process.env
  const config = input.config ?? getIntelligenceConfig(env)
  const now = input.now ?? new Date()
  const filters = input.filters ?? {}
  const owner = input.owner
  const refresh = filters.refresh === 'true' || filters.refresh === '1'
  const localKey = `${owner.id}:${baseFiltersKey(filters, input.allowedAccountIds)}:${filters.opportunityType ?? ''}:${filters.priority ?? ''}:${filters.status ?? ''}:${filters.minConfidence ?? ''}:${filters.includeSuppressed ?? ''}`
  const version = await readSnapshotVersion(owner.id)
  const cacheKey = `${SNAPSHOT_CACHE_PREFIX}:${createHash('sha256').update(`${localKey}:${version}`).digest('hex')}`

  if (!refresh && !input.bypassCache) {
    const local = snapshotLocalCache.get(cacheKey)
    if (local && local.expiresAt > Date.now()) {
      return {
        ...local.snapshot,
        performance: { ...local.snapshot.performance, cacheStatus: 'HIT', cacheSource: 'memory' },
      }
    }
    try {
      const redis = await getSharedRedis()
      if (redis) {
        const raw = await redis.get(cacheKey)
        if (raw) {
          const snapshot = JSON.parse(raw) as IntelligenceSnapshot
          snapshotLocalCache.set(cacheKey, { expiresAt: Date.now() + config.cacheTtlSeconds * 1000, snapshot })
          return {
            ...snapshot,
            performance: { ...snapshot.performance, cacheStatus: 'HIT', cacheSource: 'redis' },
          }
        }
      }
    } catch {
      // proceed with fresh computation
    }
  }

  const dataset = await loadIntelligenceDataset({
    owner,
    filters,
    config,
    allowedAccountIds: input.allowedAccountIds,
    restrictOptionsToScope: input.restrictOptionsToScope,
    now,
    env,
  })
  const computed = await runComputation(dataset, config, now)

  const ids = computed.opportunities.map(item => item.id)
  const states = ids.length > 0
    ? await prisma.intelligenceRecommendation.findMany({
        where: { ownerId: owner.id, recommendationId: { in: ids } },
        select: {
          recommendationId: true, status: true, evidenceHash: true,
          reviewedAt: true, completedAt: true, title: true, summary: true,
          action: true, score: true, priority: true, linkedContentId: true,
          expiresAt: true, metadata: true,
        },
      })
    : []
  const stateMap = new Map<string, ReviewStateRecord>()
  for (const row of states) {
    const note = (row.metadata as { reviewNote?: string } | null)?.reviewNote ?? null
    stateMap.set(row.recommendationId, {
      recommendationId: row.recommendationId,
      status: row.status as IntelligenceStatus,
      evidenceHash: row.evidenceHash,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      title: row.title,
      summary: row.summary,
      action: row.action,
      score: row.score,
      priority: row.priority,
      linkedContentId: row.linkedContentId,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      reviewNote: note,
    })
  }
  const merged = mergeReviewStates({
    opportunities: computed.opportunities,
    states: stateMap,
    config,
    now,
  })

  const [reviewEvents, reviewOutcomes] = await Promise.all([
    loadReviewHistory(owner.id, 60),
    loadReviewOutcomes(owner.id, 60),
  ])

  const allOpportunities = merged.opportunities
  const active = allOpportunities.filter(activeOpportunity)
  const highPriority = active.filter(item => item.priority === 'critical' || item.priority === 'high').length
  const suppressed = allOpportunities.filter(item => item.suppressed)
  const reviewCounts = Object.fromEntries(INTELLIGENCE_STATUSES.map(status => [status, 0])) as Record<IntelligenceStatus, number>
  for (const item of allOpportunities) reviewCounts[item.status] = (reviewCounts[item.status] ?? 0) + 1

  const coverageContentWithMetrics = dataset.content.filter(item => item.metricCount > 0).length
  const coverage = {
    accountsTotal: dataset.accounts.length,
    accountsAvailable: dataset.accounts.filter(account => account.capabilityStatus === 'available').length,
    accountsBlocked: dataset.accounts.filter(account => account.capabilityStatus !== 'available').length,
    accountsStale: dataset.accounts.filter(account => account.isStale).length,
    accountsNeverSynced: dataset.accounts.filter(account => !account.lastSuccessAt).length,
    accountsError: dataset.accounts.filter(account => account.lastErrorCode && (!account.lastSuccessAt || (account.lastErrorAt ?? '') > account.lastSuccessAt)).length,
    contentTotal: dataset.content.length,
    contentWithMetrics: coverageContentWithMetrics,
    contentWithoutMetrics: dataset.content.length - coverageContentWithMetrics,
    contentCoveragePercent: dataset.content.length > 0 ? round((coverageContentWithMetrics / dataset.content.length) * 100, 1) : null,
    earliestContentAt: dataset.contentWindow.oldestPublishedAt,
    latestContentAt: dataset.contentWindow.newestPublishedAt,
    ga4Status: {
      included: false,
      reason: 'GA4 traffic/conversion access is permission-blocked (configured:false); no GA4 data is included in intelligence.',
    },
    caveats: [
      'Missing provider metrics are null/absent and never converted to zero.',
      'Content metrics are latest provider lifetime snapshots bounded by the configured content limit.',
      'Combined follower totals are sums across accounts, not deduplicated people.',
    ],
  }

  const deterministicSummary = buildDeterministicSummary({
    active: active.length,
    high: highPriority,
    repurposingEligible: computed.repurposing.candidates.filter(item => item.eligible).length,
    topicCount: computed.topics.items.length,
    anomalyCount: computed.anomalies.items.length,
    suppressedAnomalyCount: computed.anomalies.suppressed.length,
    growthSignalCount: computed.growth.observations.filter(item => item.material).length,
    accountCount: dataset.accounts.length,
    contentCount: dataset.content.length,
    coveragePercent: coverage.contentCoveragePercent,
  })

  const aiPacket: AiRequestPacket = {
    dataOrigin: dataset.dataOrigin,
    brandNames: [...new Set(dataset.accounts.map(account => account.brandName).filter((value): value is string => Boolean(value)))].slice(0, 12),
    counts: {
      activeOpportunities: active.length,
      highPriority,
      repurposing: computed.repurposing.candidates.filter(item => item.eligible).length,
      anomalies: computed.anomalies.items.length,
      growth: computed.growth.observations.filter(item => item.material).length,
    },
    opportunities: allOpportunities
      .filter(item => !item.suppressed && ['NEW', 'REVIEWED', 'ACCEPTED'].includes(item.status))
      .slice(0, Math.max(0, config.ai.maxOpportunities))
      .map(item => ({
        recommendationId: item.id,
        type: item.opportunityType,
        title: item.title,
        summary: item.summary,
        action: item.action,
        priority: item.priority,
        confidence: item.confidence,
        evidencePeriod: item.evidencePeriod,
        metrics: item.supportingMetrics.slice(0, 12).map(metric => ({ key: metric.key, value: metric.value })),
        limitations: item.limitations.slice(0, 6),
        excerpt: item.originalContent?.captionExcerpt ?? null,
      })),
  }
  const ai: AiEnrichment = await enrichIntelligenceWithAi({
    packet: aiPacket,
    config,
    env,
    deterministicSummary,
  })

  const snapshot: IntelligenceSnapshot = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    dataOrigin: dataset.dataOrigin,
    filters: normalizeSnapshotFilters(filters),
    period: dataset.period,
    contentWindow: dataset.contentWindow,
    scope: {
      accountCount: dataset.accounts.length,
      brandId: dataset.selectedBrand?.id ?? null,
      brandName: dataset.selectedBrand?.name ?? null,
      platform: dataset.selectedPlatform,
      accountId: dataset.selectedAccount?.id ?? null,
      accountName: dataset.selectedAccount?.name ?? null,
      brandCount: dataset.brands.filter(brand => brand.accountCount > 0).length,
      platformCount: new Set(dataset.accounts.map(account => account.platform)).size,
    },
    coverage,
    overview: {
      activeOpportunityCount: active.length,
      highPriorityCount: highPriority,
      repurposingCandidateCount: computed.repurposing.candidates.filter(item => item.eligible).length,
      topicCount: computed.topics.items.length,
      anomalyCount: computed.anomalies.items.length,
      suppressedAnomalyCount: computed.anomalies.suppressed.length,
      growthSignalCount: computed.growth.observations.filter(item => item.material).length,
      reviewCounts,
      executiveSummary: ai.executiveSummary || deterministicSummary,
    },
    opportunities: filterOpportunities(allOpportunities, filters),
    suppressedOpportunityCount: suppressed.length,
    insufficientEvidenceCount: computed.insufficientEvidenceCount,
    repurposing: {
      candidates: computed.repurposing.candidates.map(item => ({
        ...item,
        evidenceHash: createHash('sha256').update(JSON.stringify({
          contentId: item.contentId, snapshotDate: item.snapshotDate, metrics: item.metrics,
        })).digest('hex').slice(0, 32),
      })),
      duplicateGroups: computed.repurposing.duplicateGroups,
      timeSensitiveWarnings: computed.repurposing.timeSensitiveWarnings,
      config: {
        cooldownDays: config.cooldownDays,
        minAgeDaysForEvergreen: config.minAgeDaysForEvergreen,
        highPerformerMultiplier: config.highPerformerMultiplier,
      },
      caveats: computed.repurposing.caveats,
    },
    topics: {
      classifierVersion: computed.topics.classifierVersion,
      items: computed.topics.items,
      underrepresented: computed.topics.underrepresented,
      brandCategories: computed.topics.brandCategories,
      caveats: computed.topics.caveats,
    },
    timeFormat: computed.timeFormat,
    growth: computed.growth,
    anomalies: computed.anomalies,
    reviewHistory: reviewEvents,
    reviewOutcomes,
    scoring: {
      weights: config.weights,
      method: 'weighted average of available transparent components; missing components excluded (never zero); sufficient-evidence gate requires minimum available components + confidence',
      sufficientEvidenceGate: {
        minAvailableComponents: config.minAvailableComponents,
        minConfidence: config.minConfidence,
      },
      weightSource: config.weightSource,
      caveats: [
        'Proposed initial weights (engagement 30%, relevance 25%, freshness 15%, distribution 15%, confidence 15%) are transparent defaults and not validated predictive coefficients.',
        'Weights are configurable via ANALYTICS_INTELLIGENCE_SCORING_WEIGHTS; acceptance/rejection reviews never self-modify weights.',
        'Scores rank evidence for owner review; they are not probabilities or forecasts.',
      ],
    },
    ai,
    performance: {
      buildDurationMs: 0,
      queryDurationMs: dataset.queryDurationMs,
      analysisDurationMs: computed.analysisDurationMs,
      contentScanned: dataset.content.length,
      dailyRowsScanned: dataset.dailyRowsScanned,
      cacheStatus: refresh || input.bypassCache ? 'BYPASS' : 'MISS',
      cacheSource: null,
      generatedAt: now.toISOString(),
    },
    options: {
      brands: dataset.brands,
      platforms: [...new Set(dataset.allAccounts.map(account => account.platform))].sort(),
      accounts: dataset.allAccounts,
      opportunityTypes: OPPORTUNITY_TYPES,
      priorities: ['critical', 'high', 'medium', 'low', 'insufficient_evidence'],
      statuses: INTELLIGENCE_STATUSES,
    },
  }
  snapshot.performance.buildDurationMs = Math.round(performance.now() - startedAt)

  if (!refresh && !input.bypassCache) {
    if (snapshotLocalCache.size >= SNAPSHOT_CACHE_MAX) {
      const first = snapshotLocalCache.keys().next().value
      if (first !== undefined) snapshotLocalCache.delete(first)
    }
    snapshotLocalCache.set(cacheKey, {
      expiresAt: Date.now() + config.cacheTtlSeconds * 1000,
      snapshot,
    })
    try {
      const redis = await getSharedRedis()
      if (redis) await redis.set(cacheKey, JSON.stringify(snapshot), 'EX', config.cacheTtlSeconds)
    } catch {
      // best effort cache persistence
    }
  }
  return snapshot
}

// ─── Owner review lifecycle ──────────────────────────────────────────────────

export const REVIEW_ACTIONS = ['REVIEWED', 'ACCEPTED', 'REJECTED', 'DISMISSED', 'COMPLETED'] as const
export type ReviewAction = typeof REVIEW_ACTIONS[number]

export function isReviewAction(value: unknown): value is ReviewAction {
  return typeof value === 'string' && (REVIEW_ACTIONS as readonly string[]).includes(value)
}

export async function loadReviewHistory(ownerId: string, limit = 60): Promise<ReviewEventRecord[]> {
  const rows = await prisma.intelligenceReviewEvent.findMany({
    where: { ownerId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(200, Math.max(1, limit)),
  })
  return rows.map(row => ({
    id: row.id,
    recommendationId: row.recommendationId,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    note: row.note,
    evidenceHash: row.evidenceHash,
    actorType: row.actorType,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
  }))
}

async function latestMetricsForContent(contentIds: string[]): Promise<Map<string, Partial<Record<string, number>>>> {
  const out = new Map<string, Partial<Record<string, number>>>()
  if (contentIds.length === 0) return out
  const rows = await prisma.$queryRaw<Array<{ contentId: string; metricKey: string; value: number | string }>>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (s."contentId", s."metricKey", s."providerMetric")
        s."contentId", s."metricKey", s."providerMetric", s.value
      FROM "ContentMetricSnapshot" s
      WHERE s."contentId" IN (${Prisma.join(contentIds)})
      ORDER BY s."contentId", s."metricKey", s."providerMetric", s."snapshotDate" DESC, s."capturedAt" DESC
    )
    SELECT "contentId", "metricKey",
      CASE WHEN "metricKey" = 'ENGAGEMENT_RATE' THEN MAX(value) ELSE SUM(value) END::float8 AS value
    FROM latest
    GROUP BY "contentId", "metricKey"
  `)
  for (const row of rows) {
    const value = Number(row.value)
    if (!Number.isFinite(value)) continue
    if (!out.has(row.contentId)) out.set(row.contentId, {})
    out.get(row.contentId)![row.metricKey] = value
  }
  return out
}

export async function loadReviewOutcomes(ownerId: string, limit = 60): Promise<ReviewOutcome[]> {
  const rows = await prisma.intelligenceRecommendation.findMany({
    where: { ownerId, status: { in: ['REVIEWED', 'ACCEPTED', 'REJECTED', 'DISMISSED', 'COMPLETED', 'EXPIRED'] } },
    orderBy: [{ reviewedAt: 'desc' }, { updatedAt: 'desc' }],
    take: Math.min(200, Math.max(1, limit)),
  })
  const contentIds = rows.map(row => row.linkedContentId).filter((value): value is string => Boolean(value))
  const metrics = await latestMetricsForContent(contentIds)
  const contents = contentIds.length > 0
    ? await prisma.analyticsContent.findMany({
        where: { id: { in: contentIds } },
        select: {
          id: true,
          postTarget: {
            select: {
              status: true,
              post: { select: { status: true, publishedAt: true } },
              externalUrl: true,
            },
          },
        },
      })
    : []
  const contentById = new Map(contents.map(content => [content.id, content]))
  return rows.map(row => {
    const content = row.linkedContentId ? contentById.get(row.linkedContentId) : undefined
    const post = content?.postTarget?.post
    return {
      recommendationId: row.recommendationId,
      title: row.title,
      type: row.recommendationType,
      status: row.status as IntelligenceStatus,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      linkedContentId: row.linkedContentId,
      subsequentMetrics: row.linkedContentId ? (metrics.get(row.linkedContentId) ?? null) : null,
      linkedPostStatus: post?.status ?? content?.postTarget?.status ?? null,
      linkedPostPublishedAt: post?.publishedAt ? post.publishedAt.toISOString() : null,
      linkedPostUrl: content?.postTarget?.externalUrl ?? null,
      note: row.status === 'ACCEPTED'
        ? 'Accepted recommendation is an owner review state only; it does not publish content or change schedules.'
        : 'Subsequent content metrics are descriptive only; no causal uplift is claimed.',
    }
  })
}

async function findCurrentOpportunity(input: {
  owner: { id: string; email?: string | null; name?: string | null }
  recommendationId: string
  now: Date
  env: Record<string, string | undefined>
  config: IntelligenceConfig
}): Promise<{
  recommendation: Opportunity | null
  existing: Awaited<ReturnType<typeof prisma.intelligenceRecommendation.findUnique>>
}> {
  const existing = await prisma.intelligenceRecommendation.findUnique({
    where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId: input.recommendationId } },
  })
  // Rebuild deterministic snapshot to validate ownership/scope and get current evidence.
  const snapshot = await buildIntelligenceSnapshot({
    owner: input.owner,
    env: input.env,
    config: input.config,
    now: input.now,
    bypassCache: true,
    filters: { includeSuppressed: 'true' },
  })
  const found = snapshot.opportunities.find(item => item.id === input.recommendationId) ?? null
  return { recommendation: found, existing }
}

export async function reviewIntelligenceRecommendation(input: {
  owner: { id: string; email?: string | null; name?: string | null }
  recommendationId: string
  action: ReviewAction
  note?: string | null
  now?: Date
  env?: Record<string, string | undefined>
  config?: IntelligenceConfig
}): Promise<{
  ok: true
  recommendationId: string
  status: IntelligenceStatus
  previousStatus: string | null
  reviewedAt: string | null
  completedAt: string | null
  event: ReviewEventRecord | null
  noPublish: true
}> {
  const env = input.env ?? process.env
  const config = input.config ?? getIntelligenceConfig(env)
  const now = input.now ?? new Date()
  const note = (input.note ?? '').trim().slice(0, 1000) || null
  if (!isReviewAction(input.action)) {
    throw new IntelligenceServiceError('Invalid review action.', 'invalid_review_action', 400)
  }
  const recommendationId = input.recommendationId.trim()
  if (!recommendationId) {
    throw new IntelligenceServiceError('recommendationId is required.', 'recommendation_id_required', 400)
  }
  const { recommendation, existing } = await findCurrentOpportunity({
    owner: input.owner,
    recommendationId,
    now,
    env,
    config,
  })
  const fromStatus = existing?.status ?? null
  if (!recommendation && !existing) {
    throw new IntelligenceServiceError('Recommendation not found in the current owner snapshot.', 'recommendation_not_found', 404)
  }
  if (!recommendation && existing) {
    // The opportunity is no longer generated in the current snapshot (for
    // example the evidence no longer qualifies), but the owner may still
    // review the persisted recommendation. Only review state changes; no
    // metrics, scores, permissions or publishing side effects are altered.
    const status = input.action
    const reviewedAt = now
    const completedAt = status === 'COMPLETED' ? now : existing.completedAt
    const metadata = {
      ...((existing.metadata as Record<string, unknown> | null) ?? {}),
      reviewNote: note ?? ((existing.metadata as { reviewNote?: string | null } | null)?.reviewNote ?? null),
    }
    const saved = await prisma.$transaction(async tx => {
      const rec = await tx.intelligenceRecommendation.update({
        where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId } },
        data: { status, reviewedAt, completedAt, metadata },
      })
      let event = null
      if (fromStatus !== status) {
        event = await tx.intelligenceReviewEvent.create({
          data: {
            ownerId: input.owner.id,
            recommendationId,
            fromStatus,
            toStatus: status,
            note,
            evidenceHash: existing.evidenceHash,
            actorType: 'OWNER',
            actorId: input.owner.id,
            metadata: {
              recommendationType: existing.recommendationType,
              brandId: existing.brandId,
              score: existing.score,
              confidence: existing.confidence,
              noPublish: true,
            },
          },
        })
      }
      return { rec, event }
    })
    await bumpIntelligenceVersion(input.owner.id)
    return {
      ok: true,
      recommendationId,
      status: saved.rec.status as IntelligenceStatus,
      previousStatus: fromStatus,
      reviewedAt: saved.rec.reviewedAt ? saved.rec.reviewedAt.toISOString() : null,
      completedAt: saved.rec.completedAt ? saved.rec.completedAt.toISOString() : null,
      event: saved.event ? {
        id: saved.event.id,
        recommendationId: saved.event.recommendationId,
        fromStatus: saved.event.fromStatus,
        toStatus: saved.event.toStatus,
        note: saved.event.note,
        evidenceHash: saved.event.evidenceHash,
        actorType: saved.event.actorType,
        actorId: saved.event.actorId,
        createdAt: saved.event.createdAt.toISOString(),
      } : null,
      noPublish: true,
    }
  }
  const activeRecommendation = recommendation as Opportunity
  const linkedContentId = activeRecommendation.linkedContentId
  const linkedPost = linkedContentId
    ? await prisma.analyticsContent.findUnique({
        where: { id: linkedContentId },
        select: { postTarget: { select: { postId: true } } },
      })
    : null
  const status = input.action
  const reviewedAt = now
  const completedAt = status === 'COMPLETED' ? now : (existing?.completedAt ?? null)
  const metadata = {
    ...((existing?.metadata as Record<string, unknown> | null) ?? {}),
    reviewNote: note ?? ((existing?.metadata as { reviewNote?: string | null } | null)?.reviewNote ?? null),
    recommendation: {
      type: activeRecommendation.opportunityType,
      brandId: activeRecommendation.brandId,
      accountId: activeRecommendation.accountId,
      platform: activeRecommendation.platform,
      evidencePeriod: activeRecommendation.evidencePeriod,
      expiresAt: activeRecommendation.expiresAt,
      reviewDate: activeRecommendation.reviewDate,
      limitations: activeRecommendation.limitations,
    },
  }
  const saved = await prisma.$transaction(async tx => {
    const rec = await tx.intelligenceRecommendation.upsert({
      where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId } },
      create: {
        ownerId: input.owner.id,
        recommendationId,
        recommendationType: activeRecommendation.opportunityType,
        brandId: activeRecommendation.brandId,
        brandKey: activeRecommendation.brandKey,
        brandName: activeRecommendation.brandName,
        accountId: activeRecommendation.accountId,
        platform: activeRecommendation.platform,
        title: activeRecommendation.title,
        summary: activeRecommendation.summary,
        action: activeRecommendation.action,
        status,
        evidenceHash: activeRecommendation.evidenceHash,
        score: activeRecommendation.score,
        confidence: activeRecommendation.confidence,
        priority: activeRecommendation.priority,
        evidence: serializeEvidence(activeRecommendation) as unknown as object,
        firstSeenAt: now,
        lastSeenAt: now,
        reviewedAt,
        completedAt,
        expiresAt: new Date(activeRecommendation.expiresAt),
        linkedContentId,
        linkedPostId: linkedPost?.postTarget?.postId ?? null,
        metadata,
      },
      update: {
        status,
        evidenceHash: activeRecommendation.evidenceHash,
        score: activeRecommendation.score,
        confidence: activeRecommendation.confidence,
        priority: activeRecommendation.priority,
        title: activeRecommendation.title,
        summary: activeRecommendation.summary,
        action: activeRecommendation.action,
        evidence: serializeEvidence(activeRecommendation) as unknown as object,
        lastSeenAt: now,
        reviewedAt,
        completedAt,
        expiresAt: new Date(activeRecommendation.expiresAt),
        linkedContentId,
        linkedPostId: linkedPost?.postTarget?.postId ?? null,
        metadata,
      },
    })
    let event = null
    if (fromStatus !== status) {
      event = await tx.intelligenceReviewEvent.create({
        data: {
          ownerId: input.owner.id,
          recommendationId,
          fromStatus,
          toStatus: status,
          note,
          evidenceHash: activeRecommendation.evidenceHash,
          actorType: 'OWNER',
          actorId: input.owner.id,
          metadata: {
            recommendationType: activeRecommendation.opportunityType,
            brandId: activeRecommendation.brandId,
            score: activeRecommendation.score,
            confidence: activeRecommendation.confidence,
            noPublish: true,
          },
        },
      })
    }
    return { rec, event }
  })
  await bumpIntelligenceVersion(input.owner.id)
  return {
    ok: true,
    recommendationId,
    status: saved.rec.status as IntelligenceStatus,
    previousStatus: fromStatus,
    reviewedAt: saved.rec.reviewedAt ? saved.rec.reviewedAt.toISOString() : null,
    completedAt: saved.rec.completedAt ? saved.rec.completedAt.toISOString() : null,
    event: saved.event ? {
      id: saved.event.id,
      recommendationId: saved.event.recommendationId,
      fromStatus: saved.event.fromStatus,
      toStatus: saved.event.toStatus,
      note: saved.event.note,
      evidenceHash: saved.event.evidenceHash,
      actorType: saved.event.actorType,
      actorId: saved.event.actorId,
      createdAt: saved.event.createdAt.toISOString(),
    } : null,
    noPublish: true,
  }
}

/**
 * Batch/scheduled refresh: computes and stores NEW lifecycle rows for the
 * owner's deterministic opportunities and expires stale open rows. Never
 * publishes content, never sends notifications, and never changes scoring.
 */
export async function refreshIntelligenceForOwner(input: {
  owner: { id: string; email?: string | null; name?: string | null }
  now?: Date
  env?: Record<string, string | undefined>
  includeAi?: boolean
}): Promise<{
  ownerId: string
  opportunities: number
  created: number
  expired: number
  buildDurationMs: number
}> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  // Disable AI in batch refresh unless explicitly requested by caller; the
  // owner-facing snapshot still previews AI on demand when configured.
  const baseConfig = getIntelligenceConfig(env)
  const config = input.includeAi === false
    ? { ...baseConfig, ai: { ...baseConfig.ai, enabled: false } }
    : baseConfig
  const snapshot = await buildIntelligenceSnapshot({
    owner: input.owner,
    env,
    config,
    now,
    bypassCache: true,
    filters: { includeSuppressed: 'true' },
  })
  const opportunities = snapshot.opportunities
  let created = 0
  for (const item of opportunities) {
    const existing = await prisma.intelligenceRecommendation.findUnique({
      where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId: item.id } },
      select: { id: true, status: true, linkedContentId: true },
    })
    if (!existing) {
      await prisma.intelligenceRecommendation.create({
        data: {
          ownerId: input.owner.id,
          recommendationId: item.id,
          recommendationType: item.opportunityType,
          brandId: item.brandId,
          brandKey: item.brandKey,
          brandName: item.brandName,
          accountId: item.accountId,
          platform: item.platform,
          title: item.title,
          summary: item.summary,
          action: item.action,
          status: item.status === 'EXPIRED' ? 'EXPIRED' : 'NEW',
          evidenceHash: item.evidenceHash,
          score: item.score,
          confidence: item.confidence,
          priority: item.priority,
          evidence: serializeEvidence(item) as unknown as object,
          firstSeenAt: now,
          lastSeenAt: now,
          expiresAt: new Date(item.expiresAt),
          linkedContentId: item.linkedContentId,
          metadata: {
            recommendation: {
              type: item.opportunityType,
              brandId: item.brandId,
              accountId: item.accountId,
              platform: item.platform,
              evidencePeriod: item.evidencePeriod,
              reviewDate: item.reviewDate,
            },
          },
        },
      })
      created++
    } else {
      await prisma.intelligenceRecommendation.update({
        where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId: item.id } },
        data: {
          lastSeenAt: now,
          ...(existing.status === 'NEW' ? {
            evidenceHash: item.evidenceHash,
            score: item.score,
            confidence: item.confidence,
            priority: item.priority,
            title: item.title,
            summary: item.summary,
            action: item.action,
            evidence: serializeEvidence(item) as unknown as object,
            expiresAt: new Date(item.expiresAt),
          } : {}),
        },
      })
    }
  }
  const expirable = await prisma.intelligenceRecommendation.findMany({
    where: {
      ownerId: input.owner.id,
      status: { in: ['NEW', 'REVIEWED', 'ACCEPTED'] },
      expiresAt: { lt: now },
    },
    select: { recommendationId: true, status: true, evidenceHash: true },
  })
  let expired = 0
  for (const row of expirable) {
    const nextStatus = 'EXPIRED'
    await prisma.$transaction(async tx => {
      await tx.intelligenceRecommendation.update({
        where: { ownerId_recommendationId: { ownerId: input.owner.id, recommendationId: row.recommendationId } },
        data: { status: nextStatus },
      })
      await tx.intelligenceReviewEvent.create({
        data: {
          ownerId: input.owner.id,
          recommendationId: row.recommendationId,
          fromStatus: row.status,
          toStatus: nextStatus,
          note: 'Expired automatically at end of review window.',
          evidenceHash: row.evidenceHash,
          actorType: 'SYSTEM',
        },
      })
    })
    expired++
  }
  await bumpIntelligenceVersion(input.owner.id)
  return {
    ownerId: input.owner.id,
    opportunities: opportunities.length,
    created,
    expired,
    buildDurationMs: snapshot.performance.buildDurationMs,
  }
}

export async function runScheduledIntelligenceRefresh(input: {
  now?: Date
  env?: Record<string, string | undefined>
  maxOwners?: number
} = {}): Promise<{
  owners: number
  opportunities: number
  created: number
  expired: number
  durationMs: number
  truncated: boolean
  errors: number
}> {
  const startedAt = performance.now()
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const config = getIntelligenceConfig(env)
  const maxOwners = Math.min(input.maxOwners ?? config.maxOwnersPerRun, 500)
  const rows = await prisma.socialAccount.findMany({
    where: { isActive: true },
    select: { userId: true },
    distinct: ['userId'],
    orderBy: { userId: 'asc' },
    take: maxOwners + 1,
  })
  const truncated = rows.length > maxOwners
  const owners = rows.slice(0, maxOwners)
  let opportunities = 0
  let created = 0
  let expired = 0
  let errors = 0
  for (const row of owners) {
    const owner = await prisma.user.findUnique({
      where: { id: row.userId },
      select: { id: true, email: true, name: true },
    })
    if (!owner) continue
    try {
      const result = await refreshIntelligenceForOwner({ owner, now, env, includeAi: false })
      opportunities += result.opportunities
      created += result.created
      expired += result.expired
    } catch (error) {
      errors++
      console.error(`[Intelligence] refresh failed for owner ${owner.id}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  return {
    owners: owners.length,
    opportunities,
    created,
    expired,
    errors,
    truncated,
    durationMs: Math.round(performance.now() - startedAt),
  }
}

export { IntelligenceQueryError }
