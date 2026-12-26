import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-brands-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('brand management enforces ownership, stable keys, OpenClaw mapping locks and account assignment safety', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    BrandManagementError,
    assignAccountBrandForOwner,
    createBrandForOwner,
    deleteBrandForOwner,
    listBrandsForOwner,
    updateBrandForOwner,
  } = await import('../lib/analytics/brand-management')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `brand-owner-${suffix}@test.invalid`
  const otherEmail = `brand-other-${suffix}@test.invalid`
  const owner = await prisma.user.create({
    data: { email: ownerEmail, name: 'Brand Owner', emailVerified: new Date() },
  })
  const other = await prisma.user.create({
    data: { email: otherEmail, name: 'Other Owner', emailVerified: new Date() },
  })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const brand = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'Alpha Brand', key: `alpha-${suffix}`,
      internalBrands: {},
    })
    assert.equal(brand.key, `alpha-${suffix}`)
    assert.equal(brand.accountCount, 0)

    // Duplicate key is rejected; omitted key derives a unique slug suffix.
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Dup', key: brand.key, internalBrands: {} }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 409 && error.code === 'brand_key_exists',
    )
    const derived1 = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Same Name', internalBrands: {} })
    const derived2 = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Same Name', internalBrands: {} })
    assert.notEqual(derived1.key, derived2.key)
    assert.match(derived2.key, /-2$/)

    // Reserved key from another owner's internal config is rejected.
    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      'reserved-key': { ownerEmail: otherEmail, accounts: [] },
      'openclaw-brand': {
        ownerEmail,
        platforms: ['linkedin'],
        accounts: [{ postifyAccountId: '__MAPPED_ACCOUNT__', providerAccountId: 'ext-mapped' }],
      },
    })
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Reserved', key: 'reserved-key' }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 409 && error.code === 'brand_key_reserved',
    )

    const account = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: 'ext-1',
        name: 'Owned LinkedIn', accessToken: 'token', isActive: true,
      },
    })
    const mappedAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: 'ext-mapped',
        name: 'OpenClaw LinkedIn', accessToken: 'token', isActive: true,
      },
    })
    const otherAccount = await prisma.socialAccount.create({
      data: {
        userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: 'ext-other',
        name: 'Other LinkedIn', accessToken: 'token', isActive: true,
      },
    })
    const otherBrand = await createBrandForOwner({
      ownerId: other.id, ownerEmail: otherEmail, name: 'Other Brand', key: `other-${suffix}`,
      internalBrands: {},
    })
    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      'reserved-key': { ownerEmail: otherEmail, accounts: [] },
      'openclaw-brand': {
        ownerEmail,
        platforms: ['linkedin'],
        accounts: [{ postifyAccountId: mappedAccount.id, providerAccountId: mappedAccount.externalId }],
      },
    })

    // List is strictly owner-scoped and surfaces OpenClaw locks without secrets.
    const listed = await listBrandsForOwner(owner.id, ownerEmail)
    assert.ok(listed.brands.every(item => [brand.id, derived1.id, derived2.id].includes(item.id)))
    assert.equal(listed.brands.some(item => item.id === otherBrand.id), false)
    assert.equal(listed.accounts.length, 2)
    assert.equal(listed.accounts.find(item => item.id === otherAccount.id), undefined)
    const mapped = listed.accounts.find(item => item.id === mappedAccount.id)
    assert.deepEqual(mapped?.openclawBrandKeys, ['openclaw-brand'])
    assert.equal(mapped?.assignmentLocked, true)
    assert.equal(listed.accounts.find(item => item.id === account.id)?.assignmentLocked, false)
    const serialized = JSON.stringify(listed)
    assert.ok(!serialized.includes('"token"'), 'no tokens are exposed')

    // Key is immutable; rename and ownership checks work.
    await assert.rejects(
      () => updateBrandForOwner({
        ownerId: owner.id, ownerEmail, brandId: brand.id, key: 'different-key',
      }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 400 && error.code === 'brand_key_immutable',
    )
    const renamed = await updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: brand.id, name: 'Alpha Renamed' })
    assert.equal(renamed.name, 'Alpha Renamed')
    await assert.rejects(
      () => updateBrandForOwner({ ownerId: other.id, ownerEmail: otherEmail, brandId: brand.id, name: 'Stolen' }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 404,
    )

    // Assign owned account to owned brand, reject cross-owner targets.
    const verification = {
      identityVerified: true,
      verificationEvidence: 'Verified provider profile URL and organization ID against the owner account.',
    }
    const assigned = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: account.id, brandId: brand.id, internalBrands: {}, ...verification,
    })
    assert.equal(assigned.brandId, brand.id)
    assert.equal(assigned.audit?.brandKey, brand.key)
    assert.equal((await prisma.socialAccount.findUnique({ where: { id: account.id } }))?.brandId, brand.id)
    await assert.rejects(
      () => assignAccountBrandForOwner({
        ownerId: owner.id, ownerEmail, accountId: account.id, brandId: otherBrand.id, internalBrands: {}, ...verification,
      }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 404 && error.code === 'brand_not_found',
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({
        ownerId: owner.id, ownerEmail, accountId: otherAccount.id, brandId: brand.id, internalBrands: {}, ...verification,
      }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 404 && error.code === 'account_not_found',
    )
    assert.equal((await prisma.socialAccount.findUnique({ where: { id: otherAccount.id } }))?.brandId, null)

    // Unassigning removes analytics grouping only.
    const unassigned = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: account.id, brandId: null, internalBrands: {}, ...verification,
    })
    assert.equal(unassigned.brandId, null)
    assert.equal(unassigned.audit?.action, 'UNASSIGN')
    assert.equal((await prisma.socialAccount.findUnique({ where: { id: account.id } }))?.brandId, null)

    // OpenClaw-mapped accounts cannot move to a different brand key.
    const internalBrands = {
      'openclaw-brand': {
        ownerEmail,
        accounts: [{ postifyAccountId: mappedAccount.id, providerAccountId: mappedAccount.externalId }],
      },
    }
    await assert.rejects(
      () => assignAccountBrandForOwner({
        ownerId: owner.id, ownerEmail, accountId: mappedAccount.id, brandId: brand.id, internalBrands, ...verification,
      }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 409 && error.code === 'openclaw_mapping_locked',
    )
    const matchingBrand = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'OpenClaw Brand', key: 'openclaw-brand', internalBrands,
    })
    const mappedAssign = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: mappedAccount.id, brandId: matchingBrand.id, internalBrands, ...verification,
    })
    assert.equal(mappedAssign.brandId, matchingBrand.id)
    assert.deepEqual(mappedAssign.openclawBrandKeys, ['openclaw-brand'])

    // Deleting an OpenClaw-mapped brand is blocked; normal brand deletion works.
    await assert.rejects(
      () => deleteBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: matchingBrand.id, internalBrands }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 409 && error.code === 'brand_mapped_to_openclaw',
    )
    await deleteBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: derived1.id, internalBrands })
    assert.equal(await prisma.brand.findUnique({ where: { id: derived1.id } }), null)
    await assert.rejects(
      () => deleteBrandForOwner({ ownerId: other.id, ownerEmail: otherEmail, brandId: brand.id, internalBrands: {} }),
      (error: unknown) => error instanceof BrandManagementError && error.status === 404,
    )
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
