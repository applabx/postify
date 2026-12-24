import { createHash } from 'node:crypto'

/**
 * Deterministic, brand-aware UTM generation for future Postify publications.
 *
 * This module is intentionally pure and side-effect free:
 * - existing URL query parameters and fragments are preserved;
 * - existing utm_* parameters are replaced (never duplicated);
 * - the original destination URL and a canonical article identity that ignores
 *   utm_* parameters/fragments are always returned side by side;
 * - automatic insertion is opt-in (configuration `enabled` defaults to false)
 *   and historical published posts are never rewritten.
 */

export const UTM_PARAM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const
export type UtmParamKey = typeof UTM_PARAM_KEYS[number]

export const UTM_OBJECTIVE_LABELS = [
  'employer_enquiry',
  'candidate_registration',
  'job_application',
  'agency_enquiry',
  'contact_form_submission',
  'property_enquiry',
  'purchase',
  'other',
] as const

export type UtmObjectiveLabel = typeof UTM_OBJECTIVE_LABELS[number]

export interface UtmConfigValues {
  enabled: boolean
  mediumOrganic: string
  mediumPaid: string
  campaignDefault: string | null
  includeTerm: boolean
}

export const DEFAULT_UTM_CONFIG: UtmConfigValues = {
  enabled: false,
  mediumOrganic: 'organic_social',
  mediumPaid: 'paid_social',
  campaignDefault: null,
  includeTerm: false,
}

export const PLATFORM_UTM_SOURCE: Record<string, string> = {
  LINKEDIN: 'linkedin',
  FACEBOOK: 'facebook',
  INSTAGRAM: 'instagram',
  TWITTER: 'x',
  THREADS: 'threads',
  BLUESKY: 'bluesky',
  PINTEREST: 'pinterest',
  TUMBLR: 'tumblr',
  TELEGRAM: 'telegram',
  YOUTUBE: 'youtube',
  TIKTOK: 'tiktok',
  WORDPRESS: 'wordpress',
}

export class UtmError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.name = 'UtmError'
    this.code = code
  }
}

export interface UtmTagParams {
  source: string
  medium: string
  campaign: string
  content?: string | null
  term?: string | null
}

export interface UtmUrlResult {
  originalUrl: string
  taggedUrl: string
  canonicalUrl: string
  canonicalKey: string
  params: UtmTagParams
  existingUtmRemoved: Array<{ key: string; value: string }>
  preservedQueryParamCount: number
  fragment: string
}

export interface UtmPreviewInput {
  url: string
  brandKey?: string | null
  platform: string
  accountId?: string | null
  contentRef?: string | null
  campaign?: string | null
  paid?: boolean
  term?: string | null
  config?: Partial<UtmConfigValues>
}

export interface UtmPreviewResult {
  originalUrl: string
  taggedUrl: string
  canonicalUrl: string
  canonicalKey: string
  deterministic: {
    platform: string
    accountHash: string | null
    contentHash: string | null
    contentToken: string
  }
  params: UtmTagParams
  config: UtmConfigValues
  existingUtmReplaced: Array<{ key: string; value: string }>
  preservedQueryParamCount: number
  fragment: string
  warnings: string[]
  autoInsertionEnabled: boolean
  note: string
}

/** Normalize a UTM value into a deterministic lowercase URL-safe token. */
export function normalizeUtmValue(value: string, maxLength = 80): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._~-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!normalized) return 'unknown'
  return normalized.slice(0, maxLength)
}

export function shortUtmHash(value: string, length = 8): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, Math.max(1, Math.min(64, length)))
}

export function platformUtmCode(platform: string): string {
  const key = platform.trim().toUpperCase()
  const compact: Record<string, string> = {
    LINKEDIN: 'li',
    FACEBOOK: 'fb',
    INSTAGRAM: 'ig',
    TWITTER: 'x',
    THREADS: 'th',
    BLUESKY: 'bsk',
    PINTEREST: 'pin',
    TUMBLR: 'tum',
    TELEGRAM: 'tg',
    YOUTUBE: 'yt',
    TIKTOK: 'tt',
    WORDPRESS: 'wp',
  }
  return compact[key] ?? normalizeUtmValue(key || 'other', 6)
}

/**
 * Deterministic, URL-safe content identifier encoding platform, account and
 * content identity hashes. The token is stable for the same inputs and never
 * changes because of tag ordering or other query parameters.
 */
export function buildDeterministicUtmContent(input: {
  platform: string
  accountId?: string | null
  contentRef?: string | null
}): string {
  const code = platformUtmCode(input.platform)
  const accountHash = shortUtmHash(input.accountId?.trim() || 'unassigned', 6)
  const contentHash = shortUtmHash(input.contentRef?.trim() || 'none', 8)
  return `pf.${code}.${accountHash}.${contentHash}`
}

