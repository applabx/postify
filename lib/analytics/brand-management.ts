import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { invalidateAnalyticsCache } from './cache'
import {
  BRAND_KEY_PATTERN,
  openClawKeysForAccount,
  openClawMappingByAccount,
  parseInternalBrands,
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
}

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
  return {
    brands: brands.map(brand => ({
      id: brand.id,
      key: brand.key,
      name: brand.name,
      isActive: brand.isActive,
      accountCount: brand._count.accounts,
      openclawBrand: ownerOpenClawKeys.has(brand.key),
    })),
    accounts: accounts.map(account => {
      const openclawKeys = openclawByAccount.get(account.id) ?? []
      return {
        id: account.id,
        platform: account.platform,
        accountType: account.accountType,
        name: account.name,
        handle: account.handle,
        externalId: account.externalId,
        brandId: account.brandId,
        isActive: account.isActive,
        openclawBrandKeys: openclawKeys,
        assignmentLocked: openclawKeys.length > 0,
      }
    }),
    openclawBrandKeys: [...ownerOpenClawKeys].sort(),
  }
}

export async function createBrandForOwner(input: BrandMutationInput & {
  name: unknown
  key?: unknown
}): Promise<OwnedBrand & { accountCount: number; openclawBrand: boolean }> {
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
    key = base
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
      data: { key, name, ownerId: input.ownerId },
      select: { id: true, key: true, name: true, isActive: true },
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

export async function updateBrandForOwner(input: BrandMutationInput & {
  brandId: string
  name?: unknown
  isActive?: unknown
  key?: unknown
}): Promise<OwnedBrand> {
  const existing = await prisma.brand.findFirst({
    where: { id: input.brandId, ownerId: input.ownerId },
    select: { id: true, key: true, name: true, isActive: true },
  })
  if (!existing) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
  if (typeof input.key === 'string' && input.key.trim().toLowerCase() !== existing.key) {
    throw new BrandManagementError('Brand key is immutable; create a new brand instead.', 'brand_key_immutable', 400)
  }
  const data: { name?: string; isActive?: boolean } = {}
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
  if (Object.keys(data).length === 0) {
    throw new BrandManagementError('No supported fields to update.', 'no_updates', 400)
  }
  const updated = await prisma.brand.update({
    where: { id: existing.id },
    data,
    select: { id: true, key: true, name: true, isActive: true },
  })
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return updated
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

export async function assignAccountBrandForOwner(input: BrandMutationInput & {
  accountId: string
  brandId: string | null
}): Promise<{
  accountId: string
  brandId: string | null
  brand: { id: string; key: string; name: string } | null
  openclawBrandKeys: string[]
}> {
  const account = await prisma.socialAccount.findFirst({
    where: { id: input.accountId, userId: input.ownerId },
    select: { id: true, externalId: true, brandId: true },
  })
  if (!account) throw new BrandManagementError('Account not found.', 'account_not_found', 404)

  let targetBrand: { id: string; key: string; name: string } | null = null
  if (input.brandId) {
    targetBrand = await prisma.brand.findFirst({
      where: { id: input.brandId, ownerId: input.ownerId },
      select: { id: true, key: true, name: true },
    })
    if (!targetBrand) throw new BrandManagementError('Brand not found.', 'brand_not_found', 404)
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

  await prisma.socialAccount.update({
    where: { id: account.id },
    data: { brandId: targetBrand ? targetBrand.id : null },
  })
  await invalidateAnalyticsCache(input.ownerId).catch(() => {})
  return {
    accountId: account.id,
    brandId: targetBrand?.id ?? null,
    brand: targetBrand,
    openclawBrandKeys: lockedKeys,
  }
}
