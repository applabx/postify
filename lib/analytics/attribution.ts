import { prisma } from '../prisma'
import { parseDeterministicUtmContent, shortUtmHash, platformUtmCode } from './utm'

export type SocialPlatformKey =
  | 'LINKEDIN'
  | 'FACEBOOK'
  | 'INSTAGRAM'
  | 'THREADS'
  | 'TWITTER'
  | 'BLUESKY'
  | 'PINTEREST'
  | 'TUMBLR'
  | 'TELEGRAM'
  | 'YOUTUBE'
  | 'TIKTOK'
  | 'OTHER_SOCIAL'

export type AttributionType = 'utm_exact' | 'referral_inferred' | 'paid_inferred' | 'unattributed'

export const SOCIAL_PLATFORM_LABELS: Record<SocialPlatformKey, string> = {
  LINKEDIN: 'LinkedIn',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  THREADS: 'Threads',
  TWITTER: 'X / Twitter',
  BLUESKY: 'Bluesky',
  PINTEREST: 'Pinterest',
  TUMBLR: 'Tumblr',
  TELEGRAM: 'Telegram',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  OTHER_SOCIAL: 'Other social',
}

export const SOCIAL_PLATFORM_UTM_SOURCE: Record<SocialPlatformKey, string> = {
  LINKEDIN: 'linkedin',
  FACEBOOK: 'facebook',
  INSTAGRAM: 'instagram',
  THREADS: 'threads',
  TWITTER: 'x',
  BLUESKY: 'bluesky',
  PINTEREST: 'pinterest',
  TUMBLR: 'tumblr',
  TELEGRAM: 'telegram',
  YOUTUBE: 'youtube',
  TIKTOK: 'tiktok',
  OTHER_SOCIAL: 'social',
}

interface PlatformMatcher {
  platform: Exclude<SocialPlatformKey, 'OTHER_SOCIAL'>
  domains: string[]
  tokens: string[]
}

/**
 * Deterministic mapping of GA4 sessionSource values to social platforms.
 * Domain matches are known social referral domains; tokens cover UTM sources
 * and referrer short forms. This is attribution of traffic source, not an
 * assertion that a specific social account authored the post.
 */
const PLATFORM_MATCHERS: PlatformMatcher[] = [
  { platform: 'LINKEDIN', domains: ['linkedin.com', 'lnkd.in', 'licdn.com'], tokens: ['linkedin', 'lnkd', 'linkedinads'] },
  { platform: 'FACEBOOK', domains: ['facebook.com', 'fb.com', 'fb.me'], tokens: ['facebook', 'fb', 'meta'] },
  { platform: 'INSTAGRAM', domains: ['instagram.com', 'instagr.am'], tokens: ['instagram', 'ig'] },
  { platform: 'THREADS', domains: ['threads.net', 'threads.com'], tokens: ['threads', 'threads.net'] },
  { platform: 'TWITTER', domains: ['twitter.com', 'x.com', 't.co'], tokens: ['twitter', 'x', 't.co'] },
  { platform: 'BLUESKY', domains: ['bsky.app', 'bsky.social'], tokens: ['bluesky', 'bsky'] },
  { platform: 'PINTEREST', domains: ['pinterest.com', 'pin.it'], tokens: ['pinterest', 'pin.it'] },
  { platform: 'TUMBLR', domains: ['tumblr.com'], tokens: ['tumblr'] },
  { platform: 'TELEGRAM', domains: ['t.me', 'telegram.me', 'telegram.org'], tokens: ['telegram', 't.me'] },
  { platform: 'YOUTUBE', domains: ['youtube.com', 'youtu.be'], tokens: ['youtube', 'youtu.be'] },
  { platform: 'TIKTOK', domains: ['tiktok.com'], tokens: ['tiktok'] },
]

const SHORT_TOKENS = new Set(['fb', 'ig', 'x', 'tg', 'yt', 'tt', 'th', 'li', 'pin', 'tum', 'bsk'])

function cleanToken(value: string): string {
  return value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').replace(/[.,;:!?]+$/g, '')
}

function matchesPattern(source: string, pattern: string): boolean {
  if (!source || !pattern) return false
  if (source === pattern) return true
  if (pattern.includes('.')) {
    return source === pattern || source.endsWith(`.${pattern}`) || source.includes(`.${pattern}`)
  }
  if (SHORT_TOKENS.has(pattern)) return source === pattern
  return source === pattern || source.startsWith(`${pattern}_`) || source.startsWith(`${pattern}-`) || source.includes(pattern)
}