export function parseDeterministicUtmContent(value: string): {
  platformCode: string
  accountHash: string
  contentHash: string
} | null {
  const match = /^pf\.([a-z0-9]{1,8})\.([a-f0-9]{6})\.([a-f0-9]{8})$/.exec(value.trim().toLowerCase())
  if (!match) return null
  return { platformCode: match[1], accountHash: match[2], contentHash: match[3] }
}

function parseHttpUrl(value: string): URL {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new UtmError('Destination URL must be a valid absolute http(s) URL.', 'invalid_destination_url')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new UtmError('Destination URL must use http or https.', 'invalid_destination_url')
  }
  if (!parsed.hostname || /\s/.test(parsed.hostname)) {
    throw new UtmError('Destination URL is missing a valid hostname.', 'invalid_destination_url')
  }
  return parsed
}

function isUtmParamKey(key: string): boolean {
  return key.toLowerCase().startsWith('utm_')
}

/**
 * Remove all utm_* query parameters while preserving every other query
 * parameter (including repeated non-UTM params) and the original fragment.
 */
export function stripUtmParams(url: string): string {
  const parsed = parseHttpUrl(url)
  const kept: Array<[string, string]> = []
  parsed.searchParams.forEach((value, key) => {
    if (!isUtmParamKey(key)) kept.push([key, value])
  })
  const next = new URL(`${parsed.protocol}//${parsed.host}${parsed.pathname}`)
  for (const [key, value] of kept) next.searchParams.append(key, value)
  next.hash = parsed.hash
  return next.toString()
}

function canonicalArticleKeyFromParsed(parsed: URL): string {
  const qp: Array<[string, string]> = []
  parsed.searchParams.forEach((value, key) => {
    if (!isUtmParamKey(key)) qp.push([key, value])
  })
  qp.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
  const query = new URLSearchParams()
  for (const [key, value] of qp) query.append(key, value)
  const search = query.toString()
  const pathname = parsed.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/'
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  const port = parsed.port && !((parsed.protocol === 'https:' && parsed.port === '443') || (parsed.protocol === 'http:' && parsed.port === '80'))
    ? `:${parsed.port}`
    : ''
  return `${parsed.protocol.toLowerCase()}//${host}${port}${pathname}${search ? `?${search}` : ''}`
}

/**
 * Canonical article identity for duplicate-posting safeguards. Differently
 * tagged UTM variants (different source/medium/campaign/content/term or
 * parameter order) of the same destination resolve to the same key.
 */
export function canonicalArticleKey(url: string): string {
  return canonicalArticleKeyFromParsed(parseHttpUrl(url))
}

export function canonicalArticleUrl(url: string): string {
  return stripUtmParams(url)
}

export function hasUtmParams(url: string): boolean {
  const parsed = parseHttpUrl(url)
  let found = false
  parsed.searchParams.forEach((_value, key) => {
    if (isUtmParamKey(key)) found = true
  })
  return found
}

export function extractUtmParams(url: string): Record<string, string[]> {
  const parsed = parseHttpUrl(url)
  const out: Record<string, string[]> = {}
  parsed.searchParams.forEach((value, key) => {
    if (!isUtmParamKey(key)) return
    const normalized = key.toLowerCase()
    if (!out[normalized]) out[normalized] = []
    out[normalized].push(value)
  })
  return out
}

/** Tag a destination URL with deterministic UTM parameters. */
export function tagUrlWithUtm(originalUrl: string, params: UtmTagParams): UtmUrlResult {
  const parsed = parseHttpUrl(originalUrl)
  const source = normalizeUtmValue(params.source, 80)
  const medium = normalizeUtmValue(params.medium, 80)
  const campaign = normalizeUtmValue(params.campaign, 100)
  const content = params.content?.trim() ? normalizeUtmValue(params.content, 120) : null
  const term = params.term?.trim() ? normalizeUtmValue(params.term, 120) : null

  const kept: Array<[string, string]> = []
  const existingUtmRemoved: Array<{ key: string; value: string }> = []
  const seen = new Set<string>()
  parsed.searchParams.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (isUtmParamKey(key)) {
      existingUtmRemoved.push({ key: lower, value })
      return
    }
    kept.push([key, value])
  })

  const next = new URL(`${parsed.protocol}//${parsed.host}${parsed.pathname}`)
  for (const [key, value] of kept) next.searchParams.append(key, value)
  const appendUnique = (key: string, value: string | null) => {
    if (!value) return
    if (seen.has(key)) return
    seen.add(key)
    next.searchParams.append(key, value)
  }
  appendUnique('utm_source', source)
  appendUnique('utm_medium', medium)
  appendUnique('utm_campaign', campaign)
  appendUnique('utm_content', content)
  appendUnique('utm_term', term)
  if (parsed.hash) next.hash = parsed.hash

  const taggedUrl = next.toString()
  const canonicalKey = canonicalArticleKeyFromParsed(parsed)
  const canonicalUrl = stripUtmParams(originalUrl)
  return {
    originalUrl: originalUrl.trim(),
    taggedUrl,
    canonicalUrl,
    canonicalKey,
    params: { source, medium, campaign, content, term },
    existingUtmRemoved,
    preservedQueryParamCount: kept.length,
    fragment: parsed.hash,
  }
}

