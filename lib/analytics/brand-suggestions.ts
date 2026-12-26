import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { loadBrandGroupsForOwner, openClawKeysForAccount, parseInternalBrands } from './brands'
import {
  assignAccountsBrandForOwner,
  BrandManagementError,
  createBrandForOwner,
  type BulkAssignResult,
} from './brand-management'
import { BRAND_KEY_PATTERN } from './brands'

type Env = Record<string, string | undefined>

export class BrandSuggestionError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'BrandSuggestionError'
    this.code = code
    this.status = status
  }
}

export type SuggestionConfidence = 'high' | 'medium' | 'low' | 'none'
export type SuggestionSource = 'existing' | 'explicit_brand' | 'openclaw' | 'internal_publish' | 'website_domain' | 'linked_domain' | 'inventory_domain' | 'unresolved'

export interface BrandSuggestionEvidence {
  type: SuggestionSource
  summary: string
  details?: string
}

export interface BrandSuggestion {
  id: string
  accountId: string
  accountIdentity: {
    name: string
    platform: string
    accountType: string
    handle: string | null
    externalId: string
    inventoryId: string | null
    effectiveBrandId: string | null
    effectiveBrandKey: string | null
    effectiveBrandName: string | null
    effectiveBrandSource: string | null
    assignmentLocked: boolean
    openclawBrandKeys: string[]
  }
  proposedBrand: {
    existingBrandId: string | null
    key: string | null
    name: string | null
    source: SuggestionSource
    candidateNew: boolean
  }
  evidence: BrandSuggestionEvidence[]
  linkedDomains: Array<{ domain: string; rootDomain: string; contentHits: number; accountsSharingRoot: number }>
  confidence: SuggestionConfidence
  confidenceScore: number
  conflicts: string[]
  requiresOwnerConfirmation: true
  canApproveDirectly: boolean
  reviewStatus: 'pending' | 'approved' | 'corrected' | 'rejected' | 'already_assigned'
  reviewDecision: {
    decision: string
    targetBrandId: string | null
    targetBrandKey: string | null
    targetBrandName: string | null
    reviewedAt: string
  } | null
}

export interface BrandSuggestionsResponse {
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  suggestions: BrandSuggestion[]
  summary: {
    totalAccounts: number
    unclassified: number
    mappedByOpenClaw: number
    explicitlyMapped: number
    pendingReview: number
    pendingHighConfidence: number
    pendingMediumConfidence: number
    pendingLowConfidence: number
    pendingUnresolved: number
    approved: number
    corrected: number
    rejected: number
    conflicts: number
    candidateBrands: Array<{
      key: string | null
      name: string
      source: SuggestionSource
      candidateNew: boolean
      accountIds: string[]
      highConfidenceAccounts: number
      evidenceSummary: string
    }>
  }
  notes: string[]
}

const SOCIAL_AND_SHORTENER_DOMAINS = [
  'linkedin.com', 'lnkd.in', 'licdn.com', 'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'instagr.am',
  'threads.net', 'threads.com', 'twitter.com', 'x.com', 't.co', 'bsky.app', 'bsky.social', 'tiktok.com',
  'pinterest.com', 'pin.it', 'tumblr.com', 't.me', 'telegram.me', 'telegram.org', 'youtube.com', 'youtu.be',
  'bit.ly', 'tinyurl.com', 'goo.gl', 'ow.ly', 'buff.ly', 'rebrand.ly', 'linktr.ee', 'cloudinary.com',
  'res.cloudinary.com', 'google.com', 'googleusercontent.com', 'wordpress.com', 'wordpress.org', 'wixsite.com',
  'squarespace.com', 'shopify.com', 'medium.com', 'substack.com', 'github.com', 'gitlab.com',
]

const ALLOWED_TLDS = new Set([
  'com', 'net', 'org', 'io', 'co', 'ai', 'app', 'dev', 'vn', 'sg', 'my', 'id', 'th', 'ph', 'uk', 'us',
  'au', 'ca', 'ae', 'jp', 'kr', 'in', 'info', 'biz', 'me', 'xyz', 'tech', 'online', 'site', 'store', 'shop',
  'blog', 'pro', 'edu', 'gov', 'asia', 'eu', 'de', 'fr', 'es', 'it', 'nl', 'se', 'no', 'fi', 'dk', 'ch',
  'at', 'be', 'pl', 'tr', 'ru', 'br', 'mx', 'za', 'nz', 'hk', 'tw', 'cn', 'live', 'life', 'world', 'agency',
  'media', 'digital', 'solutions', 'services', 'consulting', 'careers', 'jobs', 'work', 'studio', 'design',
])

function hostIsExcluded(host: string): boolean {
  return SOCIAL_AND_SHORTENER_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))
}

export function extractPublicDomainsFromText(text: string): string[] {
  if (!text) return []
  const out: string[] = []
  const seen = new Set<string>()
  const regex = /(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))(?::\d+)?(?:\/[^\s)'"<>]*)?/gi
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const host = match[1].toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    const tld = match[2].toLowerCase()
    if (!ALLOWED_TLDS.has(tld)) continue
    if (host.length > 200 || host.includes('..')) continue
    if (hostIsExcluded(host)) continue
    if (!seen.has(host)) {
      seen.add(host)
      out.push(host)
    }
  }
  return out
}

