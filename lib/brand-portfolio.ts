import { prisma } from './prisma'
import {
  openClawKeysForAccount,
  parseInternalBrands,
  resolveBrandGroups,
  type BrandAccountRow,
  type BrandRow,
} from './analytics/brands'

export type BrandAccountStatus = 'operational' | 'awaiting_live' | 'connected' | 'expired'

export interface OwnerLike {
  id: string
  email?: string | null
}

export interface BrandPortfolioBrand {
  id: string
  key: string
  name: string
  ownerId: string
  isActive: boolean
  isArchived: boolean
  archivedAt: string | null
  isFavorite: boolean
  sortOrder: number
  logoUrl: string | null
  website: string | null
  blogSource: string | null
  primaryColor: string
  brandVoice: string | null
  defaultHashtags: string[]
  openclawBrand: boolean
  persisted: boolean
  source: 'explicit' | 'openclaw' | 'default'
  accountCount: number
  connectedAccounts: number
  operationalDestinations: number
  awaitingLiveAcceptance: number
  attentionCount: number
  platforms: string[]
  pendingPublications: number
  healthLabel: string
  healthTone: 'good' | 'warn' | 'bad' | 'muted'
}

export interface BrandPortfolioAccount {
  id: string
  userId: string
  platform: string
  accountType: string
  name: string
  handle: string | null
  externalId: string
  avatarUrl: string | null
  scopes: string[]
  isActive: boolean
  tokenExpiry: string | null
  isExpired: boolean
  status: BrandAccountStatus
  operational: boolean
  successfulPublications: number
  lastPublishedAt: string | null
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  brandSource: 'explicit' | 'openclaw' | 'default' | null
  effectiveBrandId: string | null
  openclawBrandKeys: string[]
  assignmentLocked: boolean
}

export interface BrandInventoryCandidate {
  id: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  platform: string
  accountType: string
  displayName: string
  handle: string | null
  profileUrl: string | null
  providerAccountId: string | null
  notes: string | null
  connectionStatus: string
  blockerMessage: string | null
  isArchived: boolean
}

export interface BrandPortfolio {
  brands: BrandPortfolioBrand[]
  accounts: BrandPortfolioAccount[]
  candidates: BrandInventoryCandidate[]
  unassignedCount: number
  openclawBrandKeys: string[]
  summary: {
    activeBrands: number
    totalBrands: number
    archivedBrands: number
    connectedAccounts: number
    operationalDestinations: number
    awaitingLiveAcceptance: number
    pendingPublications: number
    platformsConnected: number
    unassignedAccounts: number
  }
}

const REFRESHABLE_PLATFORMS = ['TWITTER', 'BLUESKY', 'PINTEREST']

export function isAccountExpired(account: {
  isActive: boolean
  tokenExpiry: Date | null
  refreshToken?: string | null
  platform: string
}, now = new Date()): boolean {
  if (!account.isActive) return true
  if (!account.tokenExpiry || account.tokenExpiry >= now) return false
  return !(account.refreshToken && REFRESHABLE_PLATFORMS.includes(account.platform))
}

function internalBrandKeysForOwner(ownerEmail: string | null | undefined, internalBrands: ReturnType<typeof parseInternalBrands>): string[] {
  const email = (ownerEmail ?? '').trim().toLowerCase()
  if (!email) return []
  return Object.keys(internalBrands)
    .filter(key => (internalBrands[key].ownerEmail ?? '').trim().toLowerCase() === email)
    .sort()
}

/**
 * Loads the full owner-scoped brand portfolio using existing Brand /
 * SocialAccount / AccountInventory records plus the authoritative OpenClaw
 * allowlist. This is a read-only projection; it never assigns accounts.
 */