export function resolveUtmConfig(partial?: Partial<UtmConfigValues> | null): UtmConfigValues {
  const merged = { ...DEFAULT_UTM_CONFIG, ...(partial ?? {}) }
  return {
    enabled: merged.enabled === true,
    mediumOrganic: normalizeUtmValue(merged.mediumOrganic || DEFAULT_UTM_CONFIG.mediumOrganic, 80),
    mediumPaid: normalizeUtmValue(merged.mediumPaid || DEFAULT_UTM_CONFIG.mediumPaid, 80),
    campaignDefault: merged.campaignDefault?.trim() ? normalizeUtmValue(merged.campaignDefault, 100) : null,
    includeTerm: merged.includeTerm === true,
  }
}

export function previewUtm(input: UtmPreviewInput): UtmPreviewResult {
  const config = resolveUtmConfig(input.config)
  const platform = input.platform.trim().toUpperCase()
  if (!platform) throw new UtmError('Platform is required.', 'platform_required')
  const source = PLATFORM_UTM_SOURCE[platform] ?? normalizeUtmValue(platform, 40)
  const campaign = input.campaign?.trim()
    ? normalizeUtmValue(input.campaign, 100)
    : (config.campaignDefault ?? normalizeUtmValue(input.brandKey?.trim() || 'general', 100))
  const contentRef = input.contentRef?.trim() || null
  const accountId = input.accountId?.trim() || null
  const contentToken = contentRef
    ? buildDeterministicUtmContent({ platform, accountId, contentRef })
    : null
  const medium = input.paid ? config.mediumPaid : config.mediumOrganic
  const term = input.term?.trim() ? normalizeUtmValue(input.term, 120) : null
  const params = {
    source,
    medium,
    campaign,
    content: contentToken,
    term,
  }
  const tagged = tagUrlWithUtm(input.url, params)
  const warnings: string[] = []
  if (!input.brandKey?.trim()) warnings.push('No brand selected; campaign defaults to the provided campaign or "general".')
  if (!accountId) warnings.push('No account selected; account-level UTM attribution will not resolve.')
  if (!contentRef) warnings.push('No content reference provided; content-level UTM attribution will not resolve.')
  if (!config.enabled) warnings.push('Automatic UTM insertion is disabled for this brand; this is a preview only.')
  if (tagged.existingUtmRemoved.length > 0) {
    warnings.push(`Replaced ${tagged.existingUtmRemoved.length} existing utm_* parameter${tagged.existingUtmRemoved.length === 1 ? '' : 's'} to avoid duplicates.`)
  }
  if (term && !config.includeTerm) warnings.push('utm_term was explicitly provided but includeTerm is disabled in configuration.')
  return {
    originalUrl: tagged.originalUrl,
    taggedUrl: tagged.taggedUrl,
    canonicalUrl: tagged.canonicalUrl,
    canonicalKey: tagged.canonicalKey,
    deterministic: {
      platform,
      accountHash: accountId ? shortUtmHash(accountId, 6) : null,
      contentHash: contentRef ? shortUtmHash(contentRef, 8) : null,
      contentToken: contentToken ?? buildDeterministicUtmContent({ platform, accountId, contentRef }),
    },
    params: tagged.params,
    config,
    existingUtmReplaced: tagged.existingUtmRemoved,
    preservedQueryParamCount: tagged.preservedQueryParamCount,
    fragment: tagged.fragment,
    warnings,
    autoInsertionEnabled: config.enabled,
    note: 'Preview only by default. Postify does not rewrite historical posts or silently add UTM parameters to existing publishing flows. Original destination and canonical article identity are preserved for duplicate-posting safeguards.',
  }
}

/**
 * Whether two URLs address the same article after stripping/ignoring UTMs and
 * other tag-only differences. Useful for duplicate-posting safeguards.
 */
export function isSameCanonicalArticle(urlA: string, urlB: string): boolean {
  try {
    return canonicalArticleKey(urlA) === canonicalArticleKey(urlB)
  } catch {
    return false
  }
}