function rootDomainFor(host: string): string {
  const labels = host.split('.')
  if (labels.length <= 2) return host
  const secondLevel = labels[labels.length - 2]
  const topLevel = labels[labels.length - 1]
  const twoPart = new Set(['co.uk', 'com.au', 'com.sg', 'co.id', 'com.my', 'co.th', 'co.jp', 'com.ph', 'com.vn', 'co.vn', 'net.vn', 'org.vn'])
  if (twoPart.has(`${secondLevel}.${topLevel}`) && labels.length >= 3) return labels.slice(-3).join('.')
  return labels.slice(-2).join('.')
}

function domainKey(domain: string): string {
  return domain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56)
}

function candidateKeyForDomain(domain: string): string {
  const key = domainKey(rootDomainFor(domain))
  return key ? `domain-${key}` : 'domain-candidate'
}

function suggestionHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
}

function isSpeculativeFixture(accountName: string): boolean {
  return accountName.startsWith('[fixture]')
}

interface DomainHit {
  host: string
  rootDomain: string
  hits: number
}

export async function buildBrandSuggestionsForOwner(
  owner: { id: string; email?: string | null },
  env: Env = process.env,
): Promise<BrandSuggestionsResponse> {
  const internalBrands = parseInternalBrands(env)
  const [brandRows, accountRows, inventoryRows, websiteRows, decisions, executions, contentRows, groups] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, isActive: true },
      orderBy: [{ name: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: { id: true, platform: true, accountType: true, externalId: true, name: true, handle: true, brandId: true, isActive: true },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
    prisma.accountInventory.findMany({
      where: { ownerId: owner.id },
      select: { id: true, postifyAccountId: true, brandId: true, profileUrl: true, providerAccountId: true, notes: true },
    }),
    prisma.website.findMany({
      where: { ownerId: owner.id },
      select: { id: true, name: true, domain: true, canonicalHostname: true, brandKey: true, brandId: true },
    }),
    prisma.brandSuggestionDecision.findMany({
      where: { ownerId: owner.id },
      orderBy: [{ reviewedAt: 'desc' }],
    }),
    prisma.internalPublishExecution.findMany({
      where: { ownerId: owner.id },
      select: { destinationAccountId: true, brandId: true, articleUrl: true, platform: true },
      orderBy: [{ createdAt: 'desc' }],
      take: 3000,
    }).catch(() => []),
    prisma.$queryRaw<Array<{ accountId: string; caption: string | null; providerUrl: string | null }>>(Prisma.sql`
      WITH ranked AS (
        SELECT c."socialAccountId" AS "accountId", c.caption, c."providerUrl",
               ROW_NUMBER() OVER (PARTITION BY c."socialAccountId" ORDER BY c."publishedAt" DESC NULLS LAST, c.id DESC) AS rn
        FROM "AnalyticsContent" c
        JOIN "SocialAccount" a ON a.id = c."socialAccountId"
        WHERE a."userId" = ${owner.id}
      )
      SELECT "accountId", caption, "providerUrl" FROM ranked WHERE rn <= 80
    `).catch(() => []),
    loadBrandGroupsForOwner(owner, env),
  ])
  const brandById = new Map(brandRows.map(brand => [brand.id, brand]))
  const brandByKey = new Map(brandRows.map(brand => [brand.key, brand]))
  const effectiveByAccount = new Map<string, (typeof groups.brands)[number]>()
  for (const group of groups.brands) {
    for (const accountId of group.accountIds) effectiveByAccount.set(accountId, group)
  }
  const inventoryByAccount = new Map<string, (typeof inventoryRows)[number]>()
  for (const record of inventoryRows) {
    if (record.postifyAccountId) inventoryByAccount.set(record.postifyAccountId, record)
  }
  const websiteByDomain = new Map<string, (typeof websiteRows)[number]>()
  for (const website of websiteRows) {
    websiteByDomain.set(website.domain.toLowerCase(), website)
    websiteByDomain.set(website.canonicalHostname.toLowerCase(), website)
  }

  // Internal publish ledger evidence: brand + linked article domains per account.
  const execBrandCountsByAccount = new Map<string, Map<string, number>>()
  const execDomainsByAccount = new Map<string, Map<string, number>>()
  for (const execution of executions) {
    if (!execBrandCountsByAccount.has(execution.destinationAccountId)) execBrandCountsByAccount.set(execution.destinationAccountId, new Map())
    const brandCounts = execBrandCountsByAccount.get(execution.destinationAccountId)!
    brandCounts.set(execution.brandId, (brandCounts.get(execution.brandId) ?? 0) + 1)
    if (execution.articleUrl) {
      for (const host of extractPublicDomainsFromText(execution.articleUrl)) {
        if (!execDomainsByAccount.has(execution.destinationAccountId)) execDomainsByAccount.set(execution.destinationAccountId, new Map())
        const map = execDomainsByAccount.get(execution.destinationAccountId)!
        map.set(host, (map.get(host) ?? 0) + 1)
      }
    }
  }

  // Linked domain evidence from recent linked content captions/URLs.
  const contentDomainsByAccount = new Map<string, Map<string, number>>()
  for (const row of contentRows) {
    const hosts = new Set([
      ...extractPublicDomainsFromText(row.caption ?? ''),
      ...extractPublicDomainsFromText(row.providerUrl ?? ''),
    ])
    if (hosts.size === 0) continue
    if (!contentDomainsByAccount.has(row.accountId)) contentDomainsByAccount.set(row.accountId, new Map())
    const map = contentDomainsByAccount.get(row.accountId)!
    for (const host of hosts) map.set(host, (map.get(host) ?? 0) + 1)
  }
  const rootAccounts = new Map<string, Set<string>>()
  for (const [accountId, hosts] of contentDomainsByAccount) {
    for (const host of hosts.keys()) {
      const root = rootDomainFor(host)
      if (!rootAccounts.has(root)) rootAccounts.set(root, new Set())
      rootAccounts.get(root)!.add(accountId)
    }
  }
  for (const [accountId, hosts] of execDomainsByAccount) {
    for (const host of hosts.keys()) {
      const root = rootDomainFor(host)
      if (!rootAccounts.has(root)) rootAccounts.set(root, new Set())
      rootAccounts.get(root)!.add(accountId)
    }
  }

  const decisionByKey = new Map<string, (typeof decisions)[number]>()
  const latestDecisionByAccount = new Map<string, (typeof decisions)[number]>()
  for (const decision of decisions) {
    decisionByKey.set(`${decision.accountId}:${decision.suggestionId}`, decision)
    if (!latestDecisionByAccount.has(decision.accountId)) latestDecisionByAccount.set(decision.accountId, decision)
  }

  const suggestions: BrandSuggestion[] = []
  for (const account of accountRows) {
    const effective = effectiveByAccount.get(account.id) ?? null
    const inventory = inventoryByAccount.get(account.id) ?? null
    const openclawKeys = openClawKeysForAccount(owner.email, account, internalBrands)
    const assignmentLocked = openclawKeys.length > 0
    const evidence: BrandSuggestionEvidence[] = []
    const conflicts: string[] = []
    let proposed: BrandSuggestion['proposedBrand'] = {
      existingBrandId: null, key: null, name: null, source: 'unresolved', candidateNew: false,
    }
    let confidence: SuggestionConfidence = 'none'
    let confidenceScore = 0
    let canApproveDirectly = false

    const setProposal = (
      source: SuggestionSource,
      key: string | null,
      name: string | null,
      existingBrandId: string | null,
      candidateNew: boolean,
      conf: SuggestionConfidence,
      score: number,
    ) => {
      proposed = { existingBrandId, key, name, source, candidateNew }
      confidence = conf
      confidenceScore = score
      canApproveDirectly = Boolean(key || existingBrandId) && source !== 'unresolved'
    }
    const proposalForKey = (key: string, name: string, source: SuggestionSource, existingBrandId?: string | null, candidateNewOverride?: boolean) => {
      const persisted = brandById.get(existingBrandId ?? '') ?? brandByKey.get(key) ?? null
      const openclawKey = openclawKeys.includes(key) || Object.keys(internalBrands).some(internalKey => {
        const cfg = internalBrands[internalKey]
        return internalKey === key && (cfg.ownerEmail ?? '').trim().toLowerCase() === (owner.email ?? '').trim().toLowerCase()
      })
      if (persisted) {
        setProposal(source === 'existing' ? 'existing' : source, persisted.key, persisted.name, persisted.id, false, confidence, confidenceScore)
      } else if (openclawKey) {
        setProposal(source === 'existing' ? 'openclaw' : source, key, name || key, null, false, confidence, confidenceScore)
      } else {
        setProposal(source, key, name || key, null, candidateNewOverride ?? true, confidence, confidenceScore)
      }
    }

    // Priority 1 — already authoritatively mapped (explicit or OpenClaw allowlist).
    if (account.brandId && brandById.has(account.brandId)) {
      const brand = brandById.get(account.brandId)!
      setProposal('existing', brand.key, brand.name, brand.id, false, 'high', 0.99)
      evidence.push({
        type: 'explicit_brand',
        summary: `Account is explicitly assigned to persisted brand ${brand.name} (${brand.key}).`,
      })
    }
    if (openclawKeys.length > 0) {
      const key = openclawKeys[0]
      if (!proposed.key) {
        proposalForKey(key, key, 'openclaw')
        setProposal('openclaw', brandByKey.get(key)?.key ?? key, brandByKey.get(key)?.name ?? key, brandByKey.get(key)?.id ?? null, false, 'high', 0.99)
      }
      evidence.push({
        type: 'openclaw',
        summary: `OpenClaw POSTIFY_INTERNAL_BRANDS allowlist maps this account to brand key "${key}" (authoritative lock).`,
      })
      if (proposed.key && !openclawKeys.includes(proposed.key)) {
        conflicts.push(`Account is OpenClaw-locked to brand key "${openclawKeys.join(', ')}"; proposed brand "${proposed.key}" conflicts with the authoritative mapping.`)
      }
    } else if (proposed.key && account.brandId) {
      // Explicit brand without OpenClaw lock: no conflict.
    }

    // Internal publish ledger evidence.
    const execBrands = execBrandCountsByAccount.get(account.id)
    if (execBrands && execBrands.size > 0) {
      const sorted = [...execBrands.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      const [ledgerBrand, count] = sorted[0]
      evidence.push({
        type: 'internal_publish',
        summary: `Postify internal publishing ledger records ${count} execution${count === 1 ? '' : 's'} for this account under brand "${ledgerBrand}".`,
        details: sorted.length > 1 ? `Other ledger brand keys: ${sorted.slice(1).map(([key, n]) => `${key} (${n})`).join(', ')}` : undefined,
      })
      if (sorted.length > 1) {
        conflicts.push(`Internal publishing ledger contains multiple brand keys for this account (${sorted.map(([key]) => key).join(', ')}); majority suggestion is "${ledgerBrand}".`)
      }
      if (proposed.key && proposed.key !== ledgerBrand) {
        conflicts.push(`Internal publishing ledger brand "${ledgerBrand}" conflicts with proposed brand "${proposed.key}"${assignmentLocked ? ` (account is OpenClaw-locked to ${openclawKeys.join(', ')})` : ''}.`)
      }
      if (!proposed.key) {
        proposalForKey(ledgerBrand, ledgerBrand, 'internal_publish')
        setProposal(
          'internal_publish',
          brandByKey.get(ledgerBrand)?.key ?? ledgerBrand,
          brandByKey.get(ledgerBrand)?.name ?? ledgerBrand,
          brandByKey.get(ledgerBrand)?.id ?? null,
          !brandByKey.has(ledgerBrand) && !openclawKeys.includes(ledgerBrand),
          sorted.length > 1 ? 'medium' : 'high',
          sorted.length > 1 ? 0.72 : 0.9,
        )
      }
    }

    // Inventory explicit brand or profile URL domain evidence.
    let inventoryDomainHit: DomainHit | null = null
    if (inventory) {
      if (inventory.brandId && brandById.has(inventory.brandId)) {
        const brand = brandById.get(inventory.brandId)!
        evidence.push({
          type: 'existing',
          summary: `Inventory record is linked to persisted brand ${brand.name} (${brand.key}).`,
        })
        if (!proposed.key) {
          setProposal('existing', brand.key, brand.name, brand.id, false, 'high', 0.96)
        } else if (proposed.key !== brand.key) {
          conflicts.push(`Inventory record brand "${brand.key}" conflicts with proposed brand "${proposed.key}".`)
        }
      }
      if (inventory.profileUrl) {
        const profileHosts = extractPublicDomainsFromText(inventory.profileUrl)
        if (profileHosts.length > 0) {
          inventoryDomainHit = { host: profileHosts[0], rootDomain: rootDomainFor(profileHosts[0]), hits: 1 }
        }
      }
    }

    // Linked domains: combine inventory profile domain, internal-publish article domains and content captions.
    const domainHits = new Map<string, number>()
    if (inventoryDomainHit) domainHits.set(inventoryDomainHit.host, (domainHits.get(inventoryDomainHit.host) ?? 0) + 1)
    for (const [host, count] of execDomainsByAccount.get(account.id) ?? []) {
      domainHits.set(host, (domainHits.get(host) ?? 0) + count)
    }
    for (const [host, count] of contentDomainsByAccount.get(account.id) ?? []) {
      domainHits.set(host, (domainHits.get(host) ?? 0) + count)
    }
    const linkedDomains = [...domainHits.entries()]
      .map(([host, hits]) => ({
        domain: host,
        rootDomain: rootDomainFor(host),
        contentHits: hits,
        accountsSharingRoot: rootAccounts.get(rootDomainFor(host))?.size ?? 1,
      }))
      .sort((a, b) => (b.accountsSharingRoot - a.accountsSharingRoot) || (b.contentHits - a.contentHits) || a.domain.localeCompare(b.domain))
      .slice(0, 8)

    // Website registry matches are owner-verified domain→brand mappings (highest domain evidence).
    for (const hit of linkedDomains) {
      const website = websiteByDomain.get(hit.domain) ?? websiteByDomain.get(hit.rootDomain) ??
        websiteRows.find(site => hit.domain.endsWith(`.${site.domain.toLowerCase()}`) || hit.rootDomain === site.domain.toLowerCase())
      if (!website) continue
      const persisted = brandById.get(website.brandId ?? '') ?? brandByKey.get(website.brandKey) ?? null
      evidence.push({
        type: 'website_domain',
        summary: `Linked domain ${hit.rootDomain} matches the owner-configured website "${website.name}" mapped to brand "${persisted?.name ?? website.brandKey}".`,
        details: `Domain evidence found in ${hit.contentHits} linked content/ledger item${hit.contentHits === 1 ? '' : 's'}. Verify ownership before approving.`,
      })
      if (!proposed.key) {
        proposalForKey(
          website.brandKey,
          persisted?.name ?? website.brandKey,
          'website_domain',
          persisted?.id ?? website.brandId ?? null,
          !persisted,
        )
        setProposal(
          'website_domain',
          persisted?.key ?? website.brandKey,
          persisted?.name ?? website.brandKey,
          persisted?.id ?? website.brandId ?? null,
          !persisted,
          'high',
          0.88,
        )
      } else if (proposed.key !== website.brandKey) {
        conflicts.push(`Linked domain ${hit.rootDomain} is mapped to website brand "${website.brandKey}" which conflicts with proposed brand "${proposed.key}".`)
      }
      break
    }

    if (!proposed.key) {
      const ownTop = linkedDomains.find(hit => !hostIsExcluded(hit.domain))
      if (ownTop) {
        const key = candidateKeyForDomain(ownTop.rootDomain)
        const strong = ownTop.contentHits >= 3 || (ownTop.accountsSharingRoot ?? 1) > 1
        evidence.push({
          type: inventoryDomainHit && ownTop.domain === inventoryDomainHit.host ? 'inventory_domain' : 'linked_domain',
          summary: `Linked domain ${ownTop.rootDomain} appears in ${ownTop.contentHits} recent content/ledger item${ownTop.contentHits === 1 ? '' : 's'} for this account${(ownTop.accountsSharingRoot ?? 1) > 1 ? ` and ${ownTop.accountsSharingRoot - 1} other account(s)` : ''}.`,
          details: `Candidate brand derived from a linked public domain, not from the account name. Owner confirmation is required before creating a brand or assigning the account.`,
        })
        setProposal('linked_domain', key, ownTop.rootDomain, null, true, strong ? 'medium' : 'low', strong ? 0.62 : 0.42)
      } else if (inventoryDomainHit) {
        const key = candidateKeyForDomain(inventoryDomainHit.rootDomain)
        evidence.push({
          type: 'inventory_domain',
          summary: `Inventory profile URL references domain ${inventoryDomainHit.rootDomain}.`,
          details: 'Candidate brand derived from a linked domain; owner confirmation is required.',
        })
        setProposal('inventory_domain', key, inventoryDomainHit.rootDomain, null, true, 'low', 0.4)
      }
    }

    if (evidence.length === 0) {
      evidence.push({
        type: 'unresolved',
        summary: 'No authoritative brand evidence was found in OpenClaw mappings, internal publishing ledger, verified websites or linked domains. Account name/handle were not used as a sole basis for assignment.',
      })
      proposed = { existingBrandId: null, key: null, name: null, source: 'unresolved', candidateNew: false }
      confidence = 'none'
      confidenceScore = 0
      canApproveDirectly = false
    }

    if (proposed.key && proposed.candidateNew) {
      const reservedByOther = Object.entries(internalBrands).some(([key, cfg]) =>
        key === proposed.key && (cfg.ownerEmail ?? '').trim().toLowerCase() !== (owner.email ?? '').trim().toLowerCase(),
      )
      if (reservedByOther) conflicts.push(`Candidate brand key "${proposed.key}" is reserved by another owner in OpenClaw configuration.`)
    }
    if (assignmentLocked && proposed.key && !openclawKeys.includes(proposed.key)) {
      canApproveDirectly = false
    }

    const suggestionId = suggestionHash({
      accountId: account.id,
      proposedKey: proposed.key,
      proposedName: proposed.name,
      source: proposed.source,
      evidence: evidence.map(item => `${item.type}:${item.summary}`),
    })
    const effectiveAssigned = Boolean(effective && effective.source !== 'default')
    let decision = decisionByKey.get(`${account.id}:${suggestionId}`) ?? null
    const latestDecision = latestDecisionByAccount.get(account.id) ?? null
    if (!decision && effectiveAssigned && latestDecision &&
      (latestDecision.decision === 'APPROVED' || latestDecision.decision === 'CORRECTED') &&
      ((latestDecision.targetBrandId && latestDecision.targetBrandId === account.brandId) ||
        (latestDecision.targetBrandKey && latestDecision.targetBrandKey === effective?.key))) {
      decision = latestDecision
    }
    let reviewStatus: BrandSuggestion['reviewStatus'] = 'pending'
    if (decision) {
      reviewStatus = decision.decision === 'APPROVED' ? 'approved' : decision.decision === 'CORRECTED' ? 'corrected' : 'rejected'
    } else if (effectiveAssigned) {
      reviewStatus = 'already_assigned'
    }
    suggestions.push({
      id: suggestionId,
      accountId: account.id,
      accountIdentity: {
        name: account.name,
        platform: String(account.platform),
        accountType: String(account.accountType),
        handle: account.handle,
        externalId: account.externalId,
        inventoryId: inventory?.id ?? null,
        effectiveBrandId: effective?.id ?? null,
        effectiveBrandKey: effective?.key ?? null,
        effectiveBrandName: effective?.name ?? null,
        effectiveBrandSource: effective?.source ?? null,
        assignmentLocked,
        openclawBrandKeys: openclawKeys,
      },
      proposedBrand: proposed,
      evidence,
      linkedDomains,
      confidence,
      confidenceScore,
      conflicts,
      requiresOwnerConfirmation: true,
      canApproveDirectly,
      reviewStatus,
      reviewDecision: decision ? {
        decision: decision.decision,
        targetBrandId: decision.targetBrandId,
        targetBrandKey: decision.targetBrandKey,
        targetBrandName: decision.targetBrandName,
        reviewedAt: decision.reviewedAt.toISOString(),
      } : null,
    })
  }

  const pending = suggestions.filter(item => item.reviewStatus === 'pending')
  const candidateMap = new Map<string, BrandSuggestionsResponse['summary']['candidateBrands'][number]>()
  for (const suggestion of suggestions) {
    if (suggestion.reviewStatus !== 'pending' && suggestion.reviewStatus !== 'approved' && suggestion.reviewStatus !== 'corrected') continue
    if (!suggestion.proposedBrand.key && !suggestion.proposedBrand.name) continue
    const mapKey = `${suggestion.proposedBrand.source}:${suggestion.proposedBrand.key ?? suggestion.proposedBrand.name}`
    if (!candidateMap.has(mapKey)) {
      candidateMap.set(mapKey, {
        key: suggestion.proposedBrand.key,
        name: suggestion.proposedBrand.name ?? suggestion.proposedBrand.key ?? 'Unresolved',
        source: suggestion.proposedBrand.source,
        candidateNew: suggestion.proposedBrand.candidateNew,
        accountIds: [],
        highConfidenceAccounts: 0,
        evidenceSummary: suggestion.evidence[0]?.summary ?? '',
      })
    }
    const entry = candidateMap.get(mapKey)!
    entry.accountIds.push(suggestion.accountId)
    if (suggestion.confidence === 'high') entry.highConfidenceAccounts++
  }
  const fixture = process.env.ANALYTICS_FIXTURE_MODE === 'true' ||
    accountRows.some(account => isSpeculativeFixture(account.name)) ||
    brandRows.some(brand => brand.key.startsWith('fixture'))
  return {
    generatedAt: new Date().toISOString(),
    dataOrigin: fixture ? 'fixture' : 'production',
    suggestions,
    summary: {
      totalAccounts: suggestions.length,
      unclassified: suggestions.filter(item => item.accountIdentity.effectiveBrandSource === 'default' || !item.accountIdentity.effectiveBrandSource).length,
      mappedByOpenClaw: suggestions.filter(item => item.accountIdentity.effectiveBrandSource === 'openclaw').length,
      explicitlyMapped: suggestions.filter(item => item.accountIdentity.effectiveBrandSource === 'explicit').length,
      pendingReview: pending.length,
      pendingHighConfidence: pending.filter(item => item.confidence === 'high').length,
      pendingMediumConfidence: pending.filter(item => item.confidence === 'medium').length,
      pendingLowConfidence: pending.filter(item => item.confidence === 'low').length,
      pendingUnresolved: pending.filter(item => item.confidence === 'none').length,
      approved: suggestions.filter(item => item.reviewStatus === 'approved').length,
      corrected: suggestions.filter(item => item.reviewStatus === 'corrected').length,
      rejected: suggestions.filter(item => item.reviewStatus === 'rejected').length,
      conflicts: suggestions.filter(item => item.conflicts.length > 0).length,
      candidateBrands: [...candidateMap.values()].sort((a, b) => b.accountIds.length - a.accountIds.length || a.name.localeCompare(b.name)),
    },
    notes: [
      'Suggestions are evidence-based proposals only and are never auto-assigned. Account names/handles alone are not used as a basis for assignment.',
      'OpenClaw allowlist mappings are authoritative locks. Internal publish ledger brand keys and owner-configured website domains are strong evidence; linked domains require owner confirmation.',
      'Approving or correcting a suggestion creates/reuses a persisted Brand row when needed and updates analytics grouping only; publishing destinations, credentials and OpenClaw authorization config are unchanged.',
      'Brand assignment updates historical dashboard/content/traffic aggregation dynamically and invalidates cached analytics for the owner.',
    ],
  }
}

