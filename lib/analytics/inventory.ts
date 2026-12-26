import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { openClawKeysForAccount, parseInternalBrands } from './brands'
import {
  auditSnapshotData,
  BrandManagementError,
  requireIdentityVerification,
} from './brand-management'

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
  identityVerified?: unknown
  verificationEvidence?: unknown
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
    select: { id: true, key: true, name: true, isArchived: true },
  })
  if (!brand) throw new InventoryError('Brand not found.', 'brand_not_found', 404)
  if (brand.isArchived) {
    throw new InventoryError('This brand is archived. Reactivate it before assigning accounts.', 'brand_archived', 409)
  }
  return { id: brand.id, key: brand.key, name: brand.name }
}

function requireInventoryIdentityVerification(input: {
  identityVerified?: unknown
  verificationEvidence?: unknown
}): string {
  try {
    return requireIdentityVerification(input)
  } catch (error) {
    if (error instanceof BrandManagementError) {
      throw new InventoryError(error.message, error.code, error.status)
    }
    throw error
  }
}

/**
 * Prepares a linked-account brand mutation using the same owner-verification
 * gate, OpenClaw lock and immutable audit snapshot as /api/brands/assign.
 * Nothing is written here; callers persist the account update, audit row and
 * inventory record in one transaction.
 */
