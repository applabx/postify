import { createHash } from 'node:crypto'
import type { ClassificationResult, TopicTag } from './types'

export const CLASSIFIER_VERSION = 'topics-v1'

const TRACKING_PARAM_PREFIXES = ['utm_']
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'msclkid', 'igshid', 'mc_cid', 'mc_eid',
  'ref_src', 'ref_url', 'vero_id', 'oly_anon_id', 'oly_enc_id', '_hsenc', '_hsmi',
])

// Hosts that identify a social post rather than the underlying article. When
// the caption links an external article, prefer that article URL for canonical
// identity / repurposing dedupe.
const SOCIAL_HOST_SUFFIXES = [
  'linkedin.com', 'facebook.com', 'fb.com', 'instagram.com', 'x.com', 'twitter.com',
  'threads.net', 'bsky.app', 'pinterest.com', 'tumblr.com', 'tiktok.com',
  'youtube.com', 'youtu.be', 't.me', 'telegram.me', 'reddit.com',
]

export function normalizeUrlForCanonical(raw: string): string | null {
  const trimmed = raw.trim().replace(/[),.;:!?]+$/, '')
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    const url = new URL(trimmed)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    let pathname = url.pathname || '/'
    // Remove trailing slash except for root.
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '')
    const kept: Array<[string, string]> = []
    for (const [key, value] of url.searchParams.entries()) {
      const lower = key.toLowerCase()
      if (TRACKING_PARAMS.has(lower) || TRACKING_PARAM_PREFIXES.some(prefix => lower.startsWith(prefix))) continue
      kept.push([key, value])
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    const query = kept.length > 0
      ? `?${kept.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')}`
      : ''
    return `${host}${url.port && url.port !== '80' && url.port !== '443' ? `:${url.port}` : ''}${pathname}${query}`
  } catch {
    return null
  }
}

