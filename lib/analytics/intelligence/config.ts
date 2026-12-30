import type { ScoreComponent } from './types'

export type ScoringWeightKey = ScoreComponent['key']

/**
 * Proposed initial weights — NOT validated coefficients. They are transparent,
 * configurable (ANALYTICS_INTELLIGENCE_SCORING_WEIGHTS), and never mutate
 * automatically based on owner reviews.
 */
export const DEFAULT_SCORING_WEIGHTS: Record<ScoringWeightKey, number> = {
  engagement: 0.30,
  relevance: 0.25,
  freshness: 0.15,
  distribution: 0.15,
  confidence: 0.15,
}

export const SCORING_WEIGHT_KEYS: ScoringWeightKey[] = [
  'engagement',
  'relevance',
  'freshness',
  'distribution',
  'confidence',
]

export interface IntelligenceConfig {
  timezone: 'UTC'
  maxContent: number
  cacheTtlSeconds: number
  minSample: number
  minCoveragePercent: number
  minAvailableComponents: number
  minConfidence: number
  confidenceThreshold: number
  cooldownDays: number
  minAgeDaysForEvergreen: number
  highPerformerMultiplier: number
  opportunityExpiryDays: number
  reviewDateDays: number
  completedSuppressionDays: number
  maxOpportunities: number
  anomalyRobustZ: number
  anomalyRelativeChange: number
  anomalyMinBaselineSamples: number
  anomalyMinAbsoluteValue: number
  anomalyBaselineDays: number
  anomalyRecentDays: number
  growthMaterialPercent: number
  growthMinBaseline: number
  maxOwnersPerRun: number
  weights: Record<ScoringWeightKey, number>
  weightSource: 'default' | 'env'
  ai: {
    enabled: boolean
    freeOnly: boolean
    provider: string | null
    model: string | null
    endpoint: string | null
    apiKey: string | null
    maxOpportunities: number
    maxTokens: number
    timeoutMs: number
    retries: number
    cacheTtlSeconds: number
    allowedProviders: string[]
  }
}

function finiteNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function integer(raw: string | undefined, fallback: number, min: number, max: number): number {
  return Math.floor(finiteNumber(raw, fallback, min, max))
}

export const AI_FREE_ONLY_PROVIDERS = ['opencode-free', 'openclaw-free', 'local'] as const

export function parseScoringWeights(
  env: Record<string, string | undefined> = process.env,
): { weights: Record<ScoringWeightKey, number>; source: 'default' | 'env' } {
  const raw = env.ANALYTICS_INTELLIGENCE_SCORING_WEIGHTS?.trim()
  if (!raw) return { weights: { ...DEFAULT_SCORING_WEIGHTS }, source: 'default' }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { weights: { ...DEFAULT_SCORING_WEIGHTS }, source: 'default' }
    }
    const input = parsed as Record<string, unknown>
    const weights = { ...DEFAULT_SCORING_WEIGHTS }
    let total = 0
    for (const key of SCORING_WEIGHT_KEYS) {
      const value = input[key]
      if (value === undefined) continue
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
        return { weights: { ...DEFAULT_SCORING_WEIGHTS }, source: 'default' }
      }
      weights[key] = value
      total += value
    }
    if (total <= 0) return { weights: { ...DEFAULT_SCORING_WEIGHTS }, source: 'default' }
    for (const key of SCORING_WEIGHT_KEYS) weights[key] = weights[key] / total
    return { weights, source: 'env' }
  } catch {
    return { weights: { ...DEFAULT_SCORING_WEIGHTS }, source: 'default' }
  }
}

