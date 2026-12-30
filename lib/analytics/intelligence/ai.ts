import { createHash } from 'node:crypto'
import { z } from 'zod'
import { getSharedRedis } from '../../redis'
import { aiDisabledReason, type IntelligenceConfig } from './config'
import { sanitizeForAi } from './text'
import type { AiEnrichment } from './types'

export const AI_PROMPT_VERSION = 'intelligence-summary-v1'

export interface AiOpportunityPacket {
  recommendationId: string
  type: string
  title: string
  summary: string
  action: string
  priority: string
  confidence: number
  evidencePeriod: string
  metrics: Array<{ key: string; value: number }>
  limitations: string[]
  excerpt: string | null
}

export interface AiRequestPacket {
  dataOrigin: 'production' | 'fixture'
  brandNames: string[]
  counts: { activeOpportunities: number; highPriority: number; repurposing: number; anomalies: number; growth: number }
  opportunities: AiOpportunityPacket[]
}

export interface AiCacheAdapter {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSeconds: number): Promise<void>
}

const AiResponseSchema = z.object({
  executiveSummary: z.string().min(1).max(900),
  opportunitySummaries: z.array(z.object({
    recommendationId: z.string().min(1).max(160),
    summary: z.string().min(1).max(600),
    adaptations: z.array(z.string().min(1).max(240)).max(4).default([]),
    nextActions: z.array(z.string().min(1).max(240)).max(3).default([]),
  })).max(25).default([]),
})

const BLOCKED_AI_HOSTS = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.mistral.ai',
  'api.cohere.ai',
  'api.groq.com',
  'api.together.xyz',
  'openrouter.ai',
]

export function isBlockedPaidAiEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.toLowerCase()
    return BLOCKED_AI_HOSTS.some(blocked => host === blocked || host.endsWith(`.${blocked}`))
  } catch {
    return true
  }
}

function buildDefaultCache(): AiCacheAdapter {
  const local = new Map<string, { value: string; expiresAt: number }>()
  return {
    async get(key) {
      const entry = local.get(key)
      if (entry && entry.expiresAt > Date.now()) return entry.value
      if (entry) local.delete(key)
      try {
        const redis = await getSharedRedis()
        if (redis) return await redis.get(key)
      } catch {
        // best effort
      }
      return null
    },
    async set(key, value, ttlSeconds) {
      if (local.size > 200) {
        for (const [k, entry] of local) if (entry.expiresAt <= Date.now()) local.delete(k)
        while (local.size > 200) {
          const first = local.keys().next().value
          if (first === undefined) break
          local.delete(first)
        }
      }
      local.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 })
      try {
        const redis = await getSharedRedis()
        if (redis) await redis.set(key, value, 'EX', ttlSeconds)
      } catch {
        // best effort
      }
    },
  }
}

const defaultCache = buildDefaultCache()

function unsupportedNumbers(output: string, allowedNumbers: Set<string>): boolean {
  const matches = output.match(/\d+(?:[.,]\d+)?%?/g) ?? []
  for (const match of matches) {
    const clean = match.replace(/,/g, '')
    const withoutPercent = clean.replace(/%$/, '')
    if (!allowedNumbers.has(clean) && !allowedNumbers.has(withoutPercent)) return true
  }
  return false
}

function containsCausalPromise(output: string): boolean {
  return /\b(will\s+(?:increase|boost|grow|improve|drive)|guaranteed?\s+(?:lift|growth|success)|causes?\s|proves?\s|definitely\s+will)\b/i.test(output)
}

function collectAllowedNumbers(packet: AiRequestPacket): Set<string> {
  const values = new Set<string>()
  const add = (value: number) => {
    values.add(String(value))
    values.add(String(Math.round(value)))
    values.add(value.toFixed(1))
    values.add(value.toFixed(2))
  }
  for (const value of Object.values(packet.counts)) add(value)
  for (const opportunity of packet.opportunities) {
    add(opportunity.confidence)
    for (const metric of opportunity.metrics) add(metric.value)
  }
  return values
}