export interface BrandSuggestionReviewDecision {
  accountId: string
  suggestionId?: string
  action: 'approve' | 'correct' | 'reject'
  brandId?: string | null
  brandKey?: string | null
  newBrandName?: string | null
  newBrandKey?: string | null
  objectiveLabel?: string | null
}

export interface BrandSuggestionReviewResult {
  processed: number
  approved: number
  corrected: number
  rejected: number
  assignedAccounts: number
  createdBrands: Array<{ id: string; key: string; name: string }>
  decisions: Array<{
    accountId: string
    suggestionId: string
    action: string
    targetBrandId: string | null
    targetBrandKey: string | null
    targetBrandName: string | null
  }>
  skipped: Array<{ accountId: string; code: string; reason: string }>
  cacheInvalidated: boolean
}

function normalizeDecisionInput(raw: unknown): BrandSuggestionReviewDecision[] {
  if (!Array.isArray(raw)) throw new BrandSuggestionError('decisions must be an array.', 'invalid_decisions', 400)
  if (raw.length === 0) throw new BrandSuggestionError('At least one decision is required.', 'no_decisions', 400)
  if (raw.length > 200) throw new BrandSuggestionError('At most 200 decisions can be processed at once.', 'too_many_decisions', 400)
  const out: BrandSuggestionReviewDecision[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new BrandSuggestionError('Each decision must be an object.', 'invalid_decisions', 400)
    }
    const record = item as Record<string, unknown>
    const accountId = typeof record.accountId === 'string' ? record.accountId.trim() : ''
    const action = record.action
    if (!accountId || (action !== 'approve' && action !== 'correct' && action !== 'reject')) {
      throw new BrandSuggestionError('Each decision requires accountId and action approve|correct|reject.', 'invalid_decisions', 400)
    }
    out.push({
      accountId,
      suggestionId: typeof record.suggestionId === 'string' ? record.suggestionId.trim() : undefined,
      action,
      brandId: typeof record.brandId === 'string' ? record.brandId.trim() : null,
      brandKey: typeof record.brandKey === 'string' ? record.brandKey.trim().toLowerCase() : null,
      newBrandName: typeof record.newBrandName === 'string' ? record.newBrandName.trim() : null,
      newBrandKey: typeof record.newBrandKey === 'string' ? record.newBrandKey.trim().toLowerCase() : null,
      objectiveLabel: typeof record.objectiveLabel === 'string' ? record.objectiveLabel.trim() : null,
    })
  }
  const seen = new Set<string>()
  for (const decision of out) {
    if (seen.has(decision.accountId)) {
      throw new BrandSuggestionError('Each account may appear at most once per review request.', 'duplicate_account_decision', 400)
    }
    seen.add(decision.accountId)
  }
  return out
}