export async function loadBrandPortfolio(owner: OwnerLike): Promise<BrandPortfolio> {
  const [brandRows, accountRows, inventoryRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: {
        id: true, key: true, name: true, ownerId: true, isActive: true,
        logoUrl: true, website: true, blogSource: true, primaryColor: true,
        brandVoice: true, defaultHashtags: true, isFavorite: true, sortOrder: true,
        isArchived: true, archivedAt: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, avatarUrl: true, scopes: true, isActive: true, tokenExpiry: true,
        refreshToken: true, brandId: true, createdAt: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
    prisma.accountInventory.findMany({
      where: { ownerId: owner.id, isArchived: false },
      select: {
        id: true, brandId: true, platform: true, accountType: true, displayName: true,
        handle: true, profileUrl: true, providerAccountId: true, postifyAccountId: true,
        notes: true, connectionStatus: true, blockerMessage: true, isArchived: true,
      },
      orderBy: [{ platform: 'asc' }, { displayName: 'asc' }],
    }),
  ])

  const internalBrands = parseInternalBrands()
  const ownerOpenclawKeys = internalBrandKeysForOwner(owner.email, internalBrands)
  const openclawKeySet = new Set(ownerOpenclawKeys)

  const brandRowsForGroups: BrandRow[] = brandRows.map(brand => ({
    id: brand.id, key: brand.key, name: brand.name, ownerId: brand.ownerId, isActive: brand.isActive,
  }))
  const accountRowsForGroups: BrandAccountRow[] = accountRows.map(account => ({
    id: account.id, userId: account.userId, platform: account.platform, accountType: account.accountType,
    externalId: account.externalId, name: account.name, handle: account.handle, brandId: account.brandId,
  }))
  const groups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRowsForGroups,
    accounts: accountRowsForGroups,
    internalBrands,
  })

  const [publishedCounts, pendingPosts] = await Promise.all([
    prisma.postTarget.groupBy({
      by: ['socialAccountId'],
      where: { status: 'SUCCESS', socialAccount: { userId: owner.id } },
      _count: { _all: true },
      _max: { publishedAt: true },
    }).catch(() => [] as Array<{ socialAccountId: string; _count: { _all: number }; _max: { publishedAt: Date | null } }>),
    prisma.post.findMany({
      where: { userId: owner.id, status: { in: ['DRAFT', 'SCHEDULED', 'PUBLISHING'] as never[] } },
      select: { id: true, targets: { select: { socialAccountId: true } } },
    }).catch(() => [] as Array<{ id: string; targets: Array<{ socialAccountId: string }> }>),
  ])
  const successByAccount = new Map<string, { count: number; lastPublishedAt: Date | null }>()
  for (const row of publishedCounts) {
    successByAccount.set(row.socialAccountId, {
      count: row._count._all,
      lastPublishedAt: row._max?.publishedAt ?? null,
    })
  }

  const groupByAccount = new Map<string, typeof groups[number]>()
  for (const group of groups) for (const accountId of group.accountIds) groupByAccount.set(accountId, group)
  const persistedByKey = new Map(brandRows.map(brand => [brand.key, brand]))
  const brandIdToKey = new Map(brandRows.map(brand => [brand.id, brand.key]))
  const brandNameByKey = new Map<string, string>()
  for (const group of groups) brandNameByKey.set(group.key, persistedByKey.get(group.key)?.name ?? group.name)

  const accountStatuses = new Map<string, BrandAccountStatus>()
  for (const account of accountRows) {
    const group = groupByAccount.get(account.id)
    const expired = isAccountExpired(account)
    const success = successByAccount.get(account.id)?.count ?? 0
    let status: BrandAccountStatus
    if (expired) status = 'expired'
    else if (group && group.source !== 'default') status = success > 0 ? 'operational' : 'awaiting_live'
    else status = 'connected'
    accountStatuses.set(account.id, status)
  }

  // Pending publication counts per brand (a post touching a brand counts for that brand).
  const pendingByBrandKey = new Map<string, number>()
  for (const post of pendingPosts) {
    const keys = new Set<string>()
    for (const target of post.targets) {
      const group = groupByAccount.get(target.socialAccountId)
      if (group && group.source !== 'default') keys.add(group.key)
    }
    for (const key of keys) pendingByBrandKey.set(key, (pendingByBrandKey.get(key) ?? 0) + 1)
  }

  const accountByBrandGroup = new Map<string, BrandPortfolioAccount[]>()
  const portfolioAccounts: BrandPortfolioAccount[] = accountRows.map(account => {
    const group = groupByAccount.get(account.id) ?? null
    const persisted = group ? persistedByKey.get(group.key) : null
    const success = successByAccount.get(account.id)
    const status = accountStatuses.get(account.id) ?? 'connected'
    const openclawKeys = openClawKeysForAccount(owner.email, account, internalBrands)
    const dto: BrandPortfolioAccount = {
      id: account.id,
      userId: account.userId,
      platform: account.platform,
      accountType: account.accountType,
      name: account.name,
      handle: account.handle,
      externalId: account.externalId,
      avatarUrl: account.avatarUrl,
      scopes: account.scopes ?? [],
      isActive: account.isActive,
      tokenExpiry: account.tokenExpiry ? account.tokenExpiry.toISOString() : null,
      isExpired: status === 'expired',
      status,
      operational: status === 'operational',
      successfulPublications: success?.count ?? 0,
      lastPublishedAt: success?.lastPublishedAt ? success.lastPublishedAt.toISOString() : null,
      brandId: account.brandId,
      brandKey: group && group.source !== 'default' ? group.key : null,
      brandName: group && group.source !== 'default' ? brandNameByKey.get(group.key) ?? group.name : null,
      brandSource: group ? group.source : null,
      effectiveBrandId: group ? (persisted?.id ?? group.id) : null,
      openclawBrandKeys: openclawKeys,
      assignmentLocked: openclawKeys.length > 0,
    }
    if (group) {
      const list = accountByBrandGroup.get(group.id) ?? []
      list.push(dto)
      accountByBrandGroup.set(group.id, list)
    }
    return dto
  })

  // Onboarding/blocker inventory candidates (unlinked inventory records only).
  const inventoryByBrandKey = new Map<string, BrandInventoryCandidate[]>()
  const candidates: BrandInventoryCandidate[] = []
  for (const row of inventoryRows) {
    if (row.postifyAccountId) continue
    const brandKey = row.brandId ? brandIdToKey.get(row.brandId) ?? null : null
    const candidate: BrandInventoryCandidate = {
      id: row.id,
      brandId: row.brandId,
      brandKey,
      brandName: brandKey ? brandNameByKey.get(brandKey) ?? null : null,
      platform: row.platform,
      accountType: row.accountType,
      displayName: row.displayName,
      handle: row.handle,
      profileUrl: row.profileUrl,
      providerAccountId: row.providerAccountId,
      notes: row.notes,
      connectionStatus: row.connectionStatus ?? 'connect_available',
      blockerMessage: row.blockerMessage,
      isArchived: row.isArchived,
    }
    candidates.push(candidate)
    if (brandKey) {
      const list = inventoryByBrandKey.get(brandKey) ?? []
      list.push(candidate)
      inventoryByBrandKey.set(brandKey, list)
    }
  }

  const brands: BrandPortfolioBrand[] = []
  for (const group of groups) {
    if (group.source === 'default') continue
    const persisted = persistedByKey.get(group.key) ?? null
    const groupId = persisted?.id ?? group.id
    const groupAccounts = accountByBrandGroup.get(group.id) ?? accountByBrandGroup.get(groupId) ?? []
    const brandCandidates = inventoryByBrandKey.get(group.key) ?? []
    const connected = groupAccounts.filter(account => account.isActive).length
    const operational = groupAccounts.filter(account => account.status === 'operational').length
    const awaiting = groupAccounts.filter(account => account.status === 'awaiting_live').length
    const expiredAccounts = groupAccounts.filter(account => account.status === 'expired').length
    const attentionCandidates = brandCandidates.filter(candidate =>
      ['externally_blocked', 'setup_required', 'owner_action'].includes(candidate.connectionStatus),
    ).length
    const attention = expiredAccounts + attentionCandidates
    const platforms = [...new Set(groupAccounts.filter(account => account.isActive).map(account => account.platform))]
    const isArchived = persisted?.isArchived ?? false
    let healthLabel: string
    let healthTone: BrandPortfolioBrand['healthTone']
    if (isArchived) {
      healthLabel = 'Archived'; healthTone = 'muted'
    } else if (operational > 0 && attention === 0) {
      healthLabel = `Healthy · ${operational}/${connected} operational`; healthTone = 'good'
    } else if (attention > 0) {
      healthLabel = `Attention · ${attention} need${attention === 1 ? 's' : ''} attention`; healthTone = 'warn'
    } else if (awaiting > 0) {
      healthLabel = 'Awaiting live acceptance'; healthTone = 'warn'
    } else if (connected === 0) {
      healthLabel = 'No accounts connected'; healthTone = 'muted'
    } else {
      healthLabel = 'Connected'; healthTone = 'warn'
    }
    brands.push({
      id: groupId,
      key: group.key,
      name: persisted?.name ?? group.name,
      ownerId: owner.id,
      isActive: persisted?.isActive ?? true,
      isArchived,
      archivedAt: persisted?.archivedAt ? persisted.archivedAt.toISOString() : null,
      isFavorite: persisted?.isFavorite ?? false,
      sortOrder: persisted?.sortOrder ?? 0,
      logoUrl: persisted?.logoUrl ?? null,
      website: persisted?.website ?? null,
      blogSource: persisted?.blogSource ?? null,
      primaryColor: persisted?.primaryColor ?? '#7c6eff',
      brandVoice: persisted?.brandVoice ?? null,
      defaultHashtags: persisted?.defaultHashtags ?? [],
      openclawBrand: openclawKeySet.has(group.key),
      persisted: Boolean(persisted),
      source: group.source,
      accountCount: groupAccounts.length,
      connectedAccounts: connected,
      operationalDestinations: operational,
      awaitingLiveAcceptance: awaiting,
      attentionCount: attention,
      platforms,
      pendingPublications: pendingByBrandKey.get(group.key) ?? 0,
      healthLabel,
      healthTone,
    })
  }
  brands.sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
    return a.name.localeCompare(b.name)
  })

  const defaultGroup = groups.find(group => group.source === 'default')
  const unassignedCount = defaultGroup?.accountIds.length ?? 0
  const activeBrands = brands.filter(brand => !brand.isArchived)
  const summary = {
    activeBrands: activeBrands.length,
    totalBrands: brands.length,
    archivedBrands: brands.length - activeBrands.length,
    connectedAccounts: portfolioAccounts.length,
    operationalDestinations: portfolioAccounts.filter(account => account.status === 'operational').length,
    awaitingLiveAcceptance: portfolioAccounts.filter(account => account.status === 'awaiting_live').length,
    pendingPublications: pendingPosts.length,
    platformsConnected: new Set(portfolioAccounts.filter(account => account.isActive).map(account => account.platform)).size,
    unassignedAccounts: unassignedCount,
  }

  return {
    brands,
    accounts: portfolioAccounts,
    candidates,
    unassignedCount,
    openclawBrandKeys: ownerOpenclawKeys,
    summary,
  }
}