function sanitizePacket(packet: AiRequestPacket): AiRequestPacket {
  return {
    dataOrigin: packet.dataOrigin,
    brandNames: packet.brandNames.map(name => name.slice(0, 80)),
    counts: packet.counts,
    opportunities: packet.opportunities.map(opportunity => ({
      recommendationId: opportunity.recommendationId,
      type: opportunity.type,
      title: sanitizeForAi(opportunity.title, 120),
      summary: sanitizeForAi(opportunity.summary, 300),
      action: sanitizeForAi(opportunity.action, 300),
      priority: opportunity.priority,
      confidence: opportunity.confidence,
      evidencePeriod: opportunity.evidencePeriod,
      metrics: opportunity.metrics.map(metric => ({ key: metric.key, value: metric.value })),
      limitations: opportunity.limitations.map(limit => sanitizeForAi(limit, 160)).slice(0, 6),
      excerpt: opportunity.excerpt ? sanitizeForAi(opportunity.excerpt, 180) : null,
    })),
  }
}

export interface AiEnrichmentInput {
  packet: AiRequestPacket
  config: IntelligenceConfig
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  cache?: AiCacheAdapter
  deterministicSummary: string
}

/**
 * Optional FREE_ONLY AI enrichment. The deterministic engine's snapshot is
 * always authoritative: AI may only add summaries/adaptations/next actions,
 * validated and cached by evidence hash. Disabled/failed/unsafe output always
 * falls back to deterministic text. Never sends credentials, handles, emails
 * or raw URLs. No paid provider endpoint is permitted.
 */