export function extractUrls(text: string | null | undefined): string[] {
  if (!text) return []
  const matches = text.match(/https?:\/\/[^\s<>"'\)\]]+/gi) ?? []
  return Array.from(new Set(matches.map(match => match.trim())))
}

export function isSocialHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return SOCIAL_HOST_SUFFIXES.some(suffix => lower === suffix || lower.endsWith(`.${suffix}`))
}

/**
 * Canonical content identity URL: prefer an external article URL referenced in
 * the caption; otherwise fall back to providerUrl. UTM params, fragments,
 * trailing slashes and host casing are normalized so duplicate variants match.
 */
export function contentCanonicalUrl(input: {
  caption?: string | null
  providerUrl?: string | null
  postUrl?: string | null
}): { canonicalUrl: string | null; rawUrl: string | null } {
  const candidates = extractUrls(input.caption)
  if (input.providerUrl) candidates.push(input.providerUrl)
  if (input.postUrl) candidates.push(input.postUrl)
  const normalized: Array<{ raw: string; canonical: string; social: boolean }> = []
  for (const raw of candidates) {
    const canonical = normalizeUrlForCanonical(raw)
    if (!canonical) continue
    try {
      const host = new URL(`https://${canonical}`).hostname
      normalized.push({ raw, canonical, social: isSocialHost(host) })
    } catch {
      // ignore malformed
    }
  }
  const preferred = normalized.find(item => !item.social) ?? normalized[0]
  return preferred ? { canonicalUrl: preferred.canonical, rawUrl: preferred.raw } : { canonicalUrl: null, rawUrl: null }
}

const STOPWORDS = new Set([
  'about', 'after', 'again', 'all', 'also', 'and', 'any', 'are', 'because', 'been', 'before',
  'being', 'between', 'both', 'but', 'can', 'could', 'did', 'does', 'doing', 'done', 'down',
  'during', 'each', 'few', 'for', 'from', 'had', 'has', 'have', 'having', 'here', 'how',
  'into', 'its', 'just', 'like', 'more', 'most', 'not', 'now', 'off', 'once', 'only', 'other',
  'our', 'out', 'over', 'own', 'same', 'should', 'some', 'such', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'too', 'under', 'until',
  'very', 'was', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will',
  'with', 'would', 'you', 'your', 'yours', 'ours', 'via', 'get', 'got', 'make', 'made', 'new',
  'one', 'two', 'use', 'using', 'used', 'read', 'see', 'join', 'share', 'click', 'link', 'more',
  'today', 'week', 'year', 'years', 'day', 'days', 'time', 'first', 'last', 'best', 'top',
  'https', 'http', 'www', 'com', 'org', 'net', 'html', 'php',
])

export const DEFAULT_TOPIC_TAXONOMY: Record<string, string[]> = {
  careers_hiring: ['hiring', 'job', 'jobs', 'career', 'careers', 'recruitment', 'recruit', 'recruiting', 'vacancy', 'vacancies', 'resume', 'cv', 'interview', 'interviews', 'onboarding', 'candidate', 'candidates', 'workforce'],
  leadership_workplace: ['leadership', 'leader', 'leaders', 'management', 'manager', 'managers', 'culture', 'workplace', 'team', 'teams', 'employee', 'employees', 'remote', 'hybrid', 'skills'],
  technology_data: ['technology', 'tech', 'software', 'data', 'cloud', 'automation', 'digital', 'engineering', 'developer', 'developers', 'cybersecurity', 'security', 'analytics', 'platform', 'api', 'ai'],
  property_real_estate: ['property', 'realestate', 'realty', 'housing', 'apartment', 'apartments', 'condo', 'condominium', 'villa', 'rent', 'rental', 'mortgage', 'landlord', 'tenant', 'tenants', 'lease'],
  finance_investment: ['finance', 'financial', 'investment', 'investing', 'investor', 'investors', 'market', 'markets', 'stocks', 'funding', 'revenue', 'budget', 'tax', 'banking', 'fintech'],
  sustainability_esg: ['sustainability', 'sustainable', 'esg', 'climate', 'green', 'energy', 'renewable', 'recycling', 'environment', 'carbon'],
  events_community: ['event', 'events', 'webinar', 'webinars', 'workshop', 'conference', 'summit', 'meetup', 'community', 'charity', 'volunteer', 'partnership', 'partner', 'donation'],
  product_service: ['product', 'products', 'service', 'services', 'feature', 'features', 'release', 'solution', 'solutions', 'demo', 'customer', 'customers', 'client', 'clients', 'case', 'testimonial', 'results'],
  education_insights: ['guide', 'guides', 'tutorial', 'howto', 'tips', 'learn', 'learning', 'course', 'training', 'insight', 'insights', 'research', 'report', 'reporting', 'study', 'whitepaper', 'blog'],
  marketing_growth: ['marketing', 'brand', 'branding', 'campaign', 'campaigns', 'social', 'content', 'seo', 'advertising', 'growth', 'audience', 'engagement'],
}

export function tokenizeText(value: string): string[] {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  return normalized.match(/[a-z0-9][a-z0-9'-]{1,}/g) ?? []
}

export function extractHashtags(text: string): string[] {
  const tags = new Set<string>()
  for (const match of text.matchAll(/#([\p{L}\p{N}_-]{2,50})/gu)) {
    const tag = match[1].normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (tag) tags.add(tag)
  }
  return [...tags].sort()
}

export function extractKeywords(text: string, limit = 8): string[] {
  // Exclude raw URLs, then tokenize remaining text; URL path slugs are added
  // separately by classifyContent so tracking params do not pollute topics.
  const withoutUrls = text.replace(/https?:\/\/[^\s<>"'\)\]]+/gi, ' ')
  const counts = new Map<string, number>()
  for (const token of tokenizeText(withoutUrls)) {
    const clean = token.replace(/^['-]+|['-]+$/g, '')
    if (clean.length < 3 || clean.length > 40) continue
    if (STOPWORDS.has(clean) || /^\d+$/.test(clean)) continue
    counts.set(clean, (counts.get(clean) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([keyword]) => keyword)
}

export function contentTextForClassification(input: {
  caption?: string | null
  providerUrl?: string | null
  mediaType?: string | null
}): { text: string; contentHash: string } {
  const canonical = contentCanonicalUrl({ caption: input.caption, providerUrl: input.providerUrl }).canonicalUrl
  const slugText = canonical
    ? canonical
        .replace(/^[^/]*/, '')
        .replace(/[?#].*$/, '')
        .replace(/[/_.-]+/g, ' ')
    : ''
  const text = [input.caption ?? '', slugText, input.mediaType ?? ''].join(' ').trim()
  const contentHash = createHash('sha256')
    .update(JSON.stringify({ text: (input.caption ?? '').trim(), canonical, mediaType: input.mediaType ?? null }))
    .digest('hex')
  return { text, contentHash }
}

export function classificationCacheKey(contentHash: string, classifierVersion = CLASSIFIER_VERSION): string {
  return `postify:analytics:intelligence:topic:${classifierVersion}:${contentHash}`
}

/**
 * Deterministic lightweight topic classifier. No external calls, no claim of
 * external market demand or SEO volume. Results are keyed by content hash and
 * classifier version so callers can cache them safely.
 */
export function classifyContent(input: {
  caption?: string | null
  providerUrl?: string | null
  mediaType?: string | null
  brandTerms?: string[]
  taxonomy?: Record<string, string[]>
  now?: Date
}): ClassificationResult {
  const { text, contentHash } = contentTextForClassification(input)
  const taxonomy = input.taxonomy ?? DEFAULT_TOPIC_TAXONOMY
  const tokens = new Set(tokenizeText(text))
  const keywords = extractKeywords(text)
  const hashtags = extractHashtags(text ?? '')
  const tags = new Map<string, TopicTag>()

  for (const [category, words] of Object.entries(taxonomy)) {
    const matched = words.some(word => tokens.has(word) || hashtags.includes(word.replace(/[^a-z0-9]/g, '')))
    if (matched) {
      tags.set(`taxonomy:${category}`, {
        key: `taxonomy:${category}`,
        label: category.replace(/_/g, ' '),
        source: 'taxonomy',
        brandSpecific: false,
      })
    }
  }

  for (const hashtag of hashtags.slice(0, 8)) {
    tags.set(`hashtag:${hashtag}`, {
      key: `hashtag:${hashtag}`,
      label: `#${hashtag}`,
      source: 'hashtag',
      brandSpecific: false,
    })
  }

  const brandTerms = (input.brandTerms ?? [])
    .map(term => term.replace(/^#/, '').trim().toLowerCase())
    .filter(term => term.length >= 2)
  for (const term of brandTerms) {
    const termTokens = tokenizeText(term)
    const matched = termTokens.length > 0 && termTokens.every(token => tokens.has(token) || hashtags.includes(token))
    if (matched || hashtags.includes(term.replace(/[^a-z0-9]/g, ''))) {
      tags.set(`brand:${term}`, {
        key: `brand:${term}`,
        label: term,
        source: 'brand',
        brandSpecific: true,
      })
    }
  }

  if (tags.size === 0 && keywords.length > 0) {
    for (const keyword of keywords.slice(0, 2)) {
      tags.set(`keyword:${keyword}`, {
        key: `keyword:${keyword}`,
        label: keyword,
        source: 'keyword',
        brandSpecific: false,
      })
    }
  }

  const orderedTags = [...tags.values()].sort((a, b) => {
    const priority: Record<TopicTag['source'], number> = { taxonomy: 0, brand: 1, hashtag: 2, keyword: 3 }
    return priority[a.source] - priority[b.source] || a.key.localeCompare(b.key)
  })

  return {
    classifierVersion: CLASSIFIER_VERSION,
    contentHash,
    keywords: keywords.length > 0 ? keywords : hashtags.slice(0, 5),
    hashtags,
    tags: orderedTags,
    primaryTopic: orderedTags[0] ?? null,
  }
}

const TIME_SENSITIVE_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\bdeadline\b/i, label: 'deadline' },
  { regex: /\b(?:register|registration|apply|applications?)\s+(?:by|before|closes?|ends?)\b/i, label: 'registration deadline' },
  { regex: /\b(?:limited\s+time|last\s+chance|ends?\s+soon|closing\s+soon|expires?|expiring)\b/i, label: 'expiry language' },
  { regex: /\b(?:today|tonight|tomorrow|this\s+weekend|this\s+week)\b/i, label: 'relative date' },
  { regex: /\b(?:happening|starts?|begins?|join\s+us)\s+(?:today|now|tomorrow|on)\b/i, label: 'event timing' },
  { regex: /\b(?:sale|offer|promotion|discount)\s+ends?\b/i, label: 'offer deadline' },
  { regex: /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/i, label: 'calendar date' },
  { regex: /\b\d{4}-\d{2}-\d{2}\b/, label: 'date token' },
]

export function detectTimeSensitivity(caption: string | null | undefined, now: Date = new Date()): {
  flagged: boolean
  expired: boolean
  signals: string[]
} {
  if (!caption) return { flagged: false, expired: false, signals: [] }
  const signals: string[] = []
  let expired = false
  for (const pattern of TIME_SENSITIVE_PATTERNS) {
    if (pattern.regex.test(caption)) signals.push(pattern.label)
  }
  const currentYear = now.getUTCFullYear()
  for (const match of caption.matchAll(/\b(19|20)\d{2}\b/g)) {
    const year = Number(match[0])
    if (year < currentYear) {
      signals.push(`past year ${year}`)
      expired = true
    } else if (year >= currentYear && year <= currentYear + 1) {
      signals.push(`year ${year}`)
    }
  }
  for (const match of caption.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`)
    if (Number.isFinite(date.getTime()) && date.getTime() < now.getTime()) {
      signals.push(`past date ${match[0]}`)
      expired = true
    }
  }
  const uniqueSignals = [...new Set(signals)]
  return { flagged: uniqueSignals.length > 0, expired, signals: uniqueSignals }
}

export function captionExcerpt(caption: string | null | undefined, maxLength = 160): string {
  const clean = (caption ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLength) return clean
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`
}

export function sanitizeForAi(input: string, maxLength = 180): string {
  return input
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/@[A-Za-z0-9_.-]{2,}/g, '[handle]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}