export type PostBrandScopeFailure = {
  ok: false
  status: number
  code: string
  error: string
  accountId?: string
}

export type PostBrandScopeResult =
  | { ok: true; brandKey: string | null; brand: BrandPortfolioBrand | null }
  | PostBrandScopeFailure

function crossBrandAccountFailure(account: BrandPortfolioAccount, brand: BrandPortfolioBrand): PostBrandScopeFailure {
  return {
    ok: false,
    status: 403,
    code: 'cross_brand_destination',
    error: `Destination “${account.name}” does not belong to brand “${brand.name}”. Select only destinations in the selected brand.`,
    accountId: account.id,
  }
}

/**
 * Pure brand-isolation policy for POST/PATCH /api/posts.
 *
 * Create:
 *  - A brand-mapped destination requires an explicit, existing, non-archived brand.
 *  - Every destination must resolve to that exact brand (All Brands cannot publish).
 *  - Unassigned legacy destinations may still be used without a brand.
 * Edit:
 *  - Existing targets and replacement targets must all resolve to one brand;
 *    a post can never be moved to another brand silently.
 *  - Legacy posts mixing brands/unassigned destinations cannot be edited.
 */
export function validatePostBrandScope(input: {
  portfolio: BrandPortfolio
  requestedBrand?: string | null
  targetAccountIds: string[]
  /** Present for edits: the post's current target account ids. */
  existingTargetAccountIds?: string[]
  /** Present for edits: the post's pinned brand key (null for legacy rows). */
  existingBrandKey?: string | null
}): PostBrandScopeResult {
  const byId = new Map(input.portfolio.accounts.map(account => [account.id, account]))
  const requested = (input.requestedBrand ?? '').trim()
  const missing = input.targetAccountIds.find(id => !byId.has(id))
  if (missing) {
    return { ok: false, status: 404, code: 'account_not_found', error: 'One or more destinations were not found.', accountId: missing }
  }
  const targetAccount = (id: string) => byId.get(id) as BrandPortfolioAccount

  let brand: BrandPortfolioBrand | null = null
  if (requested) {
    brand = input.portfolio.brands.find(item => item.id === requested || item.key === requested) ?? null
    if (!brand) {
      return { ok: false, status: 404, code: 'brand_not_found', error: 'Brand not found.' }
    }
    if (brand.isArchived) {
      return { ok: false, status: 409, code: 'brand_archived', error: 'This brand is archived. Reactivate it before publishing or editing.' }
    }
  }

  if (input.existingTargetAccountIds !== undefined) {
    const existing = input.existingTargetAccountIds
      .map(id => byId.get(id))
      .filter((account): account is BrandPortfolioAccount => Boolean(account))
    const existingKeys = new Set(existing.map(account => account.brandKey).filter((key): key is string => Boolean(key)))
    const existingUnassigned = existing.length !== input.existingTargetAccountIds.length || existing.some(account => !account.brandKey)

    // Posts created after POSTIFY-BRAND-UX-01 carry an immutable brandKey.
    // Zero-destination drafts therefore stay brand-scoped, and reassigning an
    // account cannot silently move the post into another brand workspace.
    if (input.existingBrandKey) {
      const pinnedKey = input.existingBrandKey
      if (brand && brand.key !== pinnedKey) {
        return {
          ok: false, status: 403, code: 'cross_brand_destination',
          error: 'This post belongs to another brand and cannot be moved silently.',
        }
      }
      const ownerBrand = brand ?? input.portfolio.brands.find(item => item.key === pinnedKey) ?? null
      if (ownerBrand?.isArchived) {
        return { ok: false, status: 409, code: 'brand_archived', error: 'This brand is archived. Reactivate it before publishing or editing.' }
      }
      if ([...existingKeys].some(key => key !== pinnedKey) || existingUnassigned) {
        return {
          ok: false, status: 409, code: 'multi_brand_post',
          error: 'This post carries destinations outside its brand workspace and cannot be edited. Create a new brand-scoped post instead.',
        }
      }
      const mismatch = input.targetAccountIds.map(targetAccount).find(account => account.brandKey !== pinnedKey)
      if (mismatch) {
        return ownerBrand
          ? crossBrandAccountFailure(mismatch, ownerBrand)
          : { ok: false, status: 403, code: 'cross_brand_destination', error: 'Destinations must belong to the same brand as the existing post.', accountId: mismatch.id }
      }
      return { ok: true, brandKey: pinnedKey, brand: ownerBrand }
    }
    if (existingKeys.size > 1 || (existingKeys.size === 1 && existingUnassigned)) {
      return {
        ok: false,
        status: 409,
        code: 'multi_brand_post',
        error: 'This post targets destinations from more than one brand and cannot be edited. Create a new brand-scoped post instead.',
      }
    }
    const existingKey = existingKeys.size === 1 ? [...existingKeys][0] : null
    if (existingKey) {
      if (brand && brand.key !== existingKey) {
        return {
          ok: false,
          status: 403,
          code: 'cross_brand_destination',
          error: 'This post belongs to another brand and cannot be moved silently.',
        }
      }
      const ownerBrand = brand ?? input.portfolio.brands.find(item => item.key === existingKey) ?? null
      if (ownerBrand?.isArchived) {
        return { ok: false, status: 409, code: 'brand_archived', error: 'This brand is archived. Reactivate it before publishing or editing.' }
      }
      const mismatch = input.targetAccountIds.map(targetAccount).find(account => account.brandKey !== existingKey)
      if (mismatch) {
        return ownerBrand
          ? crossBrandAccountFailure(mismatch, ownerBrand)
          : { ok: false, status: 403, code: 'cross_brand_destination', error: 'Destinations must belong to the same brand as the existing post.', accountId: mismatch.id }
      }
      return { ok: true, brandKey: existingKey, brand: ownerBrand }
    }
    // Existing post has only unassigned legacy destinations (or none yet).
    if (brand) {
      const mismatch = input.targetAccountIds.map(targetAccount).find(account => account.brandKey !== brand!.key)
      if (mismatch) return crossBrandAccountFailure(mismatch, brand)
      return { ok: true, brandKey: brand.key, brand }
    }
    const mapped = input.targetAccountIds.map(targetAccount).find(account => Boolean(account.brandKey))
    if (mapped) {
      return {
        ok: false,
        status: 403,
        code: 'cross_brand_destination',
        error: 'Unassigned posts cannot silently add brand-mapped destinations.',
        accountId: mapped.id,
      }
    }
    return { ok: true, brandKey: null, brand: null }
  }

  // Create
  if (brand) {
    const mismatch = input.targetAccountIds.map(targetAccount).find(account => account.brandKey !== brand!.key)
    if (mismatch) return crossBrandAccountFailure(mismatch, brand)
    return { ok: true, brandKey: brand.key, brand }
  }
  const mapped = input.targetAccountIds.map(targetAccount).find(account => Boolean(account.brandKey))
  if (mapped) {
    return {
      ok: false,
      status: 400,
      code: 'brand_required',
      error: 'Select a brand workspace before publishing or saving a draft for brand-mapped accounts.',
      accountId: mapped.id,
    }
  }
  return { ok: true, brandKey: null, brand: null }
}

