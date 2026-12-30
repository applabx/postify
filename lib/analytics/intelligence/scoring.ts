import { createHash } from 'node:crypto'
import type { IntelligenceConfig } from './config'
import type { OpportunityPriority, ScoreBreakdown, ScoreComponent } from './types'

export interface ScoreInputs {
  engagement: { score: number | null; reason: string }
  relevance: { score: number | null; reason: string }
  freshness: { score: number | null; reason: string }
  distribution: { score: number | null; reason: string }
  confidence: { score: number | null; reason: string }
}

const COMPONENT_LABELS: Record<ScoreComponent['key'], string> = {
  engagement: 'Engagement evidence',
  relevance: 'Brand/topic relevance',
  freshness: 'Freshness',
  distribution: 'Distribution opportunity',
  confidence: 'Evidence confidence',
}

function clampUnit(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(1, value))
}

/**
 * Computes a transparent, configurable score. Missing components are `null`
 * and are EXCLUDED from the weighted average (never treated as zero). The
 * sufficient-evidence gate requires a minimum number of available components
 * and a minimum evidence confidence; failing the gate returns score=null.
 */
export function buildScoreBreakdown(input: {
  inputs: ScoreInputs
  weights: IntelligenceConfig['weights']
  minAvailableComponents: number
  minConfidence: number
}): ScoreBreakdown {
  const keys: ScoreComponent['key'][] = ['engagement', 'relevance', 'freshness', 'distribution', 'confidence']
  const components: ScoreComponent[] = keys.map(key => {
    const raw = input.inputs[key]
    const score = clampUnit(raw.score)
    const weight = Number.isFinite(input.weights[key]) ? Math.max(0, input.weights[key]) : 0
    return {
      key,
      label: COMPONENT_LABELS[key],
      weight,
      available: score !== null,
      score,
      weightedContribution: score === null ? null : score * weight,
      reason: raw.reason,
    }
  })
  const available = components.filter(component => component.available)
  const missingComponents = components.filter(component => !component.available).map(component => component.key)
  const availableWeight = available.reduce((sum, component) => sum + component.weight, 0)
  const weightedSum = available.reduce((sum, component) => sum + (component.score as number) * component.weight, 0)
  const rawScore = availableWeight > 0 ? weightedSum / availableWeight : null
  const confidence = input.inputs.confidence.score
  const confidenceAvailable = clampUnit(confidence) !== null

  let sufficientEvidence = true
  let gateReason: string | null = null
  if (available.length < input.minAvailableComponents) {
    sufficientEvidence = false
    gateReason = `insufficient_components:${available.length}/${input.minAvailableComponents}`
  } else if (!confidenceAvailable) {
    sufficientEvidence = false
    gateReason = 'missing_confidence_component'
  } else if ((confidence as number) < input.minConfidence) {
    sufficientEvidence = false
    gateReason = `confidence_below_gate:${(confidence as number).toFixed(2)}<${input.minConfidence}`
  } else if (rawScore === null) {
    sufficientEvidence = false
    gateReason = 'no_available_weighted_evidence'
  }

  return {
    weights: { ...input.weights },
    components,
    availableWeight,
    rawScore,
    score: sufficientEvidence && rawScore !== null ? Math.round(rawScore * 1000) / 1000 : null,
    sufficientEvidence,
    gateReason,
    missingComponents,
    caveats: [
      'Initial weights are proposed defaults, not validated predictive coefficients.',
      'Missing components reduce available weight and are never scored as zero.',
      'Scores rank deterministic evidence for owner review; they are not forecasts or probabilities of success.',
    ],
  }
}

export function priorityFromScore(score: number | null, confidence: number): OpportunityPriority {
  if (score === null) return 'insufficient_evidence'
  // Confidence acts as a cap: high scores with thin evidence cannot be critical.
  const capped = confidence < 0.5 ? Math.min(score, 0.64) : confidence < 0.65 ? Math.min(score, 0.79) : score
  if (capped >= 0.82) return 'critical'
  if (capped >= 0.65) return 'high'
  if (capped >= 0.45) return 'medium'
  return 'low'
}

export function priorityRank(priority: OpportunityPriority): number {
  switch (priority) {
    case 'critical': return 5
    case 'high': return 4
    case 'medium': return 3
    case 'low': return 2
    case 'insufficient_evidence': return 1
    default: return 0
  }
}

/** Pure deterministic material evidence hash (excludes generatedAt/text). */
export function hashEvidencePayload(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(sortValue(parts))).digest('hex').slice(0, 32)
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) out[key] = sortValue(record[key])
    return out
  }
  if (typeof value === 'number') return Math.round(value * 10000) / 10000
  return value
}

export function evidenceHashForOpportunity(input: {
  type: string
  brandId: string | null
  accountId: string | null
  contentId: string | null
  providerContentId: string | null
  canonicalUrl: string | null
  supportingMetrics: Array<{ key: string; value: number }>
  targetScope?: string | null
  extra?: Record<string, unknown>
}): string {
  return hashEvidencePayload({
    type: input.type,
    brandId: input.brandId,
    accountId: input.accountId,
    contentId: input.contentId,
    providerContentId: input.providerContentId,
    canonicalUrl: input.canonicalUrl,
    targetScope: input.targetScope ?? null,
    metrics: input.supportingMetrics
      .map(metric => ({ key: metric.key, value: metric.value }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    extra: input.extra ?? null,
  })
}