export function getIntelligenceConfig(env: Record<string, string | undefined> = process.env): IntelligenceConfig {
  const scoring = parseScoringWeights(env)
  const provider = env.ANALYTICS_INTELLIGENCE_AI_PROVIDER?.trim().toLowerCase() || null
  const freeOnlyRaw = env.ANALYTICS_INTELLIGENCE_AI_FREE_ONLY
  // FREE_ONLY must be explicitly enabled or unset (default true) — setting it
  // to anything other than "true"/"1"/unset disables AI entirely.
  const freeOnly = freeOnlyRaw === undefined || freeOnlyRaw === '' || freeOnlyRaw === 'true' || freeOnlyRaw === '1'
  const providerAllowed = provider !== null && (AI_FREE_ONLY_PROVIDERS as readonly string[]).includes(provider)
  const endpoint = env.ANALYTICS_INTELLIGENCE_AI_ENDPOINT?.trim() || null
  const model = env.ANALYTICS_INTELLIGENCE_AI_MODEL?.trim() || null
  const aiEnabledRequested = env.ANALYTICS_INTELLIGENCE_AI_ENABLED === 'true'
  return {
    timezone: 'UTC',
    maxContent: integer(env.ANALYTICS_INTELLIGENCE_MAX_CONTENT, 2000, 50, 10000),
    cacheTtlSeconds: integer(env.ANALYTICS_INTELLIGENCE_CACHE_TTL_SECONDS, 300, 10, 3600),
    minSample: integer(env.ANALYTICS_INTELLIGENCE_MIN_SAMPLE, 5, 2, 100),
    minCoveragePercent: finiteNumber(env.ANALYTICS_INTELLIGENCE_MIN_COVERAGE_PERCENT, 60, 0, 100),
    minAvailableComponents: integer(env.ANALYTICS_INTELLIGENCE_MIN_COMPONENTS, 2, 1, 5),
    minConfidence: finiteNumber(env.ANALYTICS_INTELLIGENCE_MIN_CONFIDENCE, 0.35, 0, 1),
    confidenceThreshold: finiteNumber(env.ANALYTICS_INTELLIGENCE_CONFIDENCE_THRESHOLD, 0.5, 0, 1),
    cooldownDays: integer(env.ANALYTICS_INTELLIGENCE_COOLDOWN_DAYS, 90, 0, 730),
    minAgeDaysForEvergreen: integer(env.ANALYTICS_INTELLIGENCE_EVERGREEN_AGE_DAYS, 90, 7, 730),
    highPerformerMultiplier: finiteNumber(env.ANALYTICS_INTELLIGENCE_HIGH_PERFORMER_MULTIPLIER, 1.5, 1, 5),
    opportunityExpiryDays: integer(env.ANALYTICS_INTELLIGENCE_EXPIRY_DAYS, 14, 1, 90),
    reviewDateDays: integer(env.ANALYTICS_INTELLIGENCE_REVIEW_DAYS, 7, 1, 90),
    completedSuppressionDays: integer(env.ANALYTICS_INTELLIGENCE_COMPLETED_SUPPRESSION_DAYS, 30, 0, 365),
    maxOpportunities: integer(env.ANALYTICS_INTELLIGENCE_MAX_OPPORTUNITIES, 60, 5, 300),
    anomalyRobustZ: finiteNumber(env.ANALYTICS_INTELLIGENCE_ANOMALY_Z, 3.5, 1, 10),
    anomalyRelativeChange: finiteNumber(env.ANALYTICS_INTELLIGENCE_ANOMALY_RELATIVE, 0.5, 0.1, 5),
    anomalyMinBaselineSamples: integer(env.ANALYTICS_INTELLIGENCE_ANOMALY_MIN_SAMPLES, 10, 4, 60),
    anomalyMinAbsoluteValue: finiteNumber(env.ANALYTICS_INTELLIGENCE_ANOMALY_MIN_ABS, 10, 0, 100000),
    anomalyBaselineDays: integer(env.ANALYTICS_INTELLIGENCE_ANOMALY_BASELINE_DAYS, 28, 7, 180),
    anomalyRecentDays: integer(env.ANALYTICS_INTELLIGENCE_ANOMALY_RECENT_DAYS, 7, 1, 30),
    growthMaterialPercent: finiteNumber(env.ANALYTICS_INTELLIGENCE_GROWTH_MATERIAL_PCT, 15, 1, 1000),
    growthMinBaseline: finiteNumber(env.ANALYTICS_INTELLIGENCE_GROWTH_MIN_BASELINE, 20, 0, 100000),
    maxOwnersPerRun: integer(env.ANALYTICS_INTELLIGENCE_MAX_OWNERS_PER_RUN, 25, 1, 500),
    weights: scoring.weights,
    weightSource: scoring.source,
    ai: {
      enabled: aiEnabledRequested && freeOnly && providerAllowed && Boolean(endpoint) && Boolean(model),
      freeOnly,
      provider,
      model,
      endpoint,
      apiKey: env.ANALYTICS_INTELLIGENCE_AI_API_KEY?.trim() || null,
      maxOpportunities: integer(env.ANALYTICS_INTELLIGENCE_AI_MAX_OPPORTUNITIES, 5, 0, 25),
      maxTokens: integer(env.ANALYTICS_INTELLIGENCE_AI_MAX_TOKENS, 400, 32, 2048),
      timeoutMs: integer(env.ANALYTICS_INTELLIGENCE_AI_TIMEOUT_MS, 12000, 1000, 60000),
      retries: integer(env.ANALYTICS_INTELLIGENCE_AI_RETRIES, 1, 0, 3),
      cacheTtlSeconds: integer(env.ANALYTICS_INTELLIGENCE_AI_CACHE_TTL_SECONDS, 86400, 60, 604800),
      allowedProviders: [...AI_FREE_ONLY_PROVIDERS],
    },
  }
}

export function aiDisabledReason(config: IntelligenceConfig, env: Record<string, string | undefined> = process.env): string | null {
  if (config.ai.enabled) return null
  if (env.ANALYTICS_INTELLIGENCE_AI_ENABLED !== 'true') return 'ai_not_enabled'
  if (!config.ai.freeOnly) return 'free_only_mode_required'
  if (!config.ai.provider || !config.ai.allowedProviders.includes(config.ai.provider)) return 'provider_not_in_free_allowlist'
  if (!config.ai.endpoint) return 'endpoint_not_configured'
  if (!config.ai.model) return 'model_not_configured'
  return 'ai_not_configured'
}