export async function enrichIntelligenceWithAi(input: AiEnrichmentInput): Promise<AiEnrichment> {
  const { config, packet } = input
  const env = input.env ?? process.env
  const base: AiEnrichment = {
    status: 'disabled_deterministic_fallback',
    provider: config.ai.provider,
    model: config.ai.model,
    freeOnly: config.ai.freeOnly,
    deterministicAuthoritative: true,
    used: false,
    cached: false,
    tokens: { input: 0, output: 0, total: 0 },
    estimatedCostUsd: 0,
    fallbackReason: null,
    executiveSummary: input.deterministicSummary,
    opportunitySummaries: {},
    caveats: [
      'Deterministic evidence and scores are authoritative; AI may only summarize supplied evidence.',
      'AI output is validated, cannot change metrics/scores/permissions, and never publishes content.',
    ],
  }

  const disabled = aiDisabledReason(config, env)
  if (disabled) return { ...base, fallbackReason: disabled }
  if (packet.dataOrigin === 'fixture') return { ...base, fallbackReason: 'fixture_data_skipped' }
  if (packet.opportunities.length === 0) return { ...base, fallbackReason: 'no_opportunities' }
  if (!config.ai.endpoint || isBlockedPaidAiEndpoint(config.ai.endpoint)) {
    return { ...base, status: 'failed_fallback', fallbackReason: 'endpoint_not_allowed' }
  }

  const cache = input.cache ?? defaultCache
  const sanitized = sanitizePacket(packet)
  const cacheMaterial = JSON.stringify({ prompt: AI_PROMPT_VERSION, provider: config.ai.provider, model: config.ai.model, packet: sanitized })
  const cacheHash = createHash('sha256').update(cacheMaterial).digest('hex')
  const cacheKey = `postify:analytics:intelligence:ai:v1:${cacheHash}`

  try {
    const cached = await cache.get(cacheKey)
    if (cached) {
      const parsed = AiResponseSchema.safeParse(JSON.parse(cached))
      if (parsed.success && validateAiOutput(parsed.data, sanitized)) {
        return {
          ...base,
          status: 'cached',
          cached: true,
          executiveSummary: parsed.data.executiveSummary,
          opportunitySummaries: mapSummaries(parsed.data, sanitized),
        }
      }
    }
  } catch {
    // Cache failures fall through to deterministic fallback / live call.
  }

  const allowedIds = new Set(sanitized.opportunities.map(item => item.recommendationId))
  const allowedNumbers = collectAllowedNumbers(sanitized)
  const body = {
    model: config.ai.model,
    temperature: 0.2,
    max_tokens: config.ai.maxTokens,
    response_format: { type: 'json_object' as const },
    messages: [
      {
        role: 'system',
        content: [
          'You summarize deterministic social analytics evidence for Postify.',
          'Rules: use ONLY the supplied JSON evidence; never invent or recalculate metrics; do not claim causation, prediction, probabilities or guaranteed lift;',
          'do not suggest changing permissions, publishing without approval, or paid APIs; keep recommendations narrow, descriptive and evidence-grounded;',
          'return strict JSON: {"executiveSummary":string,"opportunitySummaries":[{"recommendationId":string,"summary":string,"adaptations":string[],"nextActions":string[]}]}.',
          'Only include recommendationIds present in the input. Do not include personal data or links.',
        ].join(' '),
      },
      { role: 'user', content: JSON.stringify(sanitized) },
    ],
  }

  let lastError = 'ai_request_failed'
  let totalTokens = { input: 0, output: 0, total: 0 }
  const attempts = Math.min(3, config.ai.retries + 1)
  const fetchImpl = input.fetchImpl ?? fetch
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.ai.timeoutMs)
    try {
      const response = await fetchImpl(config.ai.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.ai.apiKey ? { authorization: `Bearer ${config.ai.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        lastError = `ai_http_${response.status}`
        if (response.status >= 400 && response.status < 500) break
        continue
      }
      const json = await response.json() as {
        choices?: Array<{ message?: { content?: unknown } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      }
      const usage = json.usage
      if (usage) {
        totalTokens = {
          input: Number(usage.prompt_tokens) || 0,
          output: Number(usage.completion_tokens) || 0,
          total: Number(usage.total_tokens) || (Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0),
        }
      }
      const content = json.choices?.[0]?.message?.content
      if (typeof content !== 'string') {
        lastError = 'ai_empty_content'
        continue
      }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(content)
      } catch {
        lastError = 'ai_invalid_json'
        continue
      }
      const parsed = AiResponseSchema.safeParse(parsedJson)
      if (!parsed.success || !validateAiOutput(parsed.data, sanitized)) {
        lastError = 'ai_output_validation_failed'
        continue
      }
      const output = {
        executiveSummary: parsed.data.executiveSummary,
        opportunitySummaries: parsed.data.opportunitySummaries
          .filter(item => allowedIds.has(item.recommendationId))
          .filter(item =>
            !unsupportedNumbers(item.summary, allowedNumbers) &&
            !containsCausalPromise(item.summary) &&
            item.adaptations.every(value => !unsupportedNumbers(value, allowedNumbers) && !containsCausalPromise(value)) &&
            item.nextActions.every(value => !unsupportedNumbers(value, allowedNumbers) && !containsCausalPromise(value)),
          ),
      }
      if (output.opportunitySummaries.length === 0 && parsed.data.opportunitySummaries.length > 0) {
        lastError = 'ai_unsupported_claims_rejected'
        continue
      }
      const clean: AiEnrichment = {
        ...base,
        status: 'used',
        used: true,
        tokens: totalTokens,
        estimatedCostUsd: 0,
        fallbackReason: null,
        executiveSummary: output.executiveSummary,
        opportunitySummaries: Object.fromEntries(output.opportunitySummaries.map(item => [item.recommendationId, {
          summary: item.summary,
          adaptations: item.adaptations,
          nextActions: item.nextActions,
        }])),
      }
      try {
        await cache.set(cacheKey, JSON.stringify(output), config.ai.cacheTtlSeconds)
      } catch {
        // best effort
      }
      return clean
    } catch (error) {
      lastError = error instanceof Error && error.name === 'AbortError' ? 'ai_timeout' : 'ai_network_error'
      // retry on network/timeout; loop naturally ends
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    ...base,
    status: 'failed_fallback',
    tokens: totalTokens,
    fallbackReason: lastError,
    opportunitySummaries: {},
  }
}

function validateAiOutput(
  output: z.infer<typeof AiResponseSchema>,
  packet: AiRequestPacket,
): boolean {
  const allowedIds = new Set(packet.opportunities.map(item => item.recommendationId))
  if (!output.opportunitySummaries.every(item => allowedIds.has(item.recommendationId))) return false
  const allowedNumbers = collectAllowedNumbers(packet)
  if (unsupportedNumbers(output.executiveSummary, allowedNumbers)) return false
  if (containsCausalPromise(output.executiveSummary)) return false
  return true
}

function mapSummaries(
  output: z.infer<typeof AiResponseSchema>,
  packet: AiRequestPacket,
): AiEnrichment['opportunitySummaries'] {
  const allowedIds = new Set(packet.opportunities.map(item => item.recommendationId))
  return Object.fromEntries(output.opportunitySummaries
    .filter(item => allowedIds.has(item.recommendationId))
    .map(item => [item.recommendationId, {
      summary: item.summary,
      adaptations: item.adaptations,
      nextActions: item.nextActions,
    }]))
}
