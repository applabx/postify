import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { openClawKeysForAccount, parseInternalBrands } from './brands'

export const INVENTORY_PLATFORMS = [
  'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'TWITTER', 'THREADS', 'BLUESKY',
  'PINTEREST', 'TUMBLR', 'TELEGRAM', 'WORDPRESS', 'YOUTUBE', 'TIKTOK',
] as const

export const INVENTORY_ACCOUNT_TYPES = ['PERSONAL', 'PAGE', 'GROUP', 'BLOG', 'BOARD', 'CHANNEL'] as const

export class InventoryError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'InventoryError'
    this.code = code
    this.status = status
  }
}

export interface InventoryInput {
  brandId?: unknown
  platform?: unknown
  accountType?: unknown
  displayName?: unknown
  handle?: unknown
  profileUrl?: unknown
  providerAccountId?: unknown
  postifyAccountId?: unknown
  notes?: unknown
  isArchived?: unknown
}

function textOrNull(value: unknown, maxLength: number): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.slice(0, maxLength)
}

function normalizePlatform(value: unknown): string {
  const platform = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!(INVENTORY_PLATFORMS as readonly string[]).includes(platform)) {
    throw new InventoryError('Unsupported platform.', 'invalid_platform', 400)
  }
  return platform
}

function normalizeAccountType(value: unknown, fallback?: string): string {
  const raw = typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : (fallback ?? '')
  if (!(INVENTORY_ACCOUNT_TYPES as readonly string[]).includes(raw)) {
    throw new InventoryError('Unsupported account type.', 'invalid_account_type', 400)
  }
  return raw
}