async function prepareLinkedAccountBrandChange(input: {
  ownerId: string
  ownerEmail: string | null | undefined
  account: {
    id: string
    name: string
    platform: string
    externalId: string
    brandId: string | null
  }
  targetBrand: { id: string; key: string; name: string } | null
  internalBrands?: ReturnType<typeof parseInternalBrands>
  identityVerified?: unknown
  verificationEvidence?: unknown
  source: 'inventory_create' | 'inventory_update'
}): Promise<{
  brandId: string | null
  auditData: ReturnType<typeof auditSnapshotData> | null
}> {
  const targetBrandId = input.targetBrand?.id ?? null
  if (input.account.brandId === targetBrandId) {
    return { brandId: targetBrandId, auditData: null }
  }
  const internalBrands = input.internalBrands ?? parseInternalBrands()
  const lockedKeys = openClawKeysForAccount(input.ownerEmail, input.account, internalBrands)
  if (lockedKeys.length > 0 && input.targetBrand && !lockedKeys.includes(input.targetBrand.key)) {
    throw new InventoryError(
      `Linked account is mapped to OpenClaw brand key(s) ${lockedKeys.join(', ')}; moving it to a different brand is blocked to preserve authorization mappings.`,
      'openclaw_mapping_locked',
      409,
    )
  }
  const verificationEvidence = requireInventoryIdentityVerification(input)
  const auditData = auditSnapshotData({
    ownerId: input.ownerId,
    ownerEmail: input.ownerEmail,
    account: input.account,
    action: input.targetBrand ? 'ASSIGN' : 'UNASSIGN',
    brand: input.targetBrand,
    openclawBrandKeys: lockedKeys,
    verificationEvidence,
    source: input.source,
  })
  return { brandId: targetBrandId, auditData }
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
  let resolvedPostifyAccountId = input.postifyAccountId
  if ((resolvedPostifyAccountId === undefined || resolvedPostifyAccountId === null || resolvedPostifyAccountId === '') && providerAccountId) {
    // Authoritative provider identity match: link an existing owned connected
    // SocialAccount rather than creating a parallel, duplicate destination.
    const matched = await prisma.socialAccount.findFirst({
      where: { userId: input.ownerId, platform: platform as never, externalId: providerAccountId },
      select: { id: true },
    })
    if (matched) resolvedPostifyAccountId = matched.id
  }
  const linked = await resolveLinkAccount({
    ownerId: input.ownerId,
    platform,
    postifyAccountId: resolvedPostifyAccountId,
  })
  const accountType = normalizeAccountType(input.accountType, linked?.accountType)
  const brandIdInput = typeof input.brandId === 'string' && input.brandId.trim() ? input.brandId.trim() : null
  if (input.brandId !== undefined && input.brandId !== null && input.brandId !== '' && typeof input.brandId !== 'string') {
    throw new InventoryError('brandId must be a string or null.', 'invalid_brand', 400)
  }
  const requestedBrand = await assertOwnedBrand(brandIdInput, input.ownerId)
  let brandId = requestedBrand?.id ?? null
  let linkedBrandChange: {
    brandId: string | null
    auditData: ReturnType<typeof auditSnapshotData> | null
  } | null = null
  if (linked) {
    if (requestedBrand) {
      linkedBrandChange = await prepareLinkedAccountBrandChange({
        ownerId: input.ownerId,
        ownerEmail: input.ownerEmail,
        account: linked,
        targetBrand: requestedBrand,
        internalBrands: input.internalBrands,
        identityVerified: input.identityVerified,
        verificationEvidence: input.verificationEvidence,
        source: 'inventory_create',
      })
      brandId = linkedBrandChange.brandId
    } else {
      const linkedBrand = linked.brandId
        ? await prisma.brand.findFirst({ where: { id: linked.brandId, ownerId: input.ownerId }, select: { id: true } })
        : null
      brandId = linkedBrand?.id ?? null
    }
  }
  const dedupeKey = inventoryDedupeKey({ platform, providerAccountId, profileUrl, handle, displayName })
  await assertDedupeAvailable(input.ownerId, platform, { dedupeKey, providerAccountId, profileUrl, handle })
  try {
    return await prisma.$transaction(async (tx) => {
      if (linked && linkedBrandChange?.auditData) {
        await tx.socialAccount.update({
          where: { id: linked.id },
          data: { brandId },
        })
        await tx.brandAssignmentAudit.create({ data: linkedBrandChange.auditData })
      }
      return tx.accountInventory.create({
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
          // A linked inventory record is no longer an onboarding candidate; clear
          // candidate status fields so the UI cannot show stale blockers.
          connectionStatus: linked ? 'connected' : 'connect_available',
          blockerMessage: null,
          isArchived: typeof input.isArchived === 'boolean' ? input.isArchived : false,
        },
      })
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
  let linkedBrandChange: {
    brandId: string | null
    auditData: ReturnType<typeof auditSnapshotData> | null
  } | null = null
  if (input.brandId !== undefined) {
    const brandIdInput = typeof input.brandId === 'string' && input.brandId.trim() ? input.brandId.trim() : null
    if (input.brandId !== null && input.brandId !== '' && typeof input.brandId !== 'string') {
      throw new InventoryError('brandId must be a string or null.', 'invalid_brand', 400)
    }
    const targetBrand = await assertOwnedBrand(brandIdInput, input.ownerId)
    if (linked) {
      linkedBrandChange = await prepareLinkedAccountBrandChange({
        ownerId: input.ownerId,
        ownerEmail: input.ownerEmail,
        account: linked,
        targetBrand,
        internalBrands: input.internalBrands,
        identityVerified: input.identityVerified,
        verificationEvidence: input.verificationEvidence,
        source: 'inventory_update',
      })
      brandId = linkedBrandChange.brandId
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
    return await prisma.$transaction(async (tx) => {
      if (linked && linkedBrandChange?.auditData) {
        await tx.socialAccount.update({
          where: { id: linked.id },
          data: { brandId },
        })
        await tx.brandAssignmentAudit.create({ data: linkedBrandChange.auditData })
      }
      return tx.accountInventory.update({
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
          // Linked records always reflect the connected state; unlinked
          // candidates keep their owner-edited onboarding metadata.
          connectionStatus: linked ? 'connected' : existing.connectionStatus,
          blockerMessage: linked ? null : existing.blockerMessage,
          isArchived: shouldArchive,
        },
      })
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new InventoryError('An inventory record for this provider account already exists.', 'duplicate_inventory_record', 409)
    }
    throw error
  }
}


export interface BulkRegisterResult {
  candidates: number
  registered: number
  linkedExisting: number
  reconciled: number
  skippedAlreadyRegistered: number
  skippedArchived: number
  skippedMissing: number
  errors: Array<{ accountId: string; message: string }>
}

/**
 * Registers owned connected SocialAccounts in AccountInventory without
 * creating duplicate SocialAccount rows. Existing unlinked inventory records
 * for the same authoritative provider identity are linked instead of
 * duplicated; archived rows are preserved and reported, never silently
 * resurrected. Reuses the connected account's persisted explicit Brand when
 * present; effective OpenClaw mapping remains derived from configuration.
 */
export async function bulkRegisterConnectedAccountsForOwner(input: {
  ownerId: string
  accountIds?: unknown
}): Promise<BulkRegisterResult> {
  if (input.accountIds !== undefined && !Array.isArray(input.accountIds)) {
    throw new InventoryError('accountIds must be an array.', 'invalid_account_ids', 400)
  }
  const requestedIds = Array.isArray(input.accountIds)
    ? [...new Set(input.accountIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map(id => id.trim()))]
    : null
  if (requestedIds && requestedIds.length > 1000) {
    throw new InventoryError('At most 1000 accounts can be registered per bulk request.', 'bulk_limit_exceeded', 400)
  }
  const accounts = await prisma.socialAccount.findMany({
    where: {
      userId: input.ownerId,
      ...(requestedIds ? { id: { in: requestedIds } } : {}),
    },
    select: {
      id: true, platform: true, accountType: true, externalId: true,
      name: true, handle: true, brandId: true, isActive: true,
    },
    orderBy: [{ platform: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  })
  const existing = await prisma.accountInventory.findMany({
    where: { ownerId: input.ownerId },
    select: {
      id: true, platform: true, dedupeKey: true, providerAccountId: true,
      profileUrl: true, handle: true, postifyAccountId: true, isArchived: true, brandId: true,
      connectionStatus: true, blockerMessage: true,
    },
  })
  const byPostify = new Map(existing.filter(row => row.postifyAccountId).map(row => [row.postifyAccountId as string, row]))
  const byProvider = new Map(existing.map(row => [`${String(row.platform).toUpperCase()}:${row.dedupeKey}`, row]))
  const byProviderId = new Map<string, typeof existing[number]>()
  for (const row of existing) {
    if (row.providerAccountId) byProviderId.set(`${String(row.platform).toUpperCase()}:${row.providerAccountId.trim().toLowerCase()}`, row)
  }
  const result: BulkRegisterResult = {
    candidates: accounts.length,
    registered: 0,
    linkedExisting: 0,
    reconciled: 0,
    skippedAlreadyRegistered: 0,
    skippedArchived: 0,
    skippedMissing: requestedIds ? requestedIds.length : 0,
    errors: [],
  }
  for (const account of accounts) {
    const platform = String(account.platform).toUpperCase()
    const accountType = String(account.accountType).toUpperCase()
    const providerAccountId = account.externalId?.trim() || null
    const linked = byPostify.get(account.id)
    if (linked) {
      if (linked.isArchived) result.skippedArchived++
      else {
        if (linked.connectionStatus !== 'connected' || linked.blockerMessage !== null) {
          try {
            await prisma.accountInventory.update({
              where: { id: linked.id },
              data: { connectionStatus: 'connected', blockerMessage: null },
            })
            result.reconciled++
          } catch {
            result.errors.push({ accountId: account.id, message: 'Could not reconcile inventory metadata.' })
          }
        }
        result.skippedAlreadyRegistered++
      }
      result.skippedMissing = Math.max(0, result.skippedMissing - 1)
      continue
    }
    const dedupeKey = inventoryDedupeKey({
      platform, providerAccountId, handle: account.handle, displayName: account.name,
    })
    const existingUnlinked = byProvider.get(`${platform}:${dedupeKey}`) ??
      (providerAccountId ? byProviderId.get(`${platform}:${providerAccountId.toLowerCase()}`) : undefined)
    if (existingUnlinked) {
      result.skippedMissing = Math.max(0, result.skippedMissing - 1)
      if (existingUnlinked.isArchived) {
        result.skippedArchived++
        continue
      }
      if (existingUnlinked.postifyAccountId && existingUnlinked.postifyAccountId !== account.id) {
        result.skippedAlreadyRegistered++
        continue
      }
      try {
        await prisma.accountInventory.update({
          where: { id: existingUnlinked.id },
          data: {
            postifyAccountId: account.id,
            providerAccountId: existingUnlinked.providerAccountId ?? providerAccountId,
            brandId: existingUnlinked.brandId ?? account.brandId ?? null,
            connectionStatus: 'connected',
            blockerMessage: null,
          },
        })
        result.linkedExisting++
      } catch {
        result.errors.push({ accountId: account.id, message: 'Could not link existing inventory record.' })
      }
      continue
    }
    try {
      await prisma.accountInventory.create({
        data: {
          ownerId: input.ownerId,
          brandId: account.brandId ?? null,
          platform: platform as never,
          accountType: accountType as never,
          displayName: account.name.slice(0, 160),
          handle: normalizeHandle(account.handle),
          profileUrl: null,
          providerAccountId,
          postifyAccountId: account.id,
          dedupeKey,
          notes: 'Registered from existing connected account.',
          connectionStatus: 'connected',
          blockerMessage: null,
          isArchived: false,
        },
      })
      result.registered++
      result.skippedMissing = Math.max(0, result.skippedMissing - 1)
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        result.skippedAlreadyRegistered++
      } else {
        result.errors.push({ accountId: account.id, message: 'Could not register inventory record.' })
      }
      result.skippedMissing = Math.max(0, result.skippedMissing - 1)
    }
  }
  return result
}

/**
 * Auto-registers one newly connected SocialAccount in AccountInventory using
 * authoritative provider identity (postifyAccountId + platform/externalId),
 * reusing existing unlinked rows and preserving archived rows. Never creates a
 * duplicate SocialAccount or inventory record.
 */
export async function autoRegisterInventoryForConnectedAccount(accountId: string): Promise<BulkRegisterResult | null> {
  const account = await prisma.socialAccount.findUnique({
    where: { id: accountId },
    select: { userId: true },
  })
  if (!account) return null
  return bulkRegisterConnectedAccountsForOwner({ ownerId: account.userId, accountIds: [accountId] })
}

/**
 * Idempotently registers every missing connected account for one owner.
 * Called from the periodic sync-all job and analytics reads so newly connected
 * accounts appear in inventory without an owner clicking Bulk register.
 */
export async function autoRegisterMissingInventoryForOwner(ownerId: string): Promise<BulkRegisterResult> {
  return bulkRegisterConnectedAccountsForOwner({ ownerId })
}

export async function autoRegisterMissingInventoryForAllOwners(): Promise<{ owners: number; registered: number; linkedExisting: number; errors: number }> {
  const missing = await prisma.socialAccount.findMany({
    where: { inventoryRecord: { is: null } },
    select: { userId: true },
    distinct: ['userId'],
  }).catch(() => [] as Array<{ userId: string }>)
  let registered = 0
  let linkedExisting = 0
  let errors = 0
  for (const row of missing) {
    const result = await bulkRegisterConnectedAccountsForOwner({ ownerId: row.userId }).catch(() => null)
    if (!result) { errors++; continue }
    registered += result.registered
    linkedExisting += result.linkedExisting
    errors += result.errors.length
  }
  return { owners: missing.length, registered, linkedExisting, errors }
}