/**
 * Resolves the effective account IDs for one brand key or explicit persisted
 * brand id for an owner. Returns null when the requested brand is unknown.
 */
export async function resolveBrandAccountScope(owner: OwnerLike, brandRef: string): Promise<{
  brandId: string
  brandKey: string
  brandName: string
  accountIds: string[]
  source: 'explicit' | 'openclaw'
} | null> {
  const ref = brandRef.trim()
  if (!ref) return null
  const [brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true, isArchived: true, sortOrder: true },
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, brandId: true,
      },
    }),
  ])
  const internalBrands = parseInternalBrands()
  const groups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRows.map(row => ({ id: row.id, key: row.key, name: row.name, ownerId: row.ownerId, isActive: row.isActive })),
    accounts: accountRows,
    internalBrands,
  })
  const persistedById = new Map(brandRows.map(row => [row.id, row]))
  const group = groups.find(item => {
    if (item.source === 'default') return false
    if (item.id === ref) return true
    if (persistedById.get(ref)?.key === item.key) return true
    return item.key === ref
  })
  if (!group) return null
  const persisted = brandRows.find(row => row.key === group.key) ?? persistedById.get(group.id) ?? null
  return {
    brandId: persisted?.id ?? group.id,
    brandKey: group.key,
    brandName: persisted?.name ?? group.name,
    accountIds: group.accountIds,
    source: group.source === 'openclaw' ? 'openclaw' : 'explicit',
  }
}