export async function reviewBrandSuggestionsForOwner(input: {
  owner: { id: string; email?: string | null }
  decisions: unknown
  env?: Env
}): Promise<BrandSuggestionReviewResult> {
  const env = input.env ?? process.env
  const decisions = normalizeDecisionInput(input.decisions)
  const internalBrands = parseInternalBrands(env)
  const built = await buildBrandSuggestionsForOwner(input.owner, env)
  const byAccount = new Map(built.suggestions.map(item => [item.accountId, item]))
  const [brandRows, decisionsExisting] = await Promise.all([
    prisma.brand.findMany({ where: { ownerId: input.owner.id }, select: { id: true, key: true, name: true } }),
    prisma.brandSuggestionDecision.findMany({ where: { ownerId: input.owner.id } }),
  ])
  const brandByKey = new Map(brandRows.map(brand => [brand.key, brand]))
  const brandById = new Map(brandRows.map(brand => [brand.id, brand]))
  const effectiveGroups = await loadBrandGroupsForOwner(input.owner, env)
  const createdBrands: Array<{ id: string; key: string; name: string }> = []
  const result: BrandSuggestionReviewResult = {
    processed: 0, approved: 0, corrected: 0, rejected: 0, assignedAccounts: 0,
    createdBrands, decisions: [], skipped: [], cacheInvalidated: false,
  }
  const assignmentGroups = new Map<string, { brand: { id: string; key: string; name: string }; items: Array<{ decision: BrandSuggestionReviewDecision; suggestion: BrandSuggestion }> }>()
  const decisionRows: Array<{
    decision: BrandSuggestionReviewDecision
    suggestion: BrandSuggestion
    outcome: 'APPROVED' | 'CORRECTED' | 'REJECTED'
    target: { id: string; key: string; name: string } | null
  }> = []

  const ensurePersistedBrandForTarget = async (target: {
    brandId?: string | null
    brandKey?: string | null
    newBrandName?: string | null
    newBrandKey?: string | null
    candidateKey?: string | null
    candidateName?: string | null
    source?: string
  }): Promise<{ id: string; key: string; name: string } | null> => {
    const requestedId = target.brandId?.trim() || null
    const requestedKey = (target.newBrandKey || target.brandKey || target.candidateKey || '').trim().toLowerCase() || null
    const requestedName = (target.newBrandName || target.candidateName || '').trim() || null
    if (requestedId) {
      if (requestedId.startsWith('default:')) {
        throw new BrandSuggestionError('Unclassified is not a business brand.', 'invalid_target_brand', 400)
      }
      const persisted = brandById.get(requestedId)
      if (persisted) return persisted
      const effective = effectiveGroups.brands.find(group => group.id === requestedId || group.key === requestedId)
      if (effective) {
        if (effective.source === 'default' || effective.key === 'default') {
          throw new BrandSuggestionError('Unclassified is not a business brand.', 'invalid_target_brand', 400)
        }
        const existingByKey = brandByKey.get(effective.key)
        if (existingByKey) return existingByKey
        const created = await createBrandForOwner({
          ownerId: input.owner.id,
          ownerEmail: input.owner.email,
          name: effective.name,
          key: effective.key,
          internalBrands,
        })
        const targetBrand = { id: created.id, key: created.key, name: created.name }
        brandByKey.set(targetBrand.key, targetBrand)
        brandById.set(targetBrand.id, targetBrand)
        createdBrands.push(targetBrand)
        return targetBrand
      }
      return null
    }
    if (!requestedKey && !requestedName) return null
    if (requestedKey) {
      if (!BRAND_KEY_PATTERN.test(requestedKey)) {
        throw new BrandSuggestionError('Brand key must be 1–64 lowercase letters, numbers, hyphens or underscores.', 'invalid_brand_key', 400)
      }
      const existing = brandByKey.get(requestedKey)
      if (existing) return existing
      const otherOwnerReserved = Object.entries(internalBrands).some(([key, cfg]) =>
        key === requestedKey && (cfg.ownerEmail ?? '').trim().toLowerCase() !== (input.owner.email ?? '').trim().toLowerCase(),
      )
      if (otherOwnerReserved) {
        throw new BrandSuggestionError(`Brand key "${requestedKey}" is reserved by another owner.`, 'brand_key_reserved', 409)
      }
    }
    const created = await createBrandForOwner({
      ownerId: input.owner.id,
      ownerEmail: input.owner.email,
      name: requestedName || requestedKey || 'Brand',
      key: requestedKey ?? undefined,
      internalBrands,
    })
    const targetBrand = { id: created.id, key: created.key, name: created.name }
    brandByKey.set(targetBrand.key, targetBrand)
    brandById.set(targetBrand.id, targetBrand)
    createdBrands.push(targetBrand)
    return targetBrand
  }

  for (const decision of decisions) {
    result.processed++
    const suggestion = byAccount.get(decision.accountId)
    if (!suggestion) {
      result.skipped.push({ accountId: decision.accountId, code: 'account_not_found', reason: 'Account not found for this owner.' })
      continue
    }
    if (decision.suggestionId && decision.suggestionId !== suggestion.id) {
      result.skipped.push({ accountId: decision.accountId, code: 'stale_suggestion', reason: 'Suggestion evidence changed; reload suggestions before reviewing.' })
      continue
    }
    if (decision.action === 'reject') {
      if (suggestion.accountIdentity.assignmentLocked || suggestion.accountIdentity.effectiveBrandSource !== 'default') {
        result.skipped.push({
          accountId: decision.accountId,
          code: 'already_mapped',
          reason: 'Account is already mapped by an authoritative explicit/OpenClaw mapping; rejection cannot unassign it.',
        })
        continue
      }
      decisionRows.push({ decision, suggestion, outcome: 'REJECTED', target: null })
      continue
    }
    try {
      let target: { id: string; key: string; name: string } | null = null
      if (decision.action === 'approve') {
        if (!suggestion.proposedBrand.key && !suggestion.proposedBrand.existingBrandId) {
          result.skipped.push({
            accountId: decision.accountId,
            code: 'no_proposed_brand',
            reason: 'No brand evidence was suggested for this account; use Correct to choose a verified brand explicitly.',
          })
          continue
        }
        target = await ensurePersistedBrandForTarget({
          brandId: suggestion.proposedBrand.existingBrandId,
          brandKey: suggestion.proposedBrand.key,
          candidateKey: suggestion.proposedBrand.candidateNew ? suggestion.proposedBrand.key : null,
          candidateName: suggestion.proposedBrand.candidateNew ? suggestion.proposedBrand.name : null,
          source: suggestion.proposedBrand.source,
        })
        if (!target) {
          result.skipped.push({ accountId: decision.accountId, code: 'target_brand_not_found', reason: 'Proposed brand could not be resolved.' })
          continue
        }
        decisionRows.push({ decision, suggestion, outcome: 'APPROVED', target })
      } else {
        const targetSpecified = Boolean(decision.brandId || decision.brandKey || decision.newBrandName || decision.newBrandKey)
        if (!targetSpecified) {
          result.skipped.push({ accountId: decision.accountId, code: 'missing_correction_target', reason: 'Correct requires brandId/brandKey or newBrandName/newBrandKey.' })
          continue
        }
        target = await ensurePersistedBrandForTarget({
          brandId: decision.brandId,
          brandKey: decision.brandKey,
          newBrandName: decision.newBrandName,
          newBrandKey: decision.newBrandKey,
        })
        if (!target) {
          result.skipped.push({ accountId: decision.accountId, code: 'target_brand_not_found', reason: 'Selected correction brand was not found for this owner.' })
          continue
        }
        decisionRows.push({ decision, suggestion, outcome: 'CORRECTED', target })
      }
      if (target) {
        const groupKey = target.id
        if (!assignmentGroups.has(groupKey)) assignmentGroups.set(groupKey, { brand: target, items: [] })
        assignmentGroups.get(groupKey)!.items.push({ decision, suggestion })
      }
    } catch (error) {
      if (error instanceof BrandManagementError || error instanceof BrandSuggestionError) {
        result.skipped.push({ accountId: decision.accountId, code: error.code, reason: error.message })
      } else {
        result.skipped.push({ accountId: decision.accountId, code: 'review_failed', reason: 'Could not process this suggestion decision.' })
      }
    }
  }

  const successfulAccountIds = new Set<string>()
  for (const group of assignmentGroups.values()) {
    try {
      const firstSuggestion = group.items[0]?.suggestion
      const evidenceSummary = (firstSuggestion?.evidence ?? [])
        .slice(0, 2)
        .map(item => `${item.type}: ${item.summary}`)
        .join('; ')
      const verificationEvidence = `Owner-reviewed brand suggestion (${group.items.length} account${group.items.length === 1 ? '' : 's'}). Evidence: ${evidenceSummary || 'owner-confirmed suggestion evidence'}`.slice(0, 500)
      const assignment: BulkAssignResult = await assignAccountsBrandForOwner({
        ownerId: input.owner.id,
        ownerEmail: input.owner.email,
        accountIds: group.items.map(item => item.decision.accountId),
        brandId: group.brand.id,
        internalBrands,
        identityVerified: true,
        verificationEvidence,
        assignmentSource: 'brand_suggestion_review',
      })
      for (const updated of assignment.updatedAccounts) {
        successfulAccountIds.add(updated.accountId)
        result.assignedAccounts++
      }
      for (const skipped of assignment.skipped) {
        result.skipped.push({ accountId: skipped.id, code: skipped.code, reason: skipped.reason })
      }
      result.cacheInvalidated = true
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Assignment failed.'
      for (const item of group.items) {
        result.skipped.push({ accountId: item.decision.accountId, code: 'assignment_failed', reason })
      }
    }
  }

  // Persist decisions for successful assignments and rejections.
  for (const row of decisionRows) {
    if (row.outcome !== 'REJECTED' && !successfulAccountIds.has(row.decision.accountId)) continue
    if (row.outcome === 'REJECTED') result.rejected++
    else if (row.outcome === 'APPROVED') result.approved++
    else result.corrected++
    const target = row.target
    await prisma.brandSuggestionDecision.upsert({
      where: {
        ownerId_accountId_suggestionId: {
          ownerId: input.owner.id,
          accountId: row.decision.accountId,
          suggestionId: row.suggestion.id,
        },
      },
      create: {
        ownerId: input.owner.id,
        accountId: row.decision.accountId,
        suggestionId: row.suggestion.id,
        proposedBrandKey: row.suggestion.proposedBrand.key,
        proposedBrandName: row.suggestion.proposedBrand.name,
        decision: row.outcome,
        targetBrandId: target?.id ?? null,
        targetBrandKey: target?.key ?? null,
        targetBrandName: target?.name ?? null,
      },
      update: {
        decision: row.outcome,
        targetBrandId: target?.id ?? null,
        targetBrandKey: target?.key ?? null,
        targetBrandName: target?.name ?? null,
        reviewedAt: new Date(),
      },
    })
    result.decisions.push({
      accountId: row.decision.accountId,
      suggestionId: row.suggestion.id,
      action: row.outcome,
      targetBrandId: target?.id ?? null,
      targetBrandKey: target?.key ?? null,
      targetBrandName: target?.name ?? null,
    })
  }
  if (result.assignedAccounts > 0) result.cacheInvalidated = true
  void decisionsExisting
  return result
}
