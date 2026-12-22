import { prisma } from '../prisma'

export type BrandSource = 'explicit' | 'openclaw' | 'default'

export interface BrandGroup {
  id: string
  key: string
  name: string
  source: BrandSource
  ownerId: string
  accountIds: string[]
}

export interface BrandAccountRow {
  id: string
  userId: string
  platform: string
  accountType: string
  name: string
  handle?: string | null
  externalId?: string
  brandId?: string | null
}

export interface BrandRow {
  id: string
  key: string
  name: string
  ownerId: string
  isActive: boolean
}

interface InternalBrandAccountConfig {
  postifyAccountId?: string
  providerAccountId?: string
}

interface InternalBrandConfig {
  ownerEmail?: string
  accounts?: InternalBrandAccountConfig[]
}

const BRAND_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function parseInternalBrands(env: Record<string, string | undefined> = process.env): Record<string, InternalBrandConfig> {
  const raw = env.POSTIFY_INTERNAL_BRANDS?.trim()
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, InternalBrandConfig> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!BRAND_KEY.test(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const cfg = value as Record<string, unknown>
      const accounts = Array.isArray(cfg.accounts)
        ? cfg.accounts
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
            .map(item => ({
              ...(typeof item.postifyAccountId === 'string' ? { postifyAccountId: item.postifyAccountId } : {}),
              ...(typeof item.providerAccountId === 'string' ? { providerAccountId: item.providerAccountId } : {}),
            }))
        : []
      out[key] = {
        ...(typeof cfg.ownerEmail === 'string' ? { ownerEmail: cfg.ownerEmail } : {}),
        accounts,
      }
    }
    return out
  } catch {
    return {}
  }
}

/**
 * Resolves effective brands for one owner from:
 * 1. persisted Brand rows + explicit SocialAccount.brandId
 * 2. existing OpenClaw POSTIFY_INTERNAL_BRANDS allowlist for the owner email
 * 3. a virtual per-owner default brand for unassigned accounts
 *
 * No database writes are performed; 50–200 brands fit comfortably in memory for
 * one owner and avoid mutating accounts during a read request.
 */
export function resolveBrandGroups(input: {
  ownerId: string
  ownerEmail?: string | null
  brands: BrandRow[]
  accounts: BrandAccountRow[]
  internalBrands?: Record<string, InternalBrandConfig>
}): BrandGroup[] {
  const { ownerId, ownerEmail, brands, accounts, internalBrands = {} } = input
  const groups: BrandGroup[] = []
  const byId = new Map<string, BrandGroup>()
  const claimed = new Set<string>()

  for (const brand of brands) {
    if (brand.ownerId !== ownerId || !brand.isActive) continue
    const group: BrandGroup = {
      id: brand.id,
      key: brand.key,
      name: brand.name,
      source: 'explicit',
      ownerId,
      accountIds: [],
    }
    groups.push(group)
    byId.set(brand.id, group)
  }

  for (const account of accounts) {
    if (account.userId !== ownerId) continue
    if (account.brandId && byId.has(account.brandId)) {
      byId.get(account.brandId)!.accountIds.push(account.id)
      claimed.add(account.id)
    }
  }

  const normalizedEmail = (ownerEmail ?? '').trim().toLowerCase()
  const openclawKeys = Object.keys(internalBrands).sort()
  for (const key of openclawKeys) {
    const cfg = internalBrands[key]
    if (!normalizedEmail || (cfg.ownerEmail ?? '').trim().toLowerCase() !== normalizedEmail) continue
    let group = groups.find(item => item.key === key && item.source !== 'default')
    if (!group) {
      group = {
        id: `openclaw:${key}`,
        key,
        name: key,
        source: 'openclaw',
        ownerId,
        accountIds: [],
      }
      groups.push(group)
    }
    const configured = cfg.accounts ?? []
    const postifyIds = new Set(configured.map(item => item.postifyAccountId).filter((id): id is string => Boolean(id)))
    const providerIds = new Set(configured.map(item => item.providerAccountId).filter((id): id is string => Boolean(id)))
    for (const account of accounts) {
      if (account.userId !== ownerId || claimed.has(account.id)) continue
      if (postifyIds.has(account.id) || (account.externalId && providerIds.has(account.externalId))) {
        group.accountIds.push(account.id)
        claimed.add(account.id)
      }
    }
  }

  const unassigned = accounts.filter(account => account.userId === ownerId && !claimed.has(account.id))
  if (unassigned.length > 0) {
    groups.push({
      id: `default:${ownerId}`,
      key: 'default',
      name: 'Default brand',
      source: 'default',
      ownerId,
      accountIds: unassigned.map(account => account.id),
    })
  }

  return groups
}

export async function loadBrandGroupsForOwner(owner: {
  id: string
  email?: string | null
}, env: Record<string, string | undefined> = process.env): Promise<{
  brands: BrandGroup[]
  accounts: BrandAccountRow[]
}> {
  const [brands, accounts] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true,
        userId: true,
        platform: true,
        accountType: true,
        name: true,
        handle: true,
        externalId: true,
        brandId: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
  ])
  const internalBrands = parseInternalBrands(env) as Record<string, InternalBrandConfig>
  return {
    accounts,
    brands: resolveBrandGroups({
      ownerId: owner.id,
      ownerEmail: owner.email,
      brands,
      accounts,
      internalBrands,
    }),
  }
}

export function brandIdForAccount(groups: BrandGroup[], accountId: string): string | null {
  return groups.find(group => group.accountIds.includes(accountId))?.id ?? null
}