export function platformForSource(source: string): SocialPlatformKey | null {
  const cleaned = cleanToken(source)
  if (!cleaned) return null
  for (const matcher of PLATFORM_MATCHERS) {
    if (matcher.domains.some(domain => matchesPattern(cleaned, domain))) return matcher.platform
    if (matcher.tokens.some(token => matchesPattern(cleaned, token))) return matcher.platform
  }
  return null
}

function cleanDimension(value: string): string {
  const trimmed = value.trim()
  const lower = trimmed.toLowerCase()
  if (!trimmed || lower === '(not set)' || lower === '(not provided)' || lower === 'not set') return ''
  return trimmed
}

export interface TrafficSourceClassificationInput {
  source: string
  medium: string
  campaign?: string | null
  channelGroup?: string | null
  utmContent?: string | null
}

export interface TrafficSourceClassification {
  platform: SocialPlatformKey | null
  platformLabel: string | null
  isSocial: boolean
  isPaid: boolean
  isOrganicSocial: boolean
  attributionType: AttributionType
  exactUtm: boolean
  evidence: string
  normalized: {
    source: string
    medium: string
    campaign: string | null
    channelGroup: string | null
    utmContent: string | null
  }
}

const REFERRAL_OR_ORGANIC_MEDIA = new Set(['referral', 'organic', '(none)', 'none', ''])
const PAID_MEDIUM_PATTERNS = ['paid', 'cpc', 'ppc', 'cpm', 'cpv', 'paid_social', 'paid-social', 'paid social']

function isPaidMedium(medium: string): boolean {
  const lower = medium.toLowerCase()
  return PAID_MEDIUM_PATTERNS.some(pattern => lower === pattern || lower.includes(pattern))
}

/**
 * Deterministically classify a GA4 traffic-source row into:
 * - exact UTM-based attribution (utm_exact) when source/medium/campaign/content
 *   carry explicit UTM-style values (medium not referral/organic, or campaign/
 *   utm_content present);
 * - inferred paid social (paid_inferred) or organic/referral social
 *   (referral_inferred) when derived from channel group / known social source;
 * - unattributed for non-social traffic (direct, search, etc.).
 */
export function classifyTrafficSource(input: TrafficSourceClassificationInput): TrafficSourceClassification {
  const source = cleanDimension(input.source)
  const medium = cleanDimension(input.medium)
  const campaign = cleanDimension(input.campaign ?? '') || null
  const channelGroup = cleanDimension(input.channelGroup ?? '') || null
  const utmContent = cleanDimension(input.utmContent ?? '') || null
  const matchedPlatform = platformForSource(source)
  const groupLower = (channelGroup ?? '').toLowerCase()
  const channelGroupIsSocial = groupLower === 'organic social' || groupLower === 'paid social'
  const platform: SocialPlatformKey | null = matchedPlatform ?? (channelGroupIsSocial ? 'OTHER_SOCIAL' : null)
  const isSocial = Boolean(platform)
  const isPaid = isSocial && (
    groupLower === 'paid social' ||
    groupLower.includes('paid social') ||
    isPaidMedium(medium)
  )
  const mediumLower = medium.toLowerCase()
  const exactUtm = isSocial && (
    !REFERRAL_OR_ORGANIC_MEDIA.has(mediumLower) ||
    Boolean(campaign) ||
    Boolean(utmContent)
  )
  let attributionType: AttributionType = 'unattributed'
  if (isSocial) {
    if (exactUtm) attributionType = 'utm_exact'
    else if (isPaid) attributionType = 'paid_inferred'
    else attributionType = 'referral_inferred'
  }
  const evidenceParts: string[] = []
  if (source) evidenceParts.push(`source=${source}`)
  if (medium) evidenceParts.push(`medium=${medium}`)
  if (campaign) evidenceParts.push(`campaign=${campaign}`)
  if (utmContent) evidenceParts.push(`utm_content=${utmContent}`)
  if (channelGroup) evidenceParts.push(`channel=${channelGroup}`)
  if (attributionType === 'utm_exact') {
    evidenceParts.unshift('Exact UTM fields supplied by GA4 sessionSource/sessionMedium/sessionCampaign/sessionManualAdContent')
  } else if (attributionType === 'paid_inferred') {
    evidenceParts.unshift('Inferred from GA4 paid-social channel/medium pattern (no explicit UTM medium/campaign)')
  } else if (attributionType === 'referral_inferred') {
    evidenceParts.unshift('Inferred from known social referral domain/channel group (not exact UTM attribution)')
  } else {
    evidenceParts.unshift('Not classified as social traffic')
  }
  return {
    platform,
    platformLabel: platform ? SOCIAL_PLATFORM_LABELS[platform] : null,
    isSocial,
    isPaid,
    isOrganicSocial: isSocial && !isPaid,
    attributionType,
    exactUtm,
    evidence: evidenceParts.join('; '),
    normalized: { source, medium, campaign, channelGroup, utmContent },
  }
}

