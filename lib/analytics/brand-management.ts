import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { invalidateAnalyticsCache } from './cache'
import {
  BRAND_KEY_PATTERN,
  openClawKeysForAccount,
  openClawMappingByAccount,
  parseInternalBrands,
  resolveBrandGroups,
} from './brands'

type InternalBrands = ReturnType<typeof parseInternalBrands>

export class BrandManagementError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'BrandManagementError'
    this.code = code
    this.status = status
  }
}

function slugifyBrandKey(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || 'brand'
}

function normalizedEmail(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

export interface OwnedBrand {
  id: string
  key: string
  name: string
  isActive: boolean
  logoUrl?: string | null
  website?: string | null
  blogSource?: string | null
  primaryColor?: string
  brandVoice?: string | null
  defaultHashtags?: string[]
  isFavorite?: boolean
  sortOrder?: number
  isArchived?: boolean
  archivedAt?: Date | null
}

export interface BrandSettingsInput {
  logoUrl?: unknown
  website?: unknown
  blogSource?: unknown
  primaryColor?: unknown
  brandVoice?: unknown
  defaultHashtags?: unknown
  isFavorite?: unknown
  sortOrder?: unknown
  isArchived?: unknown
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const RESERVED_BRAND_KEYS = new Set(['all', 'unassigned', 'default', 'unclassified'])

function normalizeOptionalText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new BrandManagementError(`${field} must be a string.`, 'invalid_brand_field', 400)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new BrandManagementError(`${field} must be at most ${max} characters.`, 'invalid_brand_field', 400)
  return trimmed || null
}

function normalizeHashtags(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new BrandManagementError('defaultHashtags must be an array of strings.', 'invalid_brand_field', 400)
  if (value.length > 30) throw new BrandManagementError('At most 30 default hashtags are allowed.', 'invalid_brand_field', 400)
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new BrandManagementError('defaultHashtags must contain strings.', 'invalid_brand_field', 400)
    const tag = item.trim()
    if (!tag) continue
    if (!/^#?[A-Za-z0-9_]{1,64}$/.test(tag)) throw new BrandManagementError('Hashtags must contain letters, numbers or underscores.', 'invalid_brand_field', 400)
    const normalized = tag.startsWith('#') ? tag : `#${tag}`
    if (!tags.some(existing => existing.toLowerCase() === normalized.toLowerCase())) tags.push(normalized)
  }
  return tags
}

const LOCAL_LOGO_PATH = /^\/[A-Za-z0-9._~\-/]+$/
const WEBSITE_URL = /^(https:\/\/[^\s]+|[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?(\/[^\s]*)?)$/i
const HTTPS_URL = /^https:\/\/[^\s]+$/i

function normalizeBrandSettings(input: BrandSettingsInput) {
  const logoUrl = normalizeOptionalText(input.logoUrl, 'logoUrl', 500)
  const website = normalizeOptionalText(input.website, 'website', 300)
  const blogSource = normalizeOptionalText(input.blogSource, 'blogSource', 500)
  const brandVoice = normalizeOptionalText(input.brandVoice, 'brandVoice', 2000)
  let primaryColor: string | undefined
  if (input.primaryColor !== undefined) {
    if (typeof input.primaryColor !== 'string' || !HEX_COLOR.test(input.primaryColor.trim())) {
      throw new BrandManagementError('primaryColor must be a 6-digit hex colour such as #7c6eff.', 'invalid_brand_field', 400)
    }
    primaryColor = input.primaryColor.trim().toLowerCase()
  }
  if (logoUrl && !HTTPS_URL.test(logoUrl) && !LOCAL_LOGO_PATH.test(logoUrl)) {
    throw new BrandManagementError('logoUrl must use https:// or a local absolute path such as /brand-logos/logo.png.', 'invalid_brand_field', 400)
  }
  if (website && !WEBSITE_URL.test(website)) {
    throw new BrandManagementError('website must be an http(s) URL or a domain name.', 'invalid_brand_field', 400)
  }
  if (blogSource && !HTTPS_URL.test(blogSource)) {
    throw new BrandManagementError('blogSource must use https://.', 'invalid_brand_field', 400)
  }
  const defaultHashtags = normalizeHashtags(input.defaultHashtags)
  let isFavorite: boolean | undefined
  if (input.isFavorite !== undefined) {
    if (typeof input.isFavorite !== 'boolean') throw new BrandManagementError('isFavorite must be a boolean.', 'invalid_brand_field', 400)
    isFavorite = input.isFavorite
  }
  let sortOrder: number | undefined
  if (input.sortOrder !== undefined) {
    if (typeof input.sortOrder !== 'number' || !Number.isInteger(input.sortOrder) || Math.abs(input.sortOrder) > 1_000_000) {
      throw new BrandManagementError('sortOrder must be an integer.', 'invalid_brand_field', 400)
    }
    sortOrder = input.sortOrder
  }
  let isArchived: boolean | undefined
  if (input.isArchived !== undefined) {
    if (typeof input.isArchived !== 'boolean') throw new BrandManagementError('isArchived must be a boolean.', 'invalid_brand_field', 400)
    isArchived = input.isArchived
  }
  return { logoUrl, website, blogSource, brandVoice, primaryColor, defaultHashtags, isFavorite, sortOrder, isArchived }
}

const BRAND_METADATA_SELECT = {
  id: true, key: true, name: true, isActive: true,
  logoUrl: true, website: true, blogSource: true, primaryColor: true, brandVoice: true,
  defaultHashtags: true, isFavorite: true, sortOrder: true, isArchived: true, archivedAt: true,
} as const

export interface BrandMutationInput {
  ownerId: string
  ownerEmail: string | null | undefined
  internalBrands?: InternalBrands
}

export async function listBrandsForOwner(ownerId: string, ownerEmail: string | null | undefined) {
  const [brands, accounts] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId },
      select: {
        id: true, key: true, name: true, isActive: true,
        _count: { select: { accounts: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: ownerId },
      select: {
        id: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, brandId: true, isActive: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
  ])
  const internalBrands = parseInternalBrands()
  const ownerOpenClawKeys = new Set(
    Object.entries(internalBrands)
      .filter(([, cfg]) => normalizedEmail(cfg.ownerEmail) === normalizedEmail(ownerEmail))
      .map(([key]) => key),
  )
  const openclawByAccount = openClawMappingByAccount(ownerEmail, accounts, internalBrands)
  const groups = resolveBrandGroups({
    ownerId,
    ownerEmail,
    brands: brands.map(brand => ({
      id: brand.id, key: brand.key, name: brand.name, ownerId, isActive: brand.isActive,
    })),
    accounts: accounts.map(account => ({
      id: account.id, userId: ownerId, platform: account.platform, accountType: account.accountType,
      externalId: account.externalId, name: account.name, handle: account.handle, brandId: account.brandId,
    })),
    internalBrands,
  })
  const groupById = new Map(groups.map(group => [group.id, group]))
  const groupByAccount = new Map<string, (typeof groups)[number]>()
  for (const group of groups) {
    for (const accountId of group.accountIds) groupByAccount.set(accountId, group)
  }
  const persistedBrands = brands.map(brand => ({
    id: brand.id,
    key: brand.key,
    name: brand.name,
    isActive: brand.isActive,
    accountCount: brand._count.accounts,
    openclawBrand: ownerOpenClawKeys.has(brand.key),
  }))
  const explicitIds = new Set(persistedBrands.map(brand => brand.id))
  const additionalBrands = groups
    .filter(group => !explicitIds.has(group.id))
    .map(group => ({
      id: group.id,
      key: group.key,
      name: group.name,
      isActive: true,
      accountCount: group.accountIds.length,
      openclawBrand: group.source === 'openclaw' && ownerOpenClawKeys.has(group.key),
      source: group.source,
      persisted: false,
    }))
  const effectiveBrands = [
    ...persistedBrands.map(brand => ({
      ...brand,
      source: groupById.get(brand.id)?.source ?? (ownerOpenClawKeys.has(brand.key) ? 'openclaw' : 'explicit'),
      persisted: true,
    })),
    ...additionalBrands,
  ]
  const defaultGroup = groups.find(group => group.source === 'default') ?? null
  return {
    brands: persistedBrands,
    effectiveBrands,
    unclassifiedCount: defaultGroup?.accountIds.length ?? 0,
    accounts: accounts.map(account => {
      const openclawKeys = openclawByAccount.get(account.id) ?? []
      const effectiveGroup = groupByAccount.get(account.id) ?? null
      return {
        id: account.id,
        platform: account.platform,
        accountType: account.accountType,
        name: account.name,
        handle: account.handle,
        externalId: account.externalId,
        brandId: account.brandId,
        effectiveBrandId: effectiveGroup?.id ?? null,
        effectiveBrandKey: effectiveGroup?.key ?? null,
        effectiveBrandName: effectiveGroup?.name ?? null,
        effectiveBrandSource: effectiveGroup?.source ?? null,
        isActive: account.isActive,
        openclawBrandKeys: openclawKeys,
        assignmentLocked: openclawKeys.length > 0,
      }
    }),
    openclawBrandKeys: [...ownerOpenClawKeys].sort(),
  }
}

export async function createBrandForOwner(input: BrandMutationInput & BrandSettingsInput & {
  name: unknown
  key?: unknown
}): Promise<OwnedBrand & { accountCount: number; openclawBrand: boolean }> {
  const settings = normalizeBrandSettings(input)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length < 1 || name.length > 80) {
    throw new BrandManagementError('Brand name must be 1–80 characters.', 'invalid_brand_name', 400)
  }
  const requestedKey = typeof input.key === 'string' ? input.key.trim().toLowerCase() : ''
  if (requestedKey && !BRAND_KEY_PATTERN.test(requestedKey)) {
    throw new BrandManagementError(
      'Brand key must be 1–64 lowercase letters, numbers, hyphens or underscores.',
      'invalid_brand_key',
      400,
    )
  }
  if (RESERVED_BRAND_KEYS.has(requestedKey)) {
    throw new BrandManagementError('Brand key is reserved by the brand switcher.', 'invalid_brand_key', 400)
  }
  const internalBrands = input.internalBrands ?? parseInternalBrands()
  if (requestedKey) {
    const internal = internalBrands[requestedKey]
    const internalOwner = normalizedEmail(internal?.ownerEmail)
    if (internal && internalOwner && internalOwner !== normalizedEmail(input.ownerEmail)) {
      throw new BrandManagementError('Brand key is reserved by another owner.', 'brand_key_reserved', 409)
    }
  }

  let key = requestedKey
  if (!key) {
    const base = slugifyBrandKey(name)
    const existing = new Set((await prisma.brand.findMany({ select: { key: true } })).map(item => item.key))
    const otherOwnerInternal = new Set(
      Object.entries(internalBrands)
        .filter(([, cfg]) => {
          const internalOwner = normalizedEmail(cfg.ownerEmail)
          return internalOwner && internalOwner !== normalizedEmail(input.ownerEmail)
        })
        .map(([internalKey]) => internalKey),
    )
    key = RESERVED_BRAND_KEYS.has(base) ? `${base}-brand` : base
    let suffix = 2
    while (existing.has(key) || otherOwnerInternal.has(key)) {
      key = `${base.slice(0, 56)}-${suffix}`
      suffix++
    }
  }

  const existingKey = await prisma.brand.findUnique({ where: { key }, select: { id: true } })
  if (existingKey) {
    throw new BrandManagementError('Brand key already exists.', 'brand_key_exists', 409)
  }
  let brand: OwnedBrand
  try {
    brand = await prisma.brand.create({
      data: {
        key,
        name,
        ownerId: input.ownerId,
        ...(settings.logoUrl !== undefined && { logoUrl: settings.logoUrl }),
        ...(settings.website !== undefined && { website: settings.website }),
        ...(settings.blogSource !== undefined && { blogSource: settings.blogSource }),
        ...(settings.primaryColor !== undefined && { primaryColor: settings.primaryColor }),
        ...(settings.brandVoice !== undefined && { brandVoice: settings.brandVoice }),
        ...(settings.defaultHashtags !== undefined && { defaultHashtags: settings.defaultHashtags }),
        ...(settings.isFavorite !== undefined && { isFavorite: settings.isFavorite }),
        ...(settings.sortOrder !== undefined && { sortOrder: settings.sortOrder }),
        ...(settings.isArchived !== undefined && { isArchived: settings.isArchived, archivedAt: settings.isArchived ? new Date() : null }),
      },
      select: BRAND_METADATA_SELECT,
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new BrandManagementError('Brand key already exists.', 'brand_key_exists', 409)
    }
    throw error
  }
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return { ...brand, accountCount: 0, openclawBrand: Boolean(internalBrands[brand.key]) }
}

export async function updateBrandForOwner(input: BrandMutationInput & BrandSettingsInput & {
  brandId: string
  name?: unknown
  isActive?: unknown
  key?: unknown
}): Promise<OwnedBrand> {
  const existing = await prisma.brand.findFirst({
    where: { id: input.brandId, ownerId: input.ownerId },
    select: { id: true, key: true, name: true, isActive: true, isArchived: true },
  })
  if (!existing) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
  if (typeof input.key === 'string' && input.key.trim().toLowerCase() !== existing.key) {
    throw new BrandManagementError('Brand key is immutable; create a new brand instead.', 'brand_key_immutable', 400)
  }
  const data: Record<string, unknown> = {}
  if (input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (name.length < 1 || name.length > 80) {
      throw new BrandManagementError('Brand name must be 1–80 characters.', 'invalid_brand_name', 400)
    }
    data.name = name
  }
  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') {
      throw new BrandManagementError('isActive must be a boolean.', 'invalid_is_active', 400)
    }
    data.isActive = input.isActive
  }
  const settings = normalizeBrandSettings(input)
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined) data[key] = value
  }
  if (settings.isArchived !== undefined && settings.isArchived !== existing.isArchived) {
    data.archivedAt = settings.isArchived ? new Date() : null
  }
  if (Object.keys(data).length === 0) {
    throw new BrandManagementError('No supported fields to update.', 'no_updates', 400)
  }
  const updated = await prisma.brand.update({
    where: { id: existing.id },
    data,
    select: BRAND_METADATA_SELECT,
  })
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return updated
}