export async function resolveAllBrandAccountIds(ownerId: string): Promise<Set<string>> {
  const rows = await prisma.socialAccount.findMany({ where: { userId: ownerId }, select: { id: true } })
  return new Set(rows.map(row => row.id))
}

/**
 * Returns account ids that currently resolve to an archived Postify brand.
 * Used by the publisher guard so archiving a brand never disconnects accounts
 * or executes pending publications while the brand is archived.
 */
export async function archivedBrandAccountIds(owner: OwnerLike): Promise<Set<string>> {
  const [archivedBrands, brandRows, accountRows] = await Promise.all([
    prisma.brand.findMany({ where: { ownerId: owner.id, isArchived: true }, select: { id: true, key: true } }),
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, brandId: true,
      },
    }),
  ])
  const archivedIds = new Set(archivedBrands.map(brand => brand.id))
  const archivedKeys = new Set(archivedBrands.map(brand => brand.key))
  const result = new Set<string>()
  for (const account of accountRows) {
    if (account.brandId && archivedIds.has(account.brandId)) result.add(account.id)
  }
  if (archivedKeys.size > 0) {
    const groups = resolveBrandGroups({
      ownerId: owner.id,
      ownerEmail: owner.email,
      brands: brandRows,
      accounts: accountRows,
      internalBrands: parseInternalBrands(),
    })
    for (const group of groups) {
      if (archivedKeys.has(group.key)) for (const id of group.accountIds) result.add(id)
    }
  }
  return result
}
