import type { CanonicalMetricKey } from '../metrics'
import { addDaysIso, DAY_MS } from '../dates'
import type { IntelligenceConfig } from './config'
import {
  captionExcerpt,
  classifyContent,
  contentCanonicalUrl,
  detectTimeSensitivity,
} from './text'
import type {
  AccountRecord,
  AnomalyItem,
  AnomalySummary,
  ClassificationResult,
  ContentRecord,
  GrowthIntelligence,
  GrowthObservation,
  IntelligencePeriod,
  RepurposingCandidate,
  TimeFormatAnalysis,
  TimeFormatCohort,
  TopicPerformance,
  TopicTag,
} from './types'

export interface BrandMeta {
  id?: string
  key?: string
  name?: string
  defaultHashtags?: string[]
  brandVoice?: string | null
}

export function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function median(values: number[]): number | null {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (finite.length === 0) return null
  const mid = Math.floor(finite.length / 2)
  return finite.length % 2 === 0 ? (finite[mid - 1] + finite[mid]) / 2 : finite[mid]
}

function mean(values: number[]): number | null {
  const finite = values.filter(Number.isFinite)
  if (finite.length === 0) return null
  return finite.reduce((sum, value) => sum + value, 0) / finite.length
}

export function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00.000Z`)
  const to = Date.parse(`${toIso}T00:00:00.000Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  return Math.round((to - from) / DAY_MS)
}

function contentDate(value: string | null | undefined): string | null {
  if (!value) return null
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toISOString().slice(0, 10)
}

function daysSince(value: string | null | undefined, now: Date): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, Math.floor((now.getTime() - parsed) / DAY_MS))
}

function expectedContentMetricKeys(): CanonicalMetricKey[] {
  return ['ENGAGEMENTS', 'IMPRESSIONS', 'LINK_CLICKS', 'LIKES', 'COMMENTS', 'SHARES']
}

function metricCoveragePercent(content: ContentRecord): number | null {
  const present = expectedContentMetricKeys().filter(key => typeof content.metrics[key] === 'number').length
  return round((present / expectedContentMetricKeys().length) * 100, 1)
}