export async function reorderBrandsForOwner(input: BrandMutationInput & {
  brandIds: unknown
}): Promise<{ brands: OwnedBrand[] }> {
  if (!Array.isArray(input.brandIds) || input.brandIds.length > 500) {
    throw new BrandManagementError('brandIds must be an ordered array of up to 500 brand ids.', 'invalid_brand_order', 400)
  }
  const ids = input.brandIds.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
  if (new Set(ids).size !== ids.length || ids.length !== input.brandIds.length) {
    throw new BrandManagementError('brandIds must contain distinct brand ids.', 'invalid_brand_order', 400)
  }
  const owned = await prisma.brand.findMany({
    where: { ownerId: input.ownerId },
    select: { id: true, key: true, name: true, isActive: true },
  })
  const ownedIds = new Set(owned.map(brand => brand.id))
  if (ids.some(id => !ownedIds.has(id))) {
    throw new BrandManagementError('One or more brands do not belong to this owner.', 'brand_not_found', 404)
  }
  const requested = new Set(ids)
  const remaining = owned
    .filter(brand => !requested.has(brand.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(brand => brand.id)
  const ordered = [...ids, ...remaining]
  await prisma.$transaction(ordered.map((id, index) =>
    prisma.brand.update({ where: { id }, data: { sortOrder: index * 10 + 10 } }),
  ))
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  const brands = await prisma.brand.findMany({
    where: { ownerId: input.ownerId },
    select: BRAND_METADATA_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })
  return { brands }
}

export async function deleteBrandForOwner(input: BrandMutationInput & {
  brandId: string
}): Promise<void> {
  const existing = await prisma.brand.findFirst({
    where: { id: input.brandId, ownerId: input.ownerId },
    select: { id: true, key: true },
  })
  if (!existing) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
  const internalBrands = input.internalBrands ?? parseInternalBrands()
  if (internalBrands[existing.key]) {
    throw new BrandManagementError(
      'Brand key is mapped in POSTIFY_INTERNAL_BRANDS; remove the OpenClaw mapping first.',
      'brand_mapped_to_openclaw',
      409,
    )
  }
  await prisma.brand.delete({ where: { id: existing.id } })
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
}

const IDENTITY_EVIDENCE_MIN = 8
const IDENTITY_EVIDENCE_MAX = 500

export interface IdentityVerificationInput {
  identityVerified?: unknown
  verificationEvidence?: unknown
}

/**
 * Server-side gate for owner-confirmed account brand assignment. The owner must
 * explicitly acknowledge identity verification and supply human-readable
 * evidence; both are persisted in BrandAssignmentAudit with the owner snapshot.
 */
export function requireIdentityVerification(input: IdentityVerificationInput): string {
  if (input.identityVerified !== true) {
    throw new BrandManagementError(
      'Confirm that the account’s provider identity was verified before assigning a brand.',
      'identity_verification_required',
      400,
    )
  }
  if (typeof input.verificationEvidence !== 'string') {
    throw new BrandManagementError(
      `Provide verification evidence (at least ${IDENTITY_EVIDENCE_MIN} characters) describing how the account identity was confirmed.`,
      'verification_evidence_required',
      400,
    )
  }
  const evidence = input.verificationEvidence.trim()
  if (evidence.length < IDENTITY_EVIDENCE_MIN) {
    throw new BrandManagementError(
      `Provide verification evidence (at least ${IDENTITY_EVIDENCE_MIN} characters) describing how the account identity was confirmed.`,
      'verification_evidence_required',
      400,
    )
  }
  if (evidence.length > IDENTITY_EVIDENCE_MAX) {
    throw new BrandManagementError(
      `Verification evidence must be at most ${IDENTITY_EVIDENCE_MAX} characters.`,
      'verification_evidence_invalid',
      400,
    )
  }
  return evidence
}

export interface BrandAssignmentAuditSummary {
  id: string
  action: string
  brandId: string | null
  brandKey: string
  verifiedAt: string
}

export function auditSnapshotData(input: {
  ownerId: string
  ownerEmail?: string | null
  account: { id: string; name: string; platform: string; externalId: string; brandId: string | null }
  action: 'ASSIGN' | 'UNASSIGN'
  brand: { id: string; key: string } | null
  openclawBrandKeys: string[]
  verificationEvidence: string
  source: string
}) {
  return {
    ownerId: input.ownerId,
    accountId: input.account.id,
    accountName: input.account.name,
    platform: String(input.account.platform),
    externalId: input.account.externalId,
    action: input.action,
    previousBrandId: input.account.brandId ?? null,
    brandId: input.brand?.id ?? null,
    brandKey: input.brand?.key ?? 'unclassified',
    openclawBrandKeys: input.openclawBrandKeys,
    identityVerified: true,
    // Suggestion approvals are owner-reviewed suggestion evidence, not a
    // free-text identity-verification statement; keep the method faithful.
    verificationMethod: input.source === 'brand_suggestion_review' ? 'owner_suggestion_review' : 'owner_identity_verification',
    verificationEvidence: input.verificationEvidence,
    verifiedByUserId: input.ownerId,
    verifiedByEmail: input.ownerEmail ?? '',
    source: input.source,
  }
}

export async function assignAccountBrandForOwner(input: BrandMutationInput & IdentityVerificationInput & {
  accountId: string
  brandId: string | null
}): Promise<{
  accountId: string
  brandId: string | null
  brand: { id: string; key: string; name: string } | null
  openclawBrandKeys: string[]
  audit: BrandAssignmentAuditSummary | null
}> {
  const account = await prisma.socialAccount.findFirst({
    where: { id: input.accountId, userId: input.ownerId },
    select: { id: true, name: true, platform: true, externalId: true, brandId: true },
  })
  if (!account) throw new BrandManagementError('Account not found.', 'account_not_found', 404)

  let targetBrand: { id: string; key: string; name: string; isArchived?: boolean } | null = null
  if (input.brandId) {
    targetBrand = await prisma.brand.findFirst({
      where: { id: input.brandId, ownerId: input.ownerId },
      select: { id: true, key: true, name: true, isArchived: true },
    })
    if (!targetBrand) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
    if (targetBrand.isArchived) {
      throw new BrandManagementError('This brand is archived. Reactivate it before assigning accounts.', 'brand_archived', 409)
    }
  }

  const internalBrands = input.internalBrands ?? parseInternalBrands()
  const lockedKeys = openClawKeysForAccount(input.ownerEmail, account, internalBrands)
  if (lockedKeys.length > 0 && targetBrand && !lockedKeys.includes(targetBrand.key)) {
    throw new BrandManagementError(
      `Account is mapped to OpenClaw brand key(s) ${lockedKeys.join(', ')}; moving it to a different brand is blocked to preserve authorization mappings.`,
      'openclaw_mapping_locked',
      409,
    )
  }

  // Validate the server-persisted identity evidence before any write occurs.
  const verificationEvidence = requireIdentityVerification(input)

  const targetBrandId = targetBrand?.id ?? null
  const action: 'ASSIGN' | 'UNASSIGN' = targetBrand ? 'ASSIGN' : 'UNASSIGN'
  let audit: BrandAssignmentAuditSummary | null = null

  await prisma.$transaction(async (tx) => {
    await tx.socialAccount.update({
      where: { id: account.id },
      data: { brandId: targetBrandId },
    })
    await tx.accountInventory.updateMany({
      where: { ownerId: input.ownerId, postifyAccountId: account.id },
      data: { brandId: targetBrandId },
    })
    if (account.brandId !== targetBrandId) {
      const row = await tx.brandAssignmentAudit.create({
        data: auditSnapshotData({
          ownerId: input.ownerId,
          ownerEmail: input.ownerEmail,
          account,
          action,
          brand: targetBrand,
          openclawBrandKeys: lockedKeys,
          verificationEvidence,
          source: 'unassigned_admin',
        }),
        select: { id: true, action: true, brandId: true, brandKey: true, verifiedAt: true },
      })
      audit = { ...row, verifiedAt: row.verifiedAt.toISOString() }
    }
  })
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return {
    accountId: account.id,
    brandId: targetBrandId,
    brand: targetBrand,
    openclawBrandKeys: lockedKeys,
    audit,
  }
}

export interface BulkAssignResult {
  updatedAccounts: Array<{ accountId: string; brandId: string | null; brandName: string | null }>
  updatedInventory: Array<{ inventoryId: string; brandId: string | null; brandName: string | null }>
  skipped: Array<{ id: string; kind: 'account' | 'inventory'; code: string; reason: string }>
  brand: { id: string; key: string; name: string } | null
  auditEventIds: string[]
}

/**
 * Bulk analytics-only brand assignment for connected accounts and/or
 * inventory records. OpenClaw-mapped accounts remain locked to their
 * configured brand keys; invalid/foreign ids are skipped without leaking
 * other owners' records. Cache invalidation happens once after all updates.
 */
export async function assignAccountsBrandForOwner(input: BrandMutationInput & IdentityVerificationInput & {
  accountIds?: unknown
  inventoryIds?: unknown
  brandId: string | null
  assignmentSource?: string
}): Promise<BulkAssignResult> {
  const normalizeIds = (value: unknown): string[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new BrandManagementError('accountIds/inventoryIds must be arrays.', 'invalid_ids', 400)
    if (value.length > 1000) throw new BrandManagementError('At most 1000 records can be updated per bulk request.', 'bulk_limit_exceeded', 400)
    return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim()))]
  }
  const accountIds = normalizeIds(input.accountIds)
  const inventoryIds = normalizeIds(input.inventoryIds)
  if (accountIds.length === 0 && inventoryIds.length === 0) {
    throw new BrandManagementError('Select at least one account or inventory record to assign.', 'no_targets', 400)
  }
  let targetBrand: { id: string; key: string; name: string; isArchived?: boolean } | null = null
  if (input.brandId && !input.brandId.startsWith('default:')) {
    targetBrand = await prisma.brand.findFirst({
      where: { id: input.brandId, ownerId: input.ownerId },
      select: { id: true, key: true, name: true, isArchived: true },
    })
    if (!targetBrand) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
    if (targetBrand.isArchived) {
      throw new BrandManagementError('This brand is archived. Reactivate it before assigning accounts.', 'brand_archived', 409)
    }
  }
  const internalBrands = input.internalBrands ?? parseInternalBrands()
  const skipped: BulkAssignResult['skipped'] = []
  const updatedAccounts: BulkAssignResult['updatedAccounts'] = []
  const updatedInventory: BulkAssignResult['updatedInventory'] = []
  const auditEventIds: string[] = []
  let changed = false
  const targetBrandId = targetBrand?.id ?? null
  const targetName = targetBrand?.name ?? null
  const action: 'ASSIGN' | 'UNASSIGN' = targetBrand ? 'ASSIGN' : 'UNASSIGN'

  // Resolve inventory rows first so any connected account (directly selected or
  // linked through an inventory record) passes the same identity-verification
  // gate before ANY write occurs.
  const inventoryToLink: string[] = []
  const inventoryRows = inventoryIds.length > 0
    ? await prisma.accountInventory.findMany({
        where: { ownerId: input.ownerId, id: { in: inventoryIds } },
        select: { id: true, postifyAccountId: true, brandId: true },
      })
    : []
  const inventoryFound = new Map(inventoryRows.map(row => [row.id, row]))
  const involvesConnectedAccounts = accountIds.length > 0 || inventoryRows.some(row => Boolean(row.postifyAccountId))
  const verificationEvidence = involvesConnectedAccounts ? requireIdentityVerification(input) : ''
  const auditSource = input.assignmentSource ?? 'bulk_assignment'

  for (const id of inventoryIds) {
    const row = inventoryFound.get(id)
    if (!row) {
      skipped.push({ id, kind: 'inventory', code: 'inventory_not_found', reason: 'Inventory record not found.' })
      continue
    }
    if (row.postifyAccountId) {
      inventoryToLink.push(row.postifyAccountId)
      continue
    }
    if (row.brandId === targetBrandId) {
      updatedInventory.push({ inventoryId: row.id, brandId: targetBrandId, brandName: targetName })
      continue
    }
    await prisma.accountInventory.update({ where: { id: row.id }, data: { brandId: targetBrandId } })
    updatedInventory.push({ inventoryId: row.id, brandId: targetBrandId, brandName: targetName })
    changed = true
  }

  const targetAccountIds = [...new Set([...accountIds, ...inventoryToLink])]
  if (targetAccountIds.length > 0) {
    const accounts = await prisma.socialAccount.findMany({
      where: { userId: input.ownerId, id: { in: targetAccountIds } },
      select: { id: true, name: true, platform: true, externalId: true, brandId: true },
    })
    const byId = new Map(accounts.map(account => [account.id, account]))
    for (const accountId of targetAccountIds) {
      const account = byId.get(accountId)
      if (!account) {
        skipped.push({ id: accountId, kind: 'account', code: 'account_not_found', reason: 'Account not found.' })
        continue
      }
      const lockedKeys = openClawKeysForAccount(input.ownerEmail, account, internalBrands)
      if (lockedKeys.length > 0 && targetBrand && !lockedKeys.includes(targetBrand.key)) {
        skipped.push({
          id: accountId,
          kind: 'account',
          code: 'openclaw_mapping_locked',
          reason: `Account is mapped to OpenClaw brand key(s) ${lockedKeys.join(', ')}; moving it to a different brand is blocked to preserve authorization mappings.`,
        })
        continue
      }
      if (account.brandId === targetBrandId) {
        updatedAccounts.push({ accountId, brandId: targetBrandId, brandName: targetName })
        continue
      }
      await prisma.$transaction(async (tx) => {
        await tx.socialAccount.update({ where: { id: accountId }, data: { brandId: targetBrandId } })
        await tx.accountInventory.updateMany({
          where: { ownerId: input.ownerId, postifyAccountId: accountId },
          data: { brandId: targetBrandId },
        })
        const auditRow = await tx.brandAssignmentAudit.create({
          data: auditSnapshotData({
            ownerId: input.ownerId,
            ownerEmail: input.ownerEmail,
            account,
            action,
            brand: targetBrand,
            openclawBrandKeys: lockedKeys,
            verificationEvidence,
            source: auditSource,
          }),
          select: { id: true },
        })
        auditEventIds.push(auditRow.id)
      })
      updatedAccounts.push({ accountId, brandId: targetBrandId, brandName: targetName })
      changed = true
    }
  }
  if (changed) await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return { updatedAccounts, updatedInventory, skipped, brand: targetBrand, auditEventIds }
}

/**
 * Owner-scoped, read-only view of persisted account brand assignment audits.
 * Never returns OAuth credentials or other owners' records.
 */
export async function listBrandAssignmentAuditsForOwner(input: {
  ownerId: string
  accountId?: string | null
  brandId?: string | null
  limit?: number
}) {
  const limit = Math.min(Math.max(Number.isFinite(input.limit) ? Math.floor(input.limit as number) : 25, 1), 100)
  const where: Prisma.BrandAssignmentAuditWhereInput = {
    ownerId: input.ownerId,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.brandId ? { brandId: input.brandId } : {}),
  }
  const [events, total] = await Promise.all([
    prisma.brandAssignmentAudit.findMany({
      where,
      orderBy: [{ verifiedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true, accountId: true, accountName: true, platform: true, externalId: true,
        action: true, previousBrandId: true, brandId: true, brandKey: true,
        openclawBrandKeys: true, identityVerified: true, verificationMethod: true,
        verificationEvidence: true, verifiedByUserId: true, verifiedByEmail: true,
        source: true, verifiedAt: true, createdAt: true,
      },
    }),
    prisma.brandAssignmentAudit.count({ where }),
  ])
  return { events, total, limit }
}