function normalizeProfileUrl(value: unknown): string | null {
  const raw = textOrNull(value, 2048)
  if (!raw) return null
  let candidate = raw
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`
  try {
    const url = new URL(candidate)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol')
    if (!url.hostname || /\s/.test(url.hostname)) throw new Error('host')
    url.hash = ''
    return url.toString()
  } catch {
    throw new InventoryError('Profile URL must be a valid http(s) URL.', 'invalid_profile_url', 400)
  }
}

function normalizeHandle(value: unknown): string | null {
  const raw = textOrNull(value, 128)
  if (!raw) return null
  return raw.replace(/^@+/, '').trim() || null
}

function normalizeProfileKey(url: string): string {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase()
    return `${host}${path}`
  } catch {
    return url.toLowerCase()
  }
}

export function inventoryDedupeKey(input: {
  platform: string
  providerAccountId?: string | null
  profileUrl?: string | null
  handle?: string | null
  displayName: string
}): string {
  const platform = input.platform.toUpperCase()
  const providerId = input.providerAccountId?.trim().toLowerCase()
  if (providerId) return `${platform}:id:${providerId}`
  if (input.profileUrl) return `${platform}:url:${normalizeProfileKey(input.profileUrl)}`
  if (input.handle) return `${platform}:handle:${input.handle.trim().toLowerCase()}`
  const slug = input.displayName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100)
  return `${platform}:name:${slug || 'account'}`
}

export interface InventoryOwnerInput {
  ownerId: string
  ownerEmail: string | null | undefined
  internalBrands?: ReturnType<typeof parseInternalBrands>
}

async function assertOwnedBrand(brandId: string | null, ownerId: string): Promise<{ id: string; key: string; name: string } | null> {
  if (!brandId) return null
  const brand = await prisma.brand.findFirst({
    where: { id: brandId, ownerId },
    select: { id: true, key: true, name: true },
  })
  if (!brand) throw new InventoryError('Brand not found.', 'brand_not_found', 404)
  return brand
}

async function assignLinkedAccountBrand(input: {
  ownerId: string
  ownerEmail: string | null | undefined
  account: { id: string; externalId: string; brandId: string | null }
  targetBrand: { id: string; key: string } | null
  internalBrands?: ReturnType<typeof parseInternalBrands>
}): Promise<string | null> {
  const targetBrandId = input.targetBrand?.id ?? null
  if (input.account.brandId === targetBrandId) return targetBrandId
  const internalBrands = input.internalBrands ?? parseInternalBrands()
  const lockedKeys = openClawKeysForAccount(input.ownerEmail, input.account, internalBrands)
  if (lockedKeys.length > 0 && input.targetBrand && !lockedKeys.includes(input.targetBrand.key)) {
    throw new InventoryError(
      `Linked account is mapped to OpenClaw brand key(s) ${lockedKeys.join(', ')}; moving it to a different brand is blocked to preserve authorization mappings.`,
      'openclaw_mapping_locked',
      409,
    )
  }
  await prisma.socialAccount.update({
    where: { id: input.account.id },
    data: { brandId: targetBrandId },
  })
  return targetBrandId
}

async function resolveLinkAccount(input: {
  ownerId: string
  platform: string
  postifyAccountId: unknown
  excludeInventoryId?: string
}): Promise<{
  id: string
  userId: string
  platform: string
  accountType: string
  externalId: string
  name: string
  handle: string | null
  brandId: string | null
  isActive: boolean
} | null> {
  if (input.postifyAccountId === undefined || input.postifyAccountId === null || input.postifyAccountId === '') return null
  if (typeof input.postifyAccountId !== 'string') {
    throw new InventoryError('postifyAccountId must be a string or null.', 'invalid_postify_account', 400)
  }
  const accountId = input.postifyAccountId.trim()
  if (!accountId) return null
  const account = await prisma.socialAccount.findFirst({
    where: { id: accountId, userId: input.ownerId },
    select: {
      id: true, userId: true, platform: true, accountType: true, externalId: true,
      name: true, handle: true, brandId: true, isActive: true,
    },
  })
  if (!account) throw new InventoryError('Social account not found.', 'account_not_found', 404)
  if (String(account.platform).toUpperCase() !== input.platform) {
    throw new InventoryError('Inventory platform must match the linked social account platform.', 'platform_mismatch', 409)
  }
  const alreadyLinked = await prisma.accountInventory.findUnique({
    where: { postifyAccountId: account.id },
    select: { id: true },
  })
  if (alreadyLinked && alreadyLinked.id !== input.excludeInventoryId) {
    throw new InventoryError('That connected social account is already linked to another inventory record.', 'account_already_linked', 409)
  }
  return {
    ...account,
    platform: String(account.platform),
    accountType: String(account.accountType),
  }
}

function sameProviderAccount(
  existing: { dedupeKey: string; providerAccountId: string | null; profileUrl: string | null; handle: string | null },
  candidate: { dedupeKey: string; providerAccountId: string | null; profileUrl: string | null; handle: string | null },
): boolean {
  if (existing.dedupeKey === candidate.dedupeKey) return true
  if (existing.providerAccountId && candidate.providerAccountId &&
      existing.providerAccountId.trim().toLowerCase() === candidate.providerAccountId.trim().toLowerCase()) return true
  if (existing.profileUrl && candidate.profileUrl &&
      normalizeProfileKey(existing.profileUrl) === normalizeProfileKey(candidate.profileUrl)) return true
  if (existing.handle && candidate.handle &&
      existing.handle.trim().toLowerCase() === candidate.handle.trim().toLowerCase()) return true
  return false
}

async function assertDedupeAvailable(
  ownerId: string,
  platform: string,
  candidate: { dedupeKey: string; providerAccountId: string | null; profileUrl: string | null; handle: string | null },
  excludeId?: string,
): Promise<void> {
  const existing = await prisma.accountInventory.findMany({
    where: { ownerId, platform: platform as never },
    select: { id: true, dedupeKey: true, providerAccountId: true, profileUrl: true, handle: true },
  })
  if (existing.some(row => row.id !== excludeId && sameProviderAccount(row, candidate))) {
    throw new InventoryError('An inventory record for this provider account already exists.', 'duplicate_inventory_record', 409)
  }
}

export async function createInventoryRecordForOwner(input: InventoryOwnerInput & InventoryInput) {
  const platform = normalizePlatform(input.platform)
  const displayName = textOrNull(input.displayName, 160)
  if (!displayName) throw new InventoryError('displayName is required.', 'invalid_display_name', 400)
  const providerAccountId = textOrNull(input.providerAccountId, 256)
  const profileUrl = normalizeProfileUrl(input.profileUrl)
  const handle = normalizeHandle(input.handle)
  const notes = textOrNull(input.notes, 4000)
  const linked = await resolveLinkAccount({
    ownerId: input.ownerId,
    platform,
    postifyAccountId: input.postifyAccountId,
  })
  const accountType = normalizeAccountType(input.accountType, linked?.accountType)
  const brandIdInput = typeof input.brandId === 'string' && input.brandId.trim() ? input.brandId.trim() : null
  if (input.brandId !== undefined && input.brandId !== null && input.brandId !== '' && typeof input.brandId !== 'string') {
    throw new InventoryError('brandId must be a string or null.', 'invalid_brand', 400)
  }
  const requestedBrand = await assertOwnedBrand(brandIdInput, input.ownerId)
  let brandId = requestedBrand?.id ?? null
  if (linked) {
    const linkedBrand = linked.brandId
      ? await prisma.brand.findFirst({ where: { id: linked.brandId, ownerId: input.ownerId }, select: { id: true, key: true, name: true } })
      : null
    if (requestedBrand) {
      brandId = await assignLinkedAccountBrand({
        ownerId: input.ownerId,
        ownerEmail: input.ownerEmail,
        account: linked,
        targetBrand: requestedBrand,
        internalBrands: input.internalBrands,
      })
    } else {
      brandId = linkedBrand?.id ?? null
    }
  }
  const dedupeKey = inventoryDedupeKey({ platform, providerAccountId, profileUrl, handle, displayName })
  await assertDedupeAvailable(input.ownerId, platform, { dedupeKey, providerAccountId, profileUrl, handle })
  try {
    return await prisma.accountInventory.create({
      data: {
        ownerId: input.ownerId,
        brandId,
        platform: platform as never,
        accountType: accountType as never,
        displayName,
        handle,
        profileUrl,
        providerAccountId,
        postifyAccountId: linked?.id ?? null,
        dedupeKey,
        notes,
        isArchived: typeof input.isArchived === 'boolean' ? input.isArchived : false,
      },
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new InventoryError('An inventory record for this provider account already exists.', 'duplicate_inventory_record', 409)
    }
    throw error
  }
}

export async function updateInventoryRecordForOwner(input: InventoryOwnerInput & InventoryInput & { recordId: string }) {
  const existing = await prisma.accountInventory.findFirst({
    where: { id: input.recordId, ownerId: input.ownerId },
  })
  if (!existing) throw new InventoryError('Inventory record not found.', 'inventory_not_found', 404)

  const platform = input.platform !== undefined ? normalizePlatform(input.platform) : String(existing.platform)
  const linked = input.postifyAccountId !== undefined
    ? await resolveLinkAccount({
        ownerId: input.ownerId,
        platform,
        postifyAccountId: input.postifyAccountId,
        excludeInventoryId: existing.id,
      })
    : (existing.postifyAccountId
        ? await resolveLinkAccount({
            ownerId: input.ownerId,
            platform,
            postifyAccountId: existing.postifyAccountId,
            excludeInventoryId: existing.id,
          })
        : null)

  if (input.platform !== undefined && existing.postifyAccountId && String(existing.platform) !== platform) {
    throw new InventoryError('Unlink the connected social account before changing platform.', 'platform_locked_by_link', 409)
  }

  const displayName = input.displayName !== undefined
    ? textOrNull(input.displayName, 160)
    : existing.displayName
  if (!displayName) throw new InventoryError('displayName is required.', 'invalid_display_name', 400)

  const handle = input.handle !== undefined ? normalizeHandle(input.handle) : existing.handle
  const profileUrl = input.profileUrl !== undefined ? normalizeProfileUrl(input.profileUrl) : existing.profileUrl
  const providerAccountId = input.providerAccountId !== undefined
    ? textOrNull(input.providerAccountId, 256)
    : existing.providerAccountId
  const notes = input.notes !== undefined ? textOrNull(input.notes, 4000) : existing.notes
  const shouldArchive = typeof input.isArchived === 'boolean' ? input.isArchived : existing.isArchived
  const accountType = input.accountType !== undefined
    ? normalizeAccountType(input.accountType, linked?.accountType)
    : (linked && input.accountType === undefined ? String(existing.accountType) : String(existing.accountType))

  let brandId = existing.brandId
  if (input.brandId !== undefined) {
    const brandIdInput = typeof input.brandId === 'string' && input.brandId.trim() ? input.brandId.trim() : null
    if (input.brandId !== null && input.brandId !== '' && typeof input.brandId !== 'string') {
      throw new InventoryError('brandId must be a string or null.', 'invalid_brand', 400)
    }
    const targetBrand = await assertOwnedBrand(brandIdInput, input.ownerId)
    if (linked) {
      brandId = await assignLinkedAccountBrand({
        ownerId: input.ownerId,
        ownerEmail: input.ownerEmail,
        account: linked,
        targetBrand,
        internalBrands: input.internalBrands,
      })
    } else {
      brandId = targetBrand?.id ?? null
    }
  } else if (linked && existing.brandId === null && linked.brandId) {
    // Adopt the linked account's brand when the inventory row had none.
    brandId = linked.brandId
  }

  const dedupeKey = inventoryDedupeKey({ platform, providerAccountId, profileUrl, handle, displayName })
  await assertDedupeAvailable(input.ownerId, platform, { dedupeKey, providerAccountId, profileUrl, handle }, existing.id)
  try {
    return await prisma.accountInventory.update({
      where: { id: existing.id },
      data: {
        brandId,
        platform: platform as never,
        accountType: accountType as never,
        displayName,
        handle,
        profileUrl,
        providerAccountId,
        postifyAccountId: linked?.id ?? null,
        dedupeKey,
        notes,
        isArchived: shouldArchive,
      },
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new InventoryError('An inventory record for this provider account already exists.', 'duplicate_inventory_record', 409)
    }
    throw error
  }
}