function contentBrandTerms(
  content: ContentRecord,
  brandMeta: Map<string, BrandMeta>,
): { brandId: string | null; brandKey: string | null; brandName: string | null; terms: string[]; explicit: boolean } {
  const meta = (content.brandId ? brandMeta.get(content.brandId) : undefined)
    ?? (content.brandKey ? brandMeta.get(content.brandKey) : undefined)
    ?? [...brandMeta.values()].find(item => item.name === content.brandName)
  const terms = new Set<string>()
  for (const tag of meta?.defaultHashtags ?? []) terms.add(tag.replace(/^#/, '').toLowerCase())
  if (content.brandName && !/^unclassified$/i.test(content.brandName)) {
    for (const token of content.brandName.split(/[^a-zA-Z0-9]+/)) if (token.length >= 3) terms.add(token.toLowerCase())
  }
  if (content.brandKey) for (const token of content.brandKey.split(/[-_]+/)) if (token.length >= 3) terms.add(token.toLowerCase())
  const explicit = Boolean(content.brandId && !content.brandId.startsWith('default:'))
  return {
    brandId: content.brandId,
    brandKey: content.brandKey,
    brandName: content.brandName,
    terms: [...terms],
    explicit,
  }
}

function brandKeyOf(content: { brandId: string | null; brandKey: string | null; brandName: string | null }): string {
  return content.brandKey || content.brandId || content.brandName || 'unclassified'
}

function brandRelevanceForContent(
  content: ContentRecord,
  brandMeta: Map<string, BrandMeta>,
  textForMatches: string,
): { score: number; reason: string } {
  const info = contentBrandTerms(content, brandMeta)
  const lowerText = textForMatches.toLowerCase()
  const matched = info.terms.filter(term => lowerText.includes(term))
  const base = info.explicit ? 0.72 : 0.4
  const bonus = info.terms.length > 0 ? Math.min(0.23, (matched.length / info.terms.length) * 0.23) : 0.08
  return {
    score: round(Math.min(1, base + bonus), 3),
    reason: info.explicit
      ? `Account is explicitly mapped to a brand${matched.length ? `; matched brand term(s): ${matched.slice(0, 3).join(', ')}` : ''}.`
      : `Account is unclassified; brand relevance is weaker heuristic evidence${matched.length ? ` despite matching: ${matched.slice(0, 3).join(', ')}` : ''}.`,
  }
}

function performanceCohort(content: ContentRecord[]) {
  const byBrand = new Map<string, number[]>()
  const byBrandImpressions = new Map<string, number[]>()
  const allEngagements: number[] = []
  const allImpressions: number[] = []
  for (const item of content) {
    const engagements = item.metrics.ENGAGEMENTS
    const impressions = item.metrics.IMPRESSIONS
    const key = brandKeyOf(item)
    if (typeof engagements === 'number' && Number.isFinite(engagements)) {
      if (!byBrand.has(key)) byBrand.set(key, [])
      byBrand.get(key)!.push(engagements)
      allEngagements.push(engagements)
    }
    if (typeof impressions === 'number' && Number.isFinite(impressions)) {
      if (!byBrandImpressions.has(key)) byBrandImpressions.set(key, [])
      byBrandImpressions.get(key)!.push(impressions)
      allImpressions.push(impressions)
    }
  }
  return {
    medianFor: (item: ContentRecord): { engagements: number | null; impressions: number | null; cohortSize: number; scope: 'brand' | 'portfolio' | 'none' } => {
      const key = brandKeyOf(item)
      const brandEng = byBrand.get(key) ?? []
      const brandImp = byBrandImpressions.get(key) ?? []
      if (brandEng.length >= 3 || brandImp.length >= 3) {
        return {
          engagements: median(brandEng),
          impressions: median(brandImp),
          cohortSize: Math.max(brandEng.length, brandImp.length),
          scope: 'brand',
        }
      }
      if (allEngagements.length >= 3 || allImpressions.length >= 3) {
        return {
          engagements: median(allEngagements),
          impressions: median(allImpressions),
          cohortSize: Math.max(allEngagements.length, allImpressions.length),
          scope: 'portfolio',
        }
      }
      return {
        engagements: median(brandEng),
        impressions: median(brandImp),
        cohortSize: Math.max(brandEng.length, brandImp.length),
        scope: brandEng.length || brandImp.length ? 'brand' : 'none',
      }
    },
  }
}

export interface RepurposingAnalysis {
  candidates: RepurposingCandidate[]
  duplicateGroups: Array<{ canonicalUrl: string | null; rawUrl: string | null; count: number; platforms: string[]; contentIds: string[]; latestPublishedAt: string | null }>
  timeSensitiveWarnings: Array<{ contentId: string; title: string; signals: string[]; expired: boolean }>
  caveats: string[]
}

export function analyzeRepurposing(input: {
  content: ContentRecord[]
  accounts: AccountRecord[]
  brandMeta: Map<string, BrandMeta>
  now: Date
  period: IntelligencePeriod
  config: IntelligenceConfig
  maxCandidates?: number
}): RepurposingAnalysis {
  const { content, accounts, brandMeta, now, period, config } = input
  const maxCandidates = input.maxCandidates ?? 80
  const cohort = performanceCohort(content)
  const byCanonical = new Map<string, Array<{ content: ContentRecord; canonicalUrl: string | null; rawUrl: string | null }>>()
  for (const item of content) {
    const identity = contentCanonicalUrl({ caption: item.caption, providerUrl: item.providerUrl, postUrl: item.postUrl })
    const key = identity.canonicalUrl ?? `__nocanon__:${item.id}`
    if (!byCanonical.has(key)) byCanonical.set(key, [])
    byCanonical.get(key)!.push({ content: item, ...identity })
  }

  const duplicateGroups = [...byCanonical.values()]
    .filter(group => group[0].canonicalUrl !== null && group.length > 1)
    .map(group => {
      const dates = group.map(entry => entry.content.publishedAt).filter((value): value is string => Boolean(value)).sort()
      return {
        canonicalUrl: group[0].canonicalUrl,
        rawUrl: group.map(entry => entry.rawUrl).find((value): value is string => Boolean(value)) ?? null,
        count: group.length,
        platforms: [...new Set(group.map(entry => entry.content.platform))].sort(),
        contentIds: group.map(entry => entry.content.id),
        latestPublishedAt: dates.length ? dates[dates.length - 1] : null,
      }
    })
    .sort((a, b) => b.count - a.count || String(b.latestPublishedAt ?? '').localeCompare(String(a.latestPublishedAt ?? '')))
    .slice(0, 50)

  const accountsByBrand = new Map<string, AccountRecord[]>()
  for (const account of accounts) {
    const key = account.brandKey || account.brandId || account.brandName || 'unclassified'
    if (!accountsByBrand.has(key)) accountsByBrand.set(key, [])
    accountsByBrand.get(key)!.push(account)
  }

  const candidates: RepurposingCandidate[] = []
  const warnings: Array<{ contentId: string; title: string; signals: string[]; expired: boolean }> = []
  for (const item of content) {
    const identity = contentCanonicalUrl({ caption: item.caption, providerUrl: item.providerUrl, postUrl: item.postUrl })
    const canonicalKey = identity.canonicalUrl ?? `__nocanon__:${item.id}`
    const group = byCanonical.get(canonicalKey) ?? []
    const dates = group.map(entry => entry.content.publishedAt).filter((value): value is string => Boolean(value)).sort()
    const latestPublishedAt = dates.length ? dates[dates.length - 1] : null
    const ageDays = item.publishedAt ? daysSince(item.publishedAt, now) : null
    const timeSensitive = detectTimeSensitivity(item.caption, now)
    const title = captionExcerpt(item.caption, 120) || item.providerContentId
    if (timeSensitive.flagged) {
      warnings.push({ contentId: item.id, title, signals: timeSensitive.signals, expired: timeSensitive.expired })
    }
    if (!identity.canonicalUrl) {
      if (item.metricCount > 0 || timeSensitive.flagged) {
        // Keep no-URL items visible as ineligible candidates when they carry
        // metrics so the missing canonical identity is explicit, not hidden.
      } else {
        continue
      }
    }

    const cohortStats = cohort.medianFor(item)
    const engagements = item.metrics.ENGAGEMENTS
    const impressions = item.metrics.IMPRESSIONS
    const engagementThreshold = cohortStats.engagements !== null && cohortStats.engagements > 0
      ? cohortStats.engagements * config.highPerformerMultiplier
      : null
    const impressionThreshold = cohortStats.impressions !== null && cohortStats.impressions > 0
      ? cohortStats.impressions * config.highPerformerMultiplier
      : null
    const highByEngagement = typeof engagements === 'number' && engagementThreshold !== null && engagements >= engagementThreshold
    const highByImpressions = engagements === undefined && typeof impressions === 'number' && impressionThreshold !== null && impressions >= impressionThreshold
    const highPerformer = highByEngagement || highByImpressions
    const engagementsVsMedian = typeof engagements === 'number' && cohortStats.engagements !== null && cohortStats.engagements > 0
      ? round(engagements / cohortStats.engagements, 2)
      : null

    const info = contentBrandTerms(item, brandMeta)
    const brandAccountKey = brandKeyOf(item)
    const mappedAccounts = accountsByBrand.get(brandAccountKey) ?? []
    const existingPlatforms = new Set(group.map(entry => entry.content.platform.toUpperCase()))
    const existingAccountIds = new Set(group.map(entry => entry.content.accountId))
    const gaps: RepurposingCandidate['crossPlatformGaps'] = []
    if (identity.canonicalUrl) {
      for (const account of mappedAccounts) {
        if (!account.isActive) continue
        if (existingAccountIds.has(account.id)) continue
        const platform = account.platform.toUpperCase()
        // Same account platform already carrying the URL is not a gap.
        if (existingPlatforms.has(platform)) continue
        gaps.push({
          platform,
          accountId: account.id,
          reason: 'Canonical URL not observed on this mapped brand account/platform.',
        })
        if (gaps.length >= 5) break
      }
    }

    const relevantText = `${item.caption ?? ''} ${identity.canonicalUrl ?? ''}`
    const relevance = brandRelevanceForContent(item, brandMeta, relevantText)
    const coverage = metricCoveragePercent(item)
    const snapshotAgeDays = daysSince(item.snapshotDate, now)
    const metricConfidence = item.metricCount === 0
      ? 0.18
      : Math.min(0.45, 0.18 + ((coverage ?? 0) / 100) * 0.27)
    const cohortConfidence = Math.min(0.25, cohortStats.cohortSize / 40)
    const freshEvidence = snapshotAgeDays === null ? 0.08 : snapshotAgeDays <= 14 ? 0.2 : snapshotAgeDays <= 45 ? 0.12 : 0.05
    const brandConfidence = info.explicit ? 0.1 : 0.03
    const confidence = round(Math.min(0.95, metricConfidence + cohortConfidence + freshEvidence + brandConfidence), 2)

    const evergreen = Boolean(
      highPerformer
      && ageDays !== null
      && ageDays >= config.minAgeDaysForEvergreen
      && !timeSensitive.flagged
      && identity.canonicalUrl,
    )

    const latestDate = contentDate(latestPublishedAt)
    const cooldownUntil = latestDate
      ? new Date(Date.parse(`${latestDate}T00:00:00.000Z`) + config.cooldownDays * DAY_MS).toISOString().slice(0, 10)
      : null
    const todayIso = new Date(now.getTime()).toISOString().slice(0, 10)
    const withinCooldown = cooldownUntil !== null && todayIso < cooldownUntil
    let ineligibleReason: string | null = null
    if (!identity.canonicalUrl) ineligibleReason = 'missing_canonical_url'
    else if (item.metricCount === 0) ineligibleReason = 'missing_metrics'
    else if (!highPerformer && !evergreen) ineligibleReason = 'not_high_performer'
    else if (withinCooldown) ineligibleReason = 'within_cooldown'
    else if (timeSensitive.expired) ineligibleReason = 'expired_time_sensitive_content'

    const limitations: string[] = []
    if (item.metricCount === 0) limitations.push('No provider metrics are available for this content; missing metrics are not treated as under-performance.')
    if (cohortStats.scope !== 'brand') limitations.push('Brand cohort is small; performance comparison uses a bounded portfolio cohort or single item.')
    if (timeSensitive.flagged) limitations.push('Time-sensitive/dated wording detected; review before reuse.')
    if (group.length > 1) limitations.push('Canonical URL appears in multiple content items; duplicate variants are grouped together.')
    limitations.push('Content metrics are latest provider lifetime snapshots, not age-normalized daily history.')

    candidates.push({
      id: `repurpose:${item.id}`,
      brandId: item.brandId,
      brandKey: item.brandKey,
      brandName: item.brandName,
      accountId: item.accountId,
      accountName: item.accountName,
      platform: item.platform,
      contentId: item.id,
      providerContentId: item.providerContentId,
      providerUrl: item.providerUrl,
      canonicalUrl: identity.canonicalUrl,
      captionExcerpt: captionExcerpt(item.caption, 220) || item.providerContentId,
      mediaType: item.mediaType,
      publishedAt: item.publishedAt,
      ageDays,
      source: item.source,
      metrics: item.metrics,
      metricCount: item.metricCount,
      metricCoveragePercent: coverage,
      snapshotDate: item.snapshotDate,
      performance: {
        cohortSize: cohortStats.cohortSize,
        medianEngagements: cohortStats.engagements,
        medianImpressions: cohortStats.impressions,
        engagementsVsMedian,
        highPerformer,
        insufficientMetrics: item.metricCount === 0,
      },
      priorDistribution: {
        occurrences: group.length,
        duplicateUrl: group.length > 1,
        variants: [...new Set(group.map(entry => entry.rawUrl).filter((value): value is string => Boolean(value)))],
        platforms: [...existingPlatforms].sort(),
        accountIds: [...existingAccountIds],
        latestPublishedAt,
      },
      crossPlatformGaps: gaps,
      brandRelevance: relevance,
      evergreen,
      timeSensitive,
      cooldown: {
        days: config.cooldownDays,
        until: cooldownUntil,
        eligible: !withinCooldown,
        reason: withinCooldown ? `Within ${config.cooldownDays}-day repurposing cooldown since latest publication/distribution of this canonical URL.` : null,
      },
      eligible: ineligibleReason === null,
      ineligibleReason,
      confidence,
      limitations,
      evidencePeriod: `${period.from}..${period.to} (content snapshot ${item.snapshotDate ?? 'unavailable'})`,
      generatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + config.opportunityExpiryDays * DAY_MS).toISOString(),
      reviewDate: new Date(now.getTime() + config.reviewDateDays * DAY_MS).toISOString(),
      evidenceHash: `${item.id}:${item.snapshotDate ?? ''}:${item.metricCount}`,
    })
  }

  candidates.sort((a, b) => {
    const score = (item: RepurposingCandidate) => (item.eligible ? 2 : 0) + (item.performance.highPerformer ? 2 : 0) + (item.evergreen ? 1 : 0)
    return score(b) - score(a) || String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')) || a.id.localeCompare(b.id)
  })

  return {
    candidates: candidates.slice(0, maxCandidates),
    duplicateGroups,
    timeSensitiveWarnings: warnings.slice(0, 50),
    caveats: [
      'Historical content is evaluated with available provider metrics; missing metrics never imply under-performance.',
      `Repurposing eligibility enforces a configurable ${config.cooldownDays}-day cooldown since the latest observed publication of the canonical URL (UTM/fragment variants deduped).`,
      'Time-sensitive wording or past dates are flagged for owner review and excluded from eligible opportunities when expired.',
      'Recommendations never publish automatically and never bypass approval controls.',
    ],
  }
}

export interface TopicsAnalysis {
  classifierVersion: string
  items: TopicPerformance[]
  underrepresented: TopicPerformance[]
  brandCategories: Array<{ brandId: string | null; brandName: string | null; categories: Array<{ label: string; count: number }> }>
  caveats: string[]
  classifications: Map<string, ClassificationResult>
}

export function analyzeTopics(input: {
  content: ContentRecord[]
  brandMeta: Map<string, BrandMeta>
  period: IntelligencePeriod
  config: IntelligenceConfig
  now: Date
  classify?: (content: ContentRecord) => ClassificationResult
  maxTopics?: number
}): TopicsAnalysis {
  const { content, period, config } = input
  const classify = input.classify ?? ((item: ContentRecord) => classifyContent({
    caption: item.caption,
    providerUrl: item.providerUrl,
    mediaType: item.mediaType,
  }))
  const classifications = new Map<string, ClassificationResult>()
  const brandTotals = new Map<string, number>()
  const brandMedians = new Map<string, number | null>()
  for (const item of content) {
    const key = brandKeyOf(item)
    brandTotals.set(key, (brandTotals.get(key) ?? 0) + 1)
    classifications.set(item.id, classify(item))
  }
  for (const [brandKey] of brandTotals) {
    const values = content
      .filter(item => brandKeyOf(item) === brandKey)
      .map(item => item.metrics.ENGAGEMENTS)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    brandMedians.set(brandKey, median(values))
  }

  const groups = new Map<string, { tag: TopicTag; items: ContentRecord[] }>()
  for (const item of content) {
    const classification = classifications.get(item.id)!
    const brandKey = brandKeyOf(item)
    for (const tag of classification.tags) {
      const groupKey = `${brandKey}::${tag.key}`
      if (!groups.has(groupKey)) groups.set(groupKey, { tag, items: [] })
      groups.get(groupKey)!.items.push(item)
    }
  }

  const minTopicItems = Math.min(3, config.minSample)
  const topics: TopicPerformance[] = []
  for (const [groupKey, group] of groups) {
    const sample = group.items[0]
    const brandKey = brandKeyOf(sample)
    const engagements = group.items.map(item => item.metrics.ENGAGEMENTS).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    const impressions = group.items.map(item => item.metrics.IMPRESSIONS).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    const brandCount = brandTotals.get(brandKey) ?? 0
    const brandMedian = brandMedians.get(brandKey) ?? null
    const avgEng = mean(engagements)
    const totalEng = engagements.length ? engagements.reduce((a, b) => a + b, 0) : null
    const totalImp = impressions.length ? impressions.reduce((a, b) => a + b, 0) : null
    const frequencyShare = brandCount > 0 ? round(group.items.length / brandCount, 3) : null
    const underrepresented = Boolean(
      brandCount >= 4
      && group.items.length >= minTopicItems
      && engagements.length >= Math.min(2, minTopicItems)
      && frequencyShare !== null
      && frequencyShare <= 0.25
      && avgEng !== null
      && brandMedian !== null
      && brandMedian > 0
      && avgEng >= brandMedian * 1.2,
    )
    const highPerformerCount = brandMedian !== null && brandMedian > 0
      ? engagements.filter(value => value >= brandMedian * config.highPerformerMultiplier).length
      : 0
    const limitations = [
      'Deterministic keyword/taxonomy classification from captions, titles/URL slugs and metadata; not external market demand or SEO volume.',
      'Metrics cover only items with provider-reported data; missing metrics are excluded from averages.',
    ]
    if (group.items.length < config.minSample) limitations.push(`Small cohort (${group.items.length} items); treat as weak evidence.`)
    topics.push({
      id: `topic:${groupKey.slice(0, 96)}`,
      key: group.tag.key,
      label: group.tag.label,
      brandId: sample.brandId,
      brandKey: sample.brandKey,
      brandName: sample.brandName,
      source: group.tag.source,
      brandSpecific: group.tag.brandSpecific,
      contentCount: group.items.length,
      withMetrics: engagements.length > 0 || impressions.length > 0 ? new Set(group.items.filter(item => item.metricCount > 0).map(item => item.id)).size : 0,
      metricCoveragePercent: round((group.items.filter(item => item.metricCount > 0).length / group.items.length) * 100, 1),
      totalEngagements: totalEng,
      totalImpressions: totalImp,
      averageEngagements: avgEng === null ? null : round(avgEng, 2),
      averageImpressions: impressions.length ? round(impressions.reduce((a, b) => a + b, 0) / impressions.length, 2) : null,
      medianEngagements: median(engagements),
      highPerformerCount,
      brandContentCount: brandCount,
      frequencyShare,
      underrepresented,
      evidencePeriod: `${period.from}..${period.to} (content snapshots through latest available)`,
      limitations,
    })
  }
  topics.sort((a, b) =>
    Number(b.underrepresented) - Number(a.underrepresented)
    || (b.averageEngagements ?? -1) - (a.averageEngagements ?? -1)
    || b.contentCount - a.contentCount
    || a.id.localeCompare(b.id),
  )
  const maxTopics = input.maxTopics ?? 100
  const truncated = topics.slice(0, maxTopics)

  const brandCategories: TopicsAnalysis['brandCategories'] = []
  for (const brandKey of brandTotals.keys()) {
    const sample = content.find(item => brandKeyOf(item) === brandKey)
    const counts = new Map<string, number>()
    for (const item of content.filter(entry => brandKeyOf(entry) === brandKey)) {
      for (const tag of classifications.get(item.id)?.tags ?? []) {
        counts.set(tag.label, (counts.get(tag.label) ?? 0) + 1)
      }
    }
    brandCategories.push({
      brandId: sample?.brandId ?? null,
      brandName: sample?.brandName ?? null,
      categories: [...counts.entries()]
        .map(([label, categoryCount]) => ({ label, count: categoryCount }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, 8),
    })
  }
  brandCategories.sort((a, b) => String(a.brandName ?? '').localeCompare(String(b.brandName ?? '')))

  return {
    classifierVersion: [...classifications.values()][0]?.classifierVersion ?? 'topics-v1',
    items: truncated,
    underrepresented: truncated.filter(item => item.underrepresented).slice(0, 20),
    brandCategories,
    classifications,
    caveats: [
      'Topics are lightweight deterministic classifications, not external market research; no search volume or demand claims.',
      'Classifications are cached by content hash and classifier version.',
      'Small samples and missing metrics reduce confidence and are never treated as zero performance.',
    ],
  }
}

function cohortFromItems(
  key: string,
  label: string,
  dimension: TimeFormatCohort['dimension'],
  items: ContentRecord[],
  observationPeriod: string,
  config: IntelligenceConfig,
): TimeFormatCohort {
  const engagements = items.map(item => item.metrics.ENGAGEMENTS).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const impressions = items.map(item => item.metrics.IMPRESSIONS).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const withMetrics = items.filter(item => item.metricCount > 0).length
  const coverage = items.length > 0 ? round((withMetrics / items.length) * 100, 1) : null
  let eligible = true
  let ineligibleReason: string | null = null
  if (items.length < config.minSample) {
    eligible = false
    ineligibleReason = `insufficient_sample:${items.length}/${config.minSample}`
  } else if (coverage === null || coverage < config.minCoveragePercent) {
    eligible = false
    ineligibleReason = `insufficient_metric_coverage:${coverage ?? 0}%<${config.minCoveragePercent}%`
  } else if (engagements.length === 0) {
    eligible = false
    ineligibleReason = 'no_engagement_metrics'
  }
  const limitations = [
    'Descriptive association only; publishing time/format does not establish causality or an "optimal" time.',
    'Published timestamps are compared in UTC from provider records; provider timezone handling may differ.',
  ]
  if (!eligible && ineligibleReason) limitations.push('Cohort withheld from recommendations due to insufficient sample/coverage.')
  return {
    key,
    label,
    dimension,
    sampleSize: items.length,
    withMetrics,
    coveragePercent: coverage,
    averageEngagements: mean(engagements),
    medianEngagements: median(engagements),
    averageImpressions: mean(impressions),
    eligible,
    ineligibleReason,
    observationPeriod,
    limitations,
  }
}

export function analyzeTimeFormat(input: {
  content: ContentRecord[]
  accounts: AccountRecord[]
  period: IntelligencePeriod
  config: IntelligenceConfig
  contentWindowBounded: boolean
}): TimeFormatAnalysis {
  const { content, accounts, period, config } = input
  const inPeriod = content.filter(item => {
    const date = contentDate(item.publishedAt)
    return date !== null && date >= period.from && date <= period.to
  })
  const observationPeriod = `${period.from}..${period.to} (UTC)`
  const dayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const dayItems: ContentRecord[][] = dayLabels.map(() => [])
  const buckets = ['00-03', '04-07', '08-11', '12-15', '16-19', '20-23']
  const timeItems: ContentRecord[][] = buckets.map(() => [])
  for (const item of inPeriod) {
    if (!item.publishedAt) continue
    const date = new Date(item.publishedAt)
    if (!Number.isFinite(date.getTime())) continue
    dayItems[date.getUTCDay()].push(item)
    const hourBucket = Math.floor(date.getUTCHours() / 4)
    timeItems[hourBucket].push(item)
  }

  const groupBy = (fn: (item: ContentRecord) => string, source = inPeriod) => {
    const map = new Map<string, ContentRecord[]>()
    for (const item of source) {
      const key = fn(item)
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(item)
    }
    return map
  }

  const formats = [...groupBy(item => (item.mediaType || 'unknown').toLowerCase()).entries()]
    .map(([format, items]) => cohortFromItems(format, format === 'unknown' ? 'Unknown format' : format, 'format', items, observationPeriod, config))
    .sort((a, b) => b.sampleSize - a.sampleSize)
  const platforms = [...groupBy(item => item.platform.toUpperCase()).entries()]
    .map(([platform, items]) => cohortFromItems(platform, platform, 'platform', items, observationPeriod, config))
    .sort((a, b) => b.sampleSize - a.sampleSize)
  const accountMap = groupBy(item => item.accountId)
  const accountNames = new Map<string, string>(accounts.map(account => [account.id, account.name]))
  for (const item of inPeriod) accountNames.set(item.accountId, item.accountName)
  const accountCohorts = [...accountMap.entries()]
    .map(([accountId, items]) => cohortFromItems(accountId, accountNames.get(accountId) ?? accountId, 'account', items, observationPeriod, config))
  const brandMap = groupBy(item => brandKeyOf(item))
  const brandLabels = new Map<string, string>()
  for (const item of inPeriod) brandLabels.set(brandKeyOf(item), item.brandName ?? 'Unclassified')

  const days = Math.max(1, (period.days) / 7)
  const analysis: TimeFormatAnalysis = {
    minSample: config.minSample,
    minCoveragePercent: config.minCoveragePercent,
    observationPeriod,
    timezone: 'UTC',
    dayOfWeek: dayLabels.map((label, index) => cohortFromItems(String(index), label, 'day_of_week', dayItems[index], observationPeriod, config)),
    timeOfDay: buckets.map((bucket, index) => cohortFromItems(bucket, `${bucket} UTC`, 'time_of_day', timeItems[index], observationPeriod, config)),
    formats,
    platforms,
    accounts: accountCohorts,
    brands: [...brandMap.entries()].map(([key, items]) => cohortFromItems(key, brandLabels.get(key) ?? key, 'brand', items, observationPeriod, config)),
    publishingFrequency: {
      totalWithPublishedAt: inPeriod.filter(item => item.publishedAt !== null).length,
      averagePerWeek: inPeriod.length > 0 ? round(inPeriod.length / days, 2) : null,
      weeksObserved: round(days, 2),
      truncated: input.contentWindowBounded,
    },
    caveats: [
      'All cohorts are descriptive associations, not causal effects or guaranteed optimal publishing times.',
      `Cohorts below ${config.minSample} items or ${config.minCoveragePercent}% metric coverage are marked ineligible instead of ranked.`,
      'Provider metric definitions and timezone handling differ; timestamps are compared in UTC.',
    ],
  }
  return analysis
}

// ─── Growth ─────────────────────────────────────────────────────────────────

export interface FlowTotalRow {
  accountId: string
  metricKey: string
  value: number
  days: number
}

export interface FollowerGrowthSnapshot {
  current: number | null
  baseline: number | null
  priorBaseline: number | null
}

export interface GrowthAnalysisInput {
  accounts: AccountRecord[]
  currentFlow: FlowTotalRow[]
  previousFlow: FlowTotalRow[]
  followers: Map<string, FollowerGrowthSnapshot>
  publishingCurrent: Map<string, number>
  publishingPrevious: Map<string, number>
  period: IntelligencePeriod
  config: IntelligenceConfig
}

const GROWTH_FLOW_METRICS: CanonicalMetricKey[] = ['IMPRESSIONS', 'ENGAGEMENTS', 'LINK_CLICKS']

interface AccountMetricPair {
  accountId: string
  metricKey: CanonicalMetricKey
  current: number | null
  previous: number | null
  daysCurrent: number | null
  daysPrevious: number | null
}

function buildAccountPairs(input: GrowthAnalysisInput): AccountMetricPair[] {
  const pairs: AccountMetricPair[] = []
  const flowIndex = (rows: FlowTotalRow[]) => {
    const map = new Map<string, { value: number; days: number }>()
    for (const row of rows) map.set(`${row.accountId}::${row.metricKey}`, { value: row.value, days: row.days })
    return map
  }
  const current = flowIndex(input.currentFlow)
  const previous = flowIndex(input.previousFlow)
  for (const account of input.accounts) {
    for (const metricKey of GROWTH_FLOW_METRICS) {
      const cur = current.get(`${account.id}::${metricKey}`)
      const prev = previous.get(`${account.id}::${metricKey}`)
      if (!cur && !prev) continue
      pairs.push({
        accountId: account.id,
        metricKey,
        current: cur ? cur.value : null,
        previous: prev ? prev.value : null,
        daysCurrent: cur ? cur.days : null,
        daysPrevious: prev ? prev.days : null,
      })
    }
    const follower = input.followers.get(account.id)
    if (follower) {
      const currentNet = follower.current !== null && follower.baseline !== null ? follower.current - follower.baseline : null
      const previousNet = follower.baseline !== null && follower.priorBaseline !== null ? follower.baseline - follower.priorBaseline : null
      if (currentNet !== null || previousNet !== null) {
        pairs.push({
          accountId: account.id,
          metricKey: 'FOLLOWERS',
          current: currentNet,
          previous: previousNet,
          daysCurrent: currentNet === null ? null : input.period.days,
          daysPrevious: previousNet === null ? null : input.period.previous.days,
        })
      }
    }
    pairs.push({
      accountId: account.id,
      metricKey: 'PUBLISHING_ACTIVITY',
      current: input.publishingCurrent.get(account.id) ?? 0,
      previous: input.publishingPrevious.get(account.id) ?? 0,
      daysCurrent: input.period.days,
      daysPrevious: input.period.previous.days,
    })
  }
  return pairs
}

function observePair(
  scope: GrowthObservation['scope'],
  scopeId: string,
  scopeLabel: string,
  brandId: string | null,
  platform: string | null,
  metricKey: CanonicalMetricKey,
  pairs: AccountMetricPair[],
  totalAccounts: number,
  period: IntelligencePeriod,
  config: IntelligenceConfig,
): GrowthObservation | null {
  if (pairs.length === 0) return null
  const currentKnown = pairs.filter(pair => pair.current !== null)
  const previousKnown = pairs.filter(pair => pair.previous !== null)
  if (currentKnown.length === 0 && previousKnown.length === 0) return null
  const currentSet = new Set(currentKnown.map(pair => pair.accountId))
  const previousSet = new Set(previousKnown.map(pair => pair.accountId))
  const sameAccounts = currentSet.size === previousSet.size && [...currentSet].every(id => previousSet.has(id))
  const dayComparable = sameAccounts && currentKnown.every(pair => pair.daysCurrent !== null && pair.daysPrevious !== null && pair.daysCurrent === pair.daysPrevious && pair.daysCurrent > 0)
  const comparable = sameAccounts && dayComparable
  const comparisonReason = !sameAccounts
    ? 'coverage_mismatch'
    : !dayComparable
      ? 'day_coverage_mismatch'
      : null
  const current = currentKnown.length > 0 ? currentKnown.reduce((sum, pair) => sum + (pair.current as number), 0) : null
  const previous = previousKnown.length > 0 ? previousKnown.reduce((sum, pair) => sum + (pair.previous as number), 0) : null
  const delta = comparable && current !== null && previous !== null ? current - previous : null
  const insignificantDenominator = comparable && previous !== null && Math.abs(previous) < config.growthMinBaseline && metricKey !== 'PUBLISHING_ACTIVITY'
  const deltaPct = comparable && delta !== null && previous !== null && previous !== 0 && !insignificantDenominator
    ? round((delta / Math.abs(previous)) * 100, 2)
    : null
  const material = Boolean(
    comparable
    && delta !== null
    && delta !== 0
    && !insignificantDenominator
    && deltaPct !== null
    && Math.abs(deltaPct) >= config.growthMaterialPercent,
  )
  const direction = delta === null ? 'unknown' : delta > 0 ? 'increase' : delta < 0 ? 'decline' : 'flat'
  const caveats: string[] = []
  if (metricKey === 'FOLLOWERS') caveats.push('Follower totals across accounts are summed snapshots and are not deduplicated people.')
  if (metricKey === 'FOLLOWERS') caveats.push('Net follower growth compares latest snapshots; unavailable when any snapshot is missing.')
  if (insignificantDenominator) caveats.push(`Percentage change withheld: prior-period baseline below ${config.growthMinBaseline} (insignificant denominator).`)
  if (comparisonReason === 'coverage_mismatch') caveats.push('Account coverage differs between periods; totals are not compared.')
  if (comparisonReason === 'day_coverage_mismatch') caveats.push('Metric day coverage differs between periods; comparison withheld.')
  if (metricKey === 'PUBLISHING_ACTIVITY') caveats.push('Postify publishing history is complete for selected accounts; 0 means no successful Postify publication recorded, subject to historical import completeness.')
  return {
    scope,
    scopeId,
    scopeLabel,
    brandId,
    platform,
    metricKey,
    label: metricKey.replace(/_/g, ' ').toLowerCase(),
    current: current === null ? null : round(current, 2),
    previous: previous === null ? null : round(previous, 2),
    delta: delta === null ? null : round(delta, 2),
    deltaPct,
    comparable,
    comparisonReason,
    material,
    direction,
    coverage: {
      currentAccounts: currentKnown.length,
      previousAccounts: previousKnown.length,
      accountsTotal: totalAccounts,
      percent: totalAccounts > 0 ? round((Math.min(currentKnown.length, previousKnown.length) / totalAccounts) * 100, 1) : null,
    },
    caveats,
    period: `${period.from}..${period.to} vs ${period.previous.from}..${period.previous.to} (UTC)`,
  }
}

export function analyzeGrowth(input: GrowthAnalysisInput): GrowthIntelligence {
  const { accounts, period, config } = input
  const pairs = buildAccountPairs(input)
  const observations: GrowthObservation[] = []
  for (const account of accounts) {
    for (const metricKey of [...GROWTH_FLOW_METRICS, 'FOLLOWERS', 'PUBLISHING_ACTIVITY'] as CanonicalMetricKey[]) {
      const scoped = pairs.filter(pair => pair.accountId === account.id && pair.metricKey === metricKey)
      const observation = observePair('account', account.id, account.name, account.brandId, account.platform, metricKey, scoped, 1, period, config)
      if (observation) observations.push(observation)
    }
  }
  const brandGroups = new Map<string, AccountRecord[]>()
  for (const account of accounts) {
    const key = account.brandKey || account.brandId || account.brandName || 'unclassified'
    if (!brandGroups.has(key)) brandGroups.set(key, [])
    brandGroups.get(key)!.push(account)
  }
  for (const [key, group] of brandGroups) {
    const first = group[0]
    for (const metricKey of [...GROWTH_FLOW_METRICS, 'FOLLOWERS', 'PUBLISHING_ACTIVITY'] as CanonicalMetricKey[]) {
      const scoped = pairs.filter(pair => pair.metricKey === metricKey && group.some(account => account.id === pair.accountId))
      const observation = observePair('brand', key, first.brandName ?? 'Unclassified', first.brandId, null, metricKey, scoped, group.length, period, config)
      if (observation) observations.push(observation)
    }
  }
  for (const metricKey of [...GROWTH_FLOW_METRICS, 'FOLLOWERS', 'PUBLISHING_ACTIVITY'] as CanonicalMetricKey[]) {
    const scoped = pairs.filter(pair => pair.metricKey === metricKey)
    const observation = observePair('portfolio', 'portfolio', 'All brands', null, null, metricKey, scoped, accounts.length, period, config)
    if (observation) observations.push(observation)
  }

  const accountSignals: GrowthIntelligence['accountSignals'] = accounts.map(account => {
    const publishedInPeriod = input.publishingCurrent.get(account.id) ?? 0
    let signal: GrowthIntelligence['accountSignals'][number]['signal'] = 'healthy'
    let detail = 'Connected account has available analytics capability and recent publishing activity.'
    if (account.capabilityStatus !== 'available') {
      signal = 'permission_blocked'
      detail = `${account.capabilityCode}: ${account.capabilityReason}`
    } else if (account.lastErrorCode && account.lastErrorAt && (!account.lastSuccessAt || Date.parse(account.lastErrorAt) > Date.parse(account.lastSuccessAt))) {
      signal = 'sync_error'
      detail = `Latest analytics sync error (${account.lastErrorCode}); analytics may be incomplete.`
    } else if (!account.lastSuccessAt) {
      signal = 'never_synced'
      detail = 'Account has never completed an analytics sync.'
    } else if (account.isStale) {
      signal = 'stale_analytics'
      detail = `Last successful sync is older than ${account.staleAfterHours}h freshness threshold.`
    } else if (publishedInPeriod === 0) {
      signal = 'underutilized'
      detail = 'No successful Postify publication recorded for this connected account in the selected period (may be intentional).'
    }
    return {
      accountId: account.id,
      accountName: account.name,
      brandName: account.brandName,
      platform: account.platform,
      signal,
      detail,
      publishedInPeriod,
      lastSuccessAt: account.lastSuccessAt,
      capabilityCode: account.capabilityCode,
    }
  })

  const followerValues = accounts
    .map(account => input.followers.get(account.id)?.current)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return {
    period,
    observations,
    accountSignals,
    combinedFollowers: {
      value: followerValues.length ? followerValues.reduce((a, b) => a + b, 0) : null,
      accountsWithData: followerValues.length,
      accountsTotal: accounts.length,
      caveat: 'Combined follower totals sum account-level snapshots and are NOT deduplicated people across accounts or platforms.',
    },
    caveats: [
      'Comparisons require equal account coverage and equal metric-day coverage between equal-length periods; mismatches are withheld.',
      'Combined follower counts are not deduplicated people; platforms are not ranked without normalization.',
      'Unavailable metrics are never zero; publishing counts reflect Postify publication history only.',
    ],
  }
}

// ─── Anomalies ──────────────────────────────────────────────────────────────

export interface DailyMetricRow {
  accountId: string
  metricKey: string
  date: string
  value: number
}

export interface FollowerSeriesRow {
  accountId: string
  date: string
  value: number
}

export interface PublishingDailyRow {
  accountId: string
  date: string
  count: number
}

function robustStats(values: number[]): { median: number | null; mad: number | null } {
  const med = median(values)
  if (med === null) return { median: null, mad: null }
  const deviations = values.map(value => Math.abs(value - med))
  return { median: med, mad: median(deviations) }
}

export function analyzeAnomalies(input: {
  accounts: AccountRecord[]
  daily: DailyMetricRow[]
  followers: FollowerSeriesRow[]
  publishingDaily: PublishingDailyRow[]
  content: ContentRecord[]
  period: IntelligencePeriod
  config: IntelligenceConfig
  now: Date
}): AnomalySummary {
  const { accounts, daily, followers, publishingDaily, content, config, now } = input
  const yesterday = addDaysIso(new Date(now.getTime()).toISOString().slice(0, 10), -1)
  const asOf = input.period.to < yesterday ? input.period.to : yesterday
  const recentStart = addDaysIso(asOf, -(config.anomalyRecentDays - 1))
  const baselineEnd = addDaysIso(recentStart, -1)
  const baselineStart = addDaysIso(baselineEnd, -(config.anomalyBaselineDays - 1))
  const evidencePeriod = `baseline ${baselineStart}..${baselineEnd}; recent ${recentStart}..${asOf} (UTC)`
  const items: AnomalyItem[] = []
  const suppressed: AnomalyItem[] = []
  const make = (
    partial: Omit<AnomalyItem, 'detectedAt' | 'evidencePeriod' | 'threshold' | 'baselineMethod' | 'baselineSamples' | 'robustScore' | 'relativeChange' | 'limitations' | 'evidence'> & Partial<AnomalyItem>,
  ): AnomalyItem => ({
    detectedAt: now.toISOString(),
    evidencePeriod,
    threshold: config.anomalyRobustZ,
    baselineMethod: 'median_mad',
    baselineSamples: 0,
    robustScore: null,
    relativeChange: null,
    limitations: [
      'Robust baseline anomaly detection is descriptive; no causation is inferred.',
      'Missing/incomplete periods and provider-unavailable accounts suppress anomaly classification.',
    ],
    evidence: [],
    ...partial,
  })

  const datesInRange = (start: string, end: string): string[] => {
    const out: string[] = []
    let cursor = start
    while (cursor <= end) {
      out.push(cursor)
      cursor = addDaysIso(cursor, 1)
    }
    return out
  }
  const recentDates = datesInRange(recentStart, asOf)
  const baselineDates = datesInRange(baselineStart, baselineEnd)

  const dailyIndex = new Map<string, Map<string, number>>()
  for (const row of daily) {
    if (row.date < baselineStart || row.date > asOf) continue
    const key = `${row.accountId}::${row.metricKey}`
    if (!dailyIndex.has(key)) dailyIndex.set(key, new Map())
    dailyIndex.get(key)!.set(row.date, row.value)
  }
  const followerIndex = new Map<string, Map<string, number>>()
  for (const row of followers) {
    if (row.date < baselineStart || row.date > asOf) continue
    if (!followerIndex.has(row.accountId)) followerIndex.set(row.accountId, new Map())
    followerIndex.get(row.accountId)!.set(row.date, row.value)
  }
  const publishingIndex = new Map<string, Map<string, number>>()
  for (const row of publishingDaily) {
    if (row.date < baselineStart || row.date > asOf) continue
    if (!publishingIndex.has(row.accountId)) publishingIndex.set(row.accountId, new Map())
    publishingIndex.get(row.accountId)!.set(row.date, row.count)
  }

  for (const account of accounts) {
    if (account.capabilityStatus !== 'available') {
      items.push(make({
        id: `anomaly:coverage:${account.id}`,
        type: 'coverage_gap',
        scope: 'account',
        scopeId: account.id,
        scopeLabel: account.name,
        brandId: account.brandId,
        platform: account.platform,
        direction: 'gap',
        metricKey: null,
        observed: null,
        baseline: null,
        baselineMethod: 'state_check',
        threshold: 0,
        confidence: 0.9,
        explanationSuppressed: false,
        suppressionReason: null,
        limitations: [`Provider capability is not available (${account.capabilityCode}); coverage gap is a state observation, not a metric anomaly.`],
      }))
      continue
    }
    if (!account.lastSuccessAt) {
      items.push(make({
        id: `anomaly:sync:${account.id}:never`,
        type: 'sync_staleness',
        scope: 'account',
        scopeId: account.id,
        scopeLabel: account.name,
        brandId: account.brandId,
        platform: account.platform,
        direction: 'stale',
        metricKey: null,
        observed: null,
        baseline: null,
        baselineMethod: 'state_check',
        threshold: 0,
        confidence: 0.9,
        explanationSuppressed: false,
        suppressionReason: null,
        evidence: [{ key: 'lastSuccessAt', label: 'Last successful sync', value: 0, unit: 'count', period: 'never' }],
        limitations: ['No successful analytics sync is recorded for this account.', 'Stale/missing sources suppress statistical metric anomalies for this account.'],
      }))
    } else if (account.isStale) {
      const staleDays = daysSince(account.lastSuccessAt, now) ?? 0
      items.push(make({
        id: `anomaly:sync:${account.id}:stale:${account.lastSuccessAt?.slice(0, 10)}`,
        type: 'sync_staleness',
        scope: 'account',
        scopeId: account.id,
        scopeLabel: account.name,
        brandId: account.brandId,
        platform: account.platform,
        direction: 'stale',
        metricKey: null,
        observed: staleDays,
        baseline: account.staleAfterHours / 24,
        baselineMethod: 'freshness_threshold',
        threshold: 0,
        confidence: 0.85,
        explanationSuppressed: false,
        suppressionReason: null,
        evidence: [{ key: 'days_since_last_success', label: 'Days since last success', value: staleDays, unit: 'count', period: evidencePeriod }],
        limitations: ['Analytics freshness exceeded the configured threshold.', 'Stale/missing sources suppress statistical metric anomalies for this account.'],
      }))
    }

    for (const metricKey of ['IMPRESSIONS', 'ENGAGEMENTS', 'LINK_CLICKS']) {
      const series = dailyIndex.get(`${account.id}::${metricKey}`)
      if (!series) continue
      const baselineValues = baselineDates.map(date => series.get(date)).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      const recentValues = recentDates.map(date => series.get(date)).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      if (baselineValues.length < config.anomalyMinBaselineSamples) continue
      if (recentValues.length === 0) continue
      const observed = recentValues.reduce((sum, value) => sum + value, 0) / recentValues.length
      const { median: baseMedian, mad } = robustStats(baselineValues)
      if (baseMedian === null) continue
      const relative = baseMedian !== 0 ? (observed - baseMedian) / Math.abs(baseMedian) : null
      const robustScore = mad !== null && mad > 0 ? round((0.6745 * (observed - baseMedian)) / mad, 2) : null
      const meetsRelative = relative !== null && Math.abs(relative) >= config.anomalyRelativeChange
      const meetsAbsoluteZeroBaseline = baseMedian === 0 && observed >= config.anomalyMinAbsoluteValue
      const meetsZ = robustScore !== null ? Math.abs(robustScore) >= config.anomalyRobustZ : meetsRelative
      const magnitudeOk = Math.max(Math.abs(observed), Math.abs(baseMedian)) >= config.anomalyMinAbsoluteValue
      if (!magnitudeOk || !(meetsRelative && meetsZ || meetsAbsoluteZeroBaseline)) continue
      const item = make({
        id: `anomaly:${metricKey.toLowerCase()}:${account.id}:${asOf}`,
        type: metricKey === 'IMPRESSIONS' ? 'impression_anomaly' : metricKey === 'ENGAGEMENTS' ? 'engagement_anomaly' : 'engagement_anomaly',
        scope: 'account',
        scopeId: account.id,
        scopeLabel: account.name,
        brandId: account.brandId,
        platform: account.platform,
        direction: observed >= baseMedian ? 'spike' : 'drop',
        metricKey,
        observed: round(observed, 2),
        baseline: round(baseMedian, 2),
        baselineMethod: mad && mad > 0 ? 'median_mad' : 'median_zero_variance',
        baselineSamples: baselineValues.length,
        robustScore,
        relativeChange: relative === null ? null : round(relative, 3),
        confidence: round(Math.min(0.9, 0.45 + Math.min(0.25, baselineValues.length / 60) + (robustScore === null ? 0.05 : Math.min(0.2, Math.abs(robustScore) / 20))), 2),
        explanationSuppressed: false,
        suppressionReason: null,
        evidence: [
          { key: `observed_${metricKey.toLowerCase()}`, label: `Observed recent daily ${metricKey.toLowerCase()}`, value: round(observed, 2), unit: 'count', period: evidencePeriod },
          { key: `baseline_${metricKey.toLowerCase()}`, label: `Baseline median daily ${metricKey.toLowerCase()}`, value: round(baseMedian, 2), unit: 'count', period: evidencePeriod },
        ],
      })
      const recentCoverage = recentValues.length / Math.max(1, recentDates.length)
      const suppressionReason = account.isStale
        ? 'sync_stale'
        : recentCoverage < 0.6
          ? 'incomplete_recent_coverage'
          : !account.lastSuccessAt
            ? 'never_synced'
            : null
      if (suppressionReason) {
        suppressed.push({ ...item, explanationSuppressed: true, suppressionReason, confidence: round(Math.min(item.confidence, 0.35), 2) })
      } else {
        items.push(item)
      }
    }

    // Follower anomalies use sparse snapshot series; still require minimum baseline samples.
    const followerSeries = followerIndex.get(account.id)
    if (followerSeries) {
      const baselineValues = baselineDates.map(date => followerSeries.get(date)).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      const recentValues = recentDates
        .map(date => followerSeries.get(date))
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      if (baselineValues.length >= config.anomalyMinBaselineSamples && recentValues.length > 0) {
        const observed = recentValues[recentValues.length - 1]
        const { median: baseMedian, mad } = robustStats(baselineValues)
        if (baseMedian !== null) {
          const delta = observed - baseMedian
          const relative = baseMedian !== 0 ? delta / Math.abs(baseMedian) : null
          const robustScore = mad !== null && mad > 0 ? round((0.6745 * delta) / mad, 2) : null
          const meetsRelative = relative !== null && Math.abs(relative) >= config.anomalyRelativeChange
          const meetsZ = robustScore !== null ? Math.abs(robustScore) >= config.anomalyRobustZ : meetsRelative
          if (meetsRelative && meetsZ && Math.abs(delta) >= config.anomalyMinAbsoluteValue) {
            const item = make({
              id: `anomaly:followers:${account.id}:${asOf}`,
              type: 'follower_anomaly',
              scope: 'account',
              scopeId: account.id,
              scopeLabel: account.name,
              brandId: account.brandId,
              platform: account.platform,
              direction: delta >= 0 ? 'spike' : 'drop',
              metricKey: 'FOLLOWERS',
              observed: round(observed, 2),
              baseline: round(baseMedian, 2),
              baselineMethod: mad && mad > 0 ? 'median_mad' : 'median_zero_variance',
              baselineSamples: baselineValues.length,
              robustScore,
              relativeChange: relative === null ? null : round(relative, 3),
              confidence: round(Math.min(0.85, 0.45 + Math.min(0.25, baselineValues.length / 60)), 2),
              explanationSuppressed: false,
              suppressionReason: null,
              evidence: [
                { key: 'observed_followers', label: 'Latest followers snapshot', value: round(observed, 2), unit: 'count', period: evidencePeriod },
                { key: 'baseline_followers', label: 'Baseline median followers', value: round(baseMedian, 2), unit: 'count', period: evidencePeriod },
              ],
            })
            if (account.isStale) suppressed.push({ ...item, explanationSuppressed: true, suppressionReason: 'sync_stale', confidence: round(Math.min(item.confidence, 0.35), 2) })
            else items.push(item)
          }
        }
      }
    }
  }

  // Publishing anomaly (Postify publication history is complete for selected accounts).
  if (baselineDates.length >= config.anomalyMinBaselineSamples) {
    for (const account of accounts) {
      if (account.capabilityStatus !== 'available' && false) continue
      const series = publishingIndex.get(account.id)
      const baselineValues = baselineDates.map(date => series?.get(date) ?? 0)
      const recentValues = recentDates.map(date => series?.get(date) ?? 0)
      if (recentValues.length === 0) continue
      const observed = recentValues.reduce((a, b) => a + b, 0) / recentValues.length
      const { median: baseMedian, mad } = robustStats(baselineValues)
      if (baseMedian === null || baseMedian < 2) continue
      const delta = observed - baseMedian
      const relative = delta / baseMedian
      const robustScore = mad !== null && mad > 0 ? round((0.6745 * delta) / mad, 2) : null
      const drop = relative <= -config.anomalyRelativeChange && (robustScore === null || robustScore <= -config.anomalyRobustZ) && Math.abs(delta) >= 2
      const spike = relative >= config.anomalyRelativeChange && (robustScore === null || robustScore >= config.anomalyRobustZ) && delta >= 2
      if (!drop && !spike) continue
      items.push(make({
        id: `anomaly:publishing:${account.id}:${asOf}`,
        type: 'publishing_anomaly',
        scope: 'account',
        scopeId: account.id,
        scopeLabel: account.name,
        brandId: account.brandId,
        platform: account.platform,
        direction: spike ? 'spike' : 'drop',
        metricKey: 'PUBLISHING_ACTIVITY',
        observed: round(observed, 2),
        baseline: round(baseMedian, 2),
        baselineMethod: mad && mad > 0 ? 'median_mad' : 'median_zero_variance',
        baselineSamples: baselineValues.length,
        robustScore,
        relativeChange: round(relative, 3),
        confidence: round(Math.min(0.8, 0.45 + Math.min(0.2, baselineValues.length / 80)), 2),
        explanationSuppressed: false,
        suppressionReason: null,
        evidence: [
          { key: 'observed_daily_posts', label: 'Recent average daily successful posts', value: round(observed, 2), unit: 'count', period: evidencePeriod },
          { key: 'baseline_daily_posts', label: 'Baseline median daily successful posts', value: round(baseMedian, 2), unit: 'count', period: evidencePeriod },
        ],
        limitations: [
          'Publishing anomaly reflects Postify publication history only and may be intentional; no causality is inferred.',
          'Baseline days without recorded posts are treated as zero because Postify publication history is complete.',
        ],
      }))
    }
  }

  // Content engagement outliers vs brand/portfolio cohort with minimum samples.
  const contentWithEngagement = content.filter(item => typeof item.metrics.ENGAGEMENTS === 'number')
  if (contentWithEngagement.length >= config.anomalyMinBaselineSamples) {
    const cohortValues = contentWithEngagement.map(item => item.metrics.ENGAGEMENTS as number)
    const { median: cohortMedian, mad: cohortMad } = robustStats(cohortValues)
    if (cohortMedian !== null) {
      for (const item of contentWithEngagement) {
        const value = item.metrics.ENGAGEMENTS as number
        const delta = value - cohortMedian
        const relative = cohortMedian > 0 ? delta / cohortMedian : null
        const robustScore = cohortMad && cohortMad > 0 ? round((0.6745 * delta) / cohortMad, 2) : null
        const meets = relative !== null && relative >= config.anomalyRelativeChange && (robustScore === null || robustScore >= config.anomalyRobustZ) && Math.abs(delta) >= config.anomalyMinAbsoluteValue
        if (!meets) continue
        items.push(make({
          id: `anomaly:content:${item.id}`,
          type: 'content_outlier',
          scope: 'content',
          scopeId: item.id,
          scopeLabel: captionExcerpt(item.caption, 100) || item.providerContentId,
          brandId: item.brandId,
          platform: item.platform,
          direction: 'outlier',
          metricKey: 'ENGAGEMENTS',
          observed: value,
          baseline: cohortMedian,
          baselineMethod: cohortMad && cohortMad > 0 ? 'median_mad' : 'median_zero_variance',
          baselineSamples: contentWithEngagement.length,
          robustScore,
          relativeChange: relative === null ? null : round(relative, 3),
          confidence: round(Math.min(0.85, 0.5 + Math.min(0.25, contentWithEngagement.length / 80)), 2),
          explanationSuppressed: false,
          suppressionReason: null,
          evidence: [
            { key: 'content_engagements', label: 'Content engagements (latest snapshot)', value, unit: 'count', period: item.snapshotDate ?? input.period.to },
            { key: 'cohort_median_engagements', label: 'Cohort median engagements', value: round(cohortMedian, 2), unit: 'count', period: evidencePeriod },
          ],
          limitations: [
            'Content engagement is a latest lifetime snapshot, not age-normalized; high-performing outliers should be reviewed for context.',
            'No causality is implied.',
          ],
        }))
      }
    }
  }

  // Keep output bounded and deterministic.
  items.sort((a, b) => b.confidence - a.confidence || String(b.detectedAt).localeCompare(String(a.detectedAt)) || a.id.localeCompare(b.id))
  suppressed.sort((a, b) => a.id.localeCompare(b.id))
  return {
    items: items.slice(0, 100),
    suppressed: suppressed.slice(0, 50),
    thresholds: {
      robustZ: config.anomalyRobustZ,
      relativeChange: config.anomalyRelativeChange,
      minBaselineSamples: config.anomalyMinBaselineSamples,
      minAbsoluteValue: config.anomalyMinAbsoluteValue,
    },
    caveats: [
      'Anomalies use robust median/MAD baselines over complete UTC days with minimum sample requirements and configurable thresholds.',
      'Signals explained by stale/missing data or incomplete recent coverage are suppressed, not presented as anomalies.',
      'No invented causation; anomalies are evidence for owner review only and never trigger publishing or new notification channels.',
    ],
  }
}

export { mean, metricCoveragePercent }