export interface AttributionIdentifier {
  reliable: boolean
  matchType: 'stored_utm_link' | 'deterministic_account_token' | 'unmatched' | 'malformed'
  platform: string | null
  accountId: string | null
  accountName: string | null
  contentRef: string | null
  postId: string | null
  postTargetId: string | null
  articleId: string | null
  campaign: string | null
  brandKey: string | null
  originalUrl: string | null
  taggedUrl: string | null
  note: string
}

/**
 * Resolve content/account attribution only with reliable identifiers:
 * 1. an explicitly saved Postify UTM link (stored UtmLink), or
 * 2. a deterministic account token whose platform+account hash matches exactly
 *    one owned connected account (account-level only; no content inference).
 * Never assigns a website session to a social account from source alone.
 */
export async function resolveTrafficAttributionIdentifier(input: {
  ownerId: string
  utmContent: string | null | undefined
  accounts?: Array<{ id: string; name: string; platform: string }>
}): Promise<AttributionIdentifier> {
  const raw = (input.utmContent ?? '').trim()
  if (!raw) {
    return {
      reliable: false, matchType: 'unmatched', platform: null, accountId: null, accountName: null,
      contentRef: null, postId: null, postTargetId: null, articleId: null, campaign: null, brandKey: null,
      originalUrl: null, taggedUrl: null,
      note: 'No utm_content value for this traffic row.',
    }
  }
  const link = await prisma.utmLink.findFirst({
    where: { ownerId: input.ownerId, utmContent: raw },
    orderBy: [{ createdAt: 'desc' }],
  })
  if (link) {
    const accounts = input.accounts ?? await prisma.socialAccount.findMany({
      where: { userId: input.ownerId },
      select: { id: true, name: true, platform: true },
    })
    const account = link.socialAccountId ? accounts.find(item => item.id === link.socialAccountId) : null
    return {
      reliable: true,
      matchType: 'stored_utm_link',
      platform: link.platform,
      accountId: link.socialAccountId,
      accountName: account?.name ?? null,
      contentRef: link.contentRef,
      postId: link.postId,
      postTargetId: link.postTargetId,
      articleId: link.articleId,
      campaign: link.campaign,
      brandKey: link.brandKey,
      originalUrl: link.originalUrl,
      taggedUrl: link.taggedUrl,
      note: 'Matched an explicitly saved Postify UTM link; account/content attribution is reliable for that tracked link.',
    }
  }
  const parsed = parseDeterministicUtmContent(raw)
  if (!parsed) {
    return {
      reliable: false, matchType: 'malformed', platform: null, accountId: null, accountName: null,
      contentRef: null, postId: null, postTargetId: null, articleId: null, campaign: null, brandKey: null,
      originalUrl: null, taggedUrl: null,
      note: 'utm_content does not match a saved Postify link or deterministic account token; no account/content assignment is made.',
    }
  }
  const accounts = input.accounts ?? await prisma.socialAccount.findMany({
    where: { userId: input.ownerId },
    select: { id: true, name: true, platform: true },
  })
  const matches = accounts.filter(account => {
    const code = platformUtmCode(account.platform)
    return code === parsed.platformCode && shortUtmHash(account.id, 6) === parsed.accountHash
  })
  if (matches.length === 1) {
    return {
      reliable: true,
      matchType: 'deterministic_account_token',
      platform: matches[0].platform,
      accountId: matches[0].id,
      accountName: matches[0].name,
      contentRef: null,
      postId: null,
      postTargetId: null,
      articleId: null,
      campaign: null,
      brandKey: null,
      originalUrl: null,
      taggedUrl: null,
      note: 'Matched a deterministic Postify account token; account-level attribution only (content reference was not saved).',
    }
  }
  return {
    reliable: false, matchType: 'unmatched', platform: null, accountId: null, accountName: null,
    contentRef: null, postId: null, postTargetId: null, articleId: null, campaign: null, brandKey: null,
    originalUrl: null, taggedUrl: null,
    note: 'No unique owned account matched the deterministic token; no account assignment is made.',
  }
}
