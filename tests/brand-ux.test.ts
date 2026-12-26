import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'brand-ux-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('brand portfolio projection is owner-scoped and derives status from real records', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    archivedBrandAccountIds,
    loadBrandPortfolio,
    resolveBrandAccountScope,
  } = await import('../lib/brand-portfolio')
  const {
    assignAccountBrandForOwner,
    createBrandForOwner,
    updateBrandForOwner,
  } = await import('../lib/analytics/brand-management')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `ux-owner-${suffix}@test.invalid`
  const otherEmail = `ux-other-${suffix}@test.invalid`
  const ocKey = `oc-brand-${suffix}`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'UX Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: otherEmail, name: 'UX Other', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const explicitBrand = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'Explicit Brand', key: `explicit-${suffix}`,
      website: 'https://explicit.example.com', logoUrl: '/brand-logos/9cv9.png',
      brandVoice: 'Practical and calm.', defaultHashtags: ['alpha', '#Beta', 'ALPHA'],
      internalBrands: {},
    })
    assert.deepEqual(explicitBrand.defaultHashtags, ['#alpha', '#Beta'])
    const otherBrand = await createBrandForOwner({
      ownerId: other.id, ownerEmail: otherEmail, name: 'Other Brand', key: `other-${suffix}`,
      internalBrands: {},
    })

    const explicitAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `li-${suffix}`,
        name: 'Explicit LinkedIn', accessToken: 'token-a', isActive: true, brandId: explicitBrand.id,
      },
    })
    const mappedAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `oc-${suffix}`,
        name: 'OpenClaw LinkedIn', accessToken: 'token-b', isActive: true,
      },
    })
    const expiredAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: `fb-${suffix}`,
        name: 'Expired Facebook', accessToken: 'token-c', isActive: true,
        tokenExpiry: new Date(Date.now() - 86_400_000),
      },
    })
    const unassignedAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `tw-${suffix}`,
        name: 'Personal X', accessToken: 'token-d', isActive: true,
      },
    })
    const otherAccount = await prisma.socialAccount.create({
      data: {
        userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `other-${suffix}`,
        name: 'Other LinkedIn', accessToken: 'token-e', isActive: true, brandId: otherBrand.id,
      },
    })

    await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, brandId: explicitBrand.id, platform: 'THREADS', accountType: 'PERSONAL',
        displayName: 'Explicit Threads candidate', handle: '@explicit', dedupeKey: `cand-${suffix}`,
        connectionStatus: 'owner_action', blockerMessage: 'Accept the tester invite first.',
      },
    })
    await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE',
        displayName: 'Mapped LinkedIn inventory', postifyAccountId: mappedAccount.id,
        dedupeKey: `linked-${suffix}`,
      },
    })

    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      [ocKey]: {
        ownerEmail,
        accounts: [{ postifyAccountId: mappedAccount.id, providerAccountId: mappedAccount.externalId }],
      },
    })

    const before = await loadBrandPortfolio(owner)
    assert.deepEqual(before.accounts.map(account => account.id).sort(), [
      explicitAccount.id, mappedAccount.id, expiredAccount.id, unassignedAccount.id,
    ].sort())
    assert.ok(before.brands.every(brand => brand.ownerId === owner.id))
    assert.equal(before.brands.some(brand => brand.id === otherBrand.id), false)
    assert.equal(JSON.stringify(before).includes('token-a'), false, 'no access tokens are exposed')

    const mappedBefore = before.accounts.find(account => account.id === mappedAccount.id)
    assert.equal(mappedBefore?.brandKey, ocKey)
    assert.equal(mappedBefore?.brandSource, 'openclaw')
    assert.equal(mappedBefore?.assignmentLocked, true)
    assert.equal(mappedBefore?.status, 'awaiting_live')
    assert.equal(mappedBefore?.operational, false)
    assert.equal(mappedBefore?.brandId, null, 'backfill never rewrites SocialAccount.brandId for OpenClaw accounts')

    const explicitBefore = before.accounts.find(account => account.id === explicitAccount.id)
    assert.equal(explicitBefore?.brandKey, explicitBrand.key)
    assert.equal(explicitBefore?.status, 'awaiting_live')
    assert.equal(before.accounts.find(account => account.id === expiredAccount.id)?.status, 'expired')
    const unassignedBefore = before.accounts.find(account => account.id === unassignedAccount.id)
    assert.equal(unassignedBefore?.brandKey, null)
    assert.equal(unassignedBefore?.status, 'connected')
    assert.equal(before.unassignedCount, 2, 'expired unmapped account and personal account are unassigned')
    assert.equal(before.summary.unassignedAccounts, 2)

    // Unlinked inventory rows become onboarding candidates; linked rows do not.
    const candidate = before.candidates.find(item => item.displayName === 'Explicit Threads candidate')
    assert.equal(candidate?.connectionStatus, 'owner_action')
    assert.equal(candidate?.brandKey, explicitBrand.key)
    assert.equal(before.candidates.some(item => item.displayName === 'Mapped LinkedIn inventory'), false)

    const ocBrand = before.brands.find(brand => brand.key === ocKey)
    assert.ok(ocBrand, 'effective OpenClaw brand appears in the portfolio')
    assert.equal(ocBrand?.openclawBrand, true)
    assert.equal(ocBrand?.awaitingLiveAcceptance, 1)
    assert.equal(ocBrand?.operationalDestinations, 0)
    const explicitPortfolio = before.brands.find(brand => brand.id === explicitBrand.id)
    assert.equal(explicitPortfolio?.attentionCount, 1, 'owner_action candidate counts as needs attention')
    assert.equal(explicitPortfolio?.website, 'https://explicit.example.com')
    assert.equal(explicitPortfolio?.logoUrl, '/brand-logos/9cv9.png')

    // Scope resolution works by key and id, and never crosses owners.
    const scopeByKey = await resolveBrandAccountScope(owner, ocKey)
    assert.deepEqual(scopeByKey?.accountIds, [mappedAccount.id])
    const scopeByExplicitKey = await resolveBrandAccountScope(owner, explicitBrand.key)
    assert.deepEqual(scopeByExplicitKey?.accountIds, [explicitAccount.id])
    const scopeById = await resolveBrandAccountScope(owner, explicitBrand.id)
    assert.equal(scopeById?.brandKey, explicitBrand.key)
    assert.equal(await resolveBrandAccountScope(owner, otherBrand.id), null)
    assert.equal(await resolveBrandAccountScope(other, explicitBrand.id), null)
    assert.equal(await resolveBrandAccountScope(owner, 'does-not-exist'), null)

    // Successful publication makes the OpenClaw destination operational.
    const publishedPost = await prisma.post.create({
      data: {
        userId: owner.id, text: 'Historic accepted publication', mediaUrls: [], mediaTypes: [],
        status: 'PUBLISHED', publishedAt: new Date(),
        targets: {
          create: [{ socialAccountId: mappedAccount.id, status: 'SUCCESS', publishedAt: new Date() }],
        },
      },
    })
    const pendingPost = await prisma.post.create({
      data: {
        userId: owner.id, text: 'Pending publication', mediaUrls: [], mediaTypes: [],
        status: 'SCHEDULED', scheduledAt: new Date(Date.now() + 3_600_000),
        targets: {
          create: [
            { socialAccountId: mappedAccount.id, status: 'PENDING' },
            { socialAccountId: explicitAccount.id, status: 'PENDING' },
          ],
        },
      },
    })
    try {
      const afterPublish = await loadBrandPortfolio(owner)
      const mappedAfter = afterPublish.accounts.find(account => account.id === mappedAccount.id)
      assert.equal(mappedAfter?.status, 'operational')
      assert.equal(mappedAfter?.operational, true)
      assert.equal(mappedAfter?.successfulPublications, 1)
      const ocAfter = afterPublish.brands.find(brand => brand.key === ocKey)
      assert.equal(ocAfter?.operationalDestinations, 1)
      assert.equal(ocAfter?.awaitingLiveAcceptance, 0)
      assert.equal(ocAfter?.pendingPublications, 1)
      assert.equal(afterPublish.brands.find(brand => brand.id === explicitBrand.id)?.pendingPublications, 1)
      assert.equal(afterPublish.summary.operationalDestinations, 1)
      assert.equal(afterPublish.summary.pendingPublications, 1)
    } finally {
      await prisma.post.deleteMany({ where: { id: { in: [publishedPost.id, pendingPost.id] } } })
    }

    // Archived brands hide accounts from nothing destructive; accounts stay
    // connected and the archived guard reports their ids.
    const otherBrandAccountIdsBefore = await archivedBrandAccountIds(owner)
    assert.equal(otherBrandAccountIdsBefore.size, 0)
    const archived = await updateBrandForOwner({
      ownerId: owner.id, ownerEmail, brandId: explicitBrand.id, isArchived: true, internalBrands: {},
    })
    assert.equal(archived.isArchived, true)
    assert.ok(archived.archivedAt instanceof Date)
    const guarded = await archivedBrandAccountIds(owner)
    assert.equal(guarded.has(explicitAccount.id), true)
    assert.equal(guarded.has(mappedAccount.id), false)
    assert.equal(guarded.has(unassignedAccount.id), false)
    const archivedPortfolio = await loadBrandPortfolio(owner)
    assert.equal(archivedPortfolio.summary.archivedBrands, 1)
    assert.equal(archivedPortfolio.brands.find(brand => brand.id === explicitBrand.id)?.healthTone, 'muted')
    const reactivated = await updateBrandForOwner({
      ownerId: owner.id, ownerEmail, brandId: explicitBrand.id, isArchived: false, internalBrands: {},
    })
    assert.equal(reactivated.isArchived, false)
    assert.equal(reactivated.archivedAt, null)
    assert.equal((await archivedBrandAccountIds(owner)).size, 0)

    // Reassigning a free account moves grouping only and keeps OpenClaw locks.
    const verifyInput = {
      identityVerified: true,
      verificationEvidence: 'Verified provider profile URL and Page ID for this owner account.',
    }
    await assert.rejects(
      () => assignAccountBrandForOwner({
        ownerId: owner.id, ownerEmail, accountId: mappedAccount.id, brandId: explicitBrand.id, ...verifyInput,
      }),
      /OpenClaw brand key/,
    )
    const reassigned = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: expiredAccount.id, brandId: explicitBrand.id,
      internalBrands: { [ocKey]: { ownerEmail, accounts: [] } }, ...verifyInput,
    })
    assert.equal(reassigned.brandId, explicitBrand.id)
    await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: expiredAccount.id, brandId: null,
      internalBrands: { [ocKey]: { ownerEmail, accounts: [] } }, ...verifyInput,
    })
    assert.equal(otherAccount.id.length > 0, true)
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
  }
})

test('validatePostBrandScope rejects cross-brand and archived publishing', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { loadBrandPortfolio, validatePostBrandScope } = await import('../lib/brand-portfolio')
  const { createBrandForOwner, updateBrandForOwner } = await import('../lib/analytics/brand-management')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `scope-owner-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Scope Owner', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const alpha = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Alpha', key: `alpha-${suffix}`, internalBrands: {} })
    const beta = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Beta', key: `beta-${suffix}`, internalBrands: {} })
    const alphaAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `alpha-${suffix}`,
        name: 'Alpha Page', accessToken: 'token', isActive: true, brandId: alpha.id,
      },
    })
    const betaAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `beta-${suffix}`,
        name: 'Beta Page', accessToken: 'token', isActive: true, brandId: beta.id,
      },
    })
    const unassignedAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `free-${suffix}`,
        name: 'Personal X', accessToken: 'token', isActive: true,
      },
    })
    process.env.POSTIFY_INTERNAL_BRANDS = '{}'
    const portfolio = await loadBrandPortfolio(owner)

    // Create: brand workspace with its own destination is accepted.
    const ok = validatePostBrandScope({ portfolio, requestedBrand: alpha.key, targetAccountIds: [alphaAccount.id] })
    assert.equal(ok.ok, true)
    if (ok.ok) assert.equal(ok.brandKey, alpha.key)
    const okById = validatePostBrandScope({ portfolio, requestedBrand: alpha.id, targetAccountIds: [alphaAccount.id] })
    assert.equal(okById.ok, true)

    // Create: mismatched destination is rejected (cross-brand and All Brands).
    const cross = validatePostBrandScope({ portfolio, requestedBrand: alpha.key, targetAccountIds: [betaAccount.id] })
    assert.equal(cross.ok, false)
    if (!cross.ok) {
      assert.equal(cross.status, 403)
      assert.equal(cross.code, 'cross_brand_destination')
      assert.equal(cross.accountId, betaAccount.id)
      assert.match(cross.error, /Beta Page/)
    }
    const mixed = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [alphaAccount.id, betaAccount.id],
    })
    assert.equal(mixed.ok, false)
    if (!mixed.ok) assert.equal(mixed.code, 'cross_brand_destination')
    const unassignedWithBrand = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [unassignedAccount.id],
    })
    assert.equal(unassignedWithBrand.ok, false)
    if (!unassignedWithBrand.ok) assert.equal(unassignedWithBrand.status, 403)

    // Create: brand-mapped destination without explicit brand is rejected.
    const missingBrand = validatePostBrandScope({ portfolio, targetAccountIds: [alphaAccount.id] })
    assert.equal(missingBrand.ok, false)
    if (!missingBrand.ok) {
      assert.equal(missingBrand.status, 400)
      assert.equal(missingBrand.code, 'brand_required')
    }
    const multipleMappedNoBrand = validatePostBrandScope({ portfolio, targetAccountIds: [alphaAccount.id, betaAccount.id] })
    assert.equal(multipleMappedNoBrand.ok, false)
    const allBrandsAll = validatePostBrandScope({ portfolio, requestedBrand: 'all', targetAccountIds: [alphaAccount.id] })
    assert.equal(allBrandsAll.ok, false)
    if (!allBrandsAll.ok) assert.equal(allBrandsAll.status, 404)

    // Create: legacy unassigned destination without a brand still works.
    const legacy = validatePostBrandScope({ portfolio, targetAccountIds: [unassignedAccount.id] })
    assert.equal(legacy.ok, true)
    if (legacy.ok) assert.equal(legacy.brandKey, null)

    // Unknown/foreign account id is rejected.
    const missingAccount = validatePostBrandScope({ portfolio, requestedBrand: alpha.key, targetAccountIds: ['nope'] })
    assert.equal(missingAccount.ok, false)
    if (!missingAccount.ok) assert.equal(missingAccount.code, 'account_not_found')

    // Archived brand blocks new publications and edits.
    await updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: beta.id, isArchived: true, internalBrands: {} })
    const archivedPortfolio = await loadBrandPortfolio(owner)
    const archivedCreate = validatePostBrandScope({
      portfolio: archivedPortfolio, requestedBrand: beta.key, targetAccountIds: [betaAccount.id],
    })
    assert.equal(archivedCreate.ok, false)
    if (!archivedCreate.ok) {
      assert.equal(archivedCreate.status, 409)
      assert.equal(archivedCreate.code, 'brand_archived')
    }
    const archivedEdit = validatePostBrandScope({
      portfolio: archivedPortfolio, requestedBrand: beta.key, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [betaAccount.id],
    })
    assert.equal(archivedEdit.ok, false)
    if (!archivedEdit.ok) assert.equal(archivedEdit.code, 'brand_archived')

    // Create: brand-scoped drafts may have zero destinations and keep their brandKey.
    const emptyDraft = validatePostBrandScope({ portfolio, requestedBrand: alpha.key, targetAccountIds: [] })
    assert.equal(emptyDraft.ok, true)
    if (emptyDraft.ok) assert.equal(emptyDraft.brandKey, alpha.key)

    // Edit rules for posts pinned to a brandKey: targets must stay in that brand,
    // moving brand is rejected, and zero-destination drafts stay scoped.
    const pinnedEmptyEdit = validatePostBrandScope({
      portfolio, targetAccountIds: [], existingTargetAccountIds: [], existingBrandKey: alpha.key,
    })
    assert.equal(pinnedEmptyEdit.ok, true)
    if (pinnedEmptyEdit.ok) assert.equal(pinnedEmptyEdit.brandKey, alpha.key)
    const pinnedCrossTarget = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [], existingBrandKey: alpha.key,
    })
    assert.equal(pinnedCrossTarget.ok, false)
    if (!pinnedCrossTarget.ok) assert.equal(pinnedCrossTarget.code, 'cross_brand_destination')
    const pinnedMoveBrand = validatePostBrandScope({
      portfolio, requestedBrand: beta.key, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [], existingBrandKey: alpha.key,
    })
    assert.equal(pinnedMoveBrand.ok, false)
    if (!pinnedMoveBrand.ok) assert.equal(pinnedMoveBrand.status, 403)
    const pinnedUnassignedTarget = validatePostBrandScope({
      portfolio, targetAccountIds: [unassignedAccount.id], existingTargetAccountIds: [], existingBrandKey: alpha.key,
    })
    assert.equal(pinnedUnassignedTarget.ok, false)
    if (!pinnedUnassignedTarget.ok) assert.equal(pinnedUnassignedTarget.code, 'cross_brand_destination')
    const pinnedArchivedEdit = validatePostBrandScope({
      portfolio: archivedPortfolio, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [], existingBrandKey: beta.key,
    })
    assert.equal(pinnedArchivedEdit.ok, false)
    if (!pinnedArchivedEdit.ok) assert.equal(pinnedArchivedEdit.code, 'brand_archived')

    // Edit rules: cannot move a post to another brand, add another brand's
    // destination, add unassigned destinations, or edit legacy multi-brand posts.
    const moveBrand = validatePostBrandScope({
      portfolio, requestedBrand: beta.key, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [alphaAccount.id],
    })
    assert.equal(moveBrand.ok, false)
    if (!moveBrand.ok) {
      assert.equal(moveBrand.status, 403)
      assert.equal(moveBrand.code, 'cross_brand_destination')
    }
    const swapTarget = validatePostBrandScope({
      portfolio, targetAccountIds: [betaAccount.id], existingTargetAccountIds: [alphaAccount.id],
    })
    assert.equal(swapTarget.ok, false)
    if (!swapTarget.ok) assert.equal(swapTarget.code, 'cross_brand_destination')
    const addUnassigned = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [alphaAccount.id, unassignedAccount.id],
      existingTargetAccountIds: [alphaAccount.id],
    })
    assert.equal(addUnassigned.ok, false)
    if (!addUnassigned.ok) assert.equal(addUnassigned.code, 'cross_brand_destination')
    const sameBrandEdit = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [alphaAccount.id], existingTargetAccountIds: [alphaAccount.id],
    })
    assert.equal(sameBrandEdit.ok, true)
    const legacyMixed = validatePostBrandScope({
      portfolio, requestedBrand: alpha.key, targetAccountIds: [alphaAccount.id, unassignedAccount.id],
      existingTargetAccountIds: [alphaAccount.id, unassignedAccount.id],
    })
    assert.equal(legacyMixed.ok, false)
    if (!legacyMixed.ok) {
      assert.equal(legacyMixed.status, 409)
      assert.equal(legacyMixed.code, 'multi_brand_post')
    }
    const legacyMultiBrand = validatePostBrandScope({
      portfolio, targetAccountIds: [alphaAccount.id], existingTargetAccountIds: [alphaAccount.id, betaAccount.id],
    })
    assert.equal(legacyMultiBrand.ok, false)
    if (!legacyMultiBrand.ok) assert.equal(legacyMultiBrand.code, 'multi_brand_post')
    const legacyUnassignedAddsMapped = validatePostBrandScope({
      portfolio, targetAccountIds: [unassignedAccount.id, alphaAccount.id], existingTargetAccountIds: [unassignedAccount.id],
    })
    assert.equal(legacyUnassignedAddsMapped.ok, false)
    if (!legacyUnassignedAddsMapped.ok) assert.equal(legacyUnassignedAddsMapped.code, 'cross_brand_destination')
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.user.deleteMany({ where: { id: owner.id } })
  }
})

test('brand settings validation, favourites and ordering are strict and owner-scoped', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    BrandManagementError,
    createBrandForOwner,
    reorderBrandsForOwner,
    updateBrandForOwner,
  } = await import('../lib/analytics/brand-management')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `settings-owner-${suffix}@test.invalid`
  const otherEmail = `settings-other-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Settings Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: otherEmail, name: 'Settings Other', emailVerified: new Date() } })
  try {
    const expectBrandError = (code: string, status: number) => (error: unknown) =>
      error instanceof BrandManagementError && error.code === code && error.status === status

    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Logo', logoUrl: 'javascript:alert(1)', internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Logo', logoUrl: 'http://insecure.example.com/logo.png', internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Site', website: 'javascript:alert(1)', internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Feed', blogSource: 'http://example.com/feed', internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Colour', primaryColor: 'red', internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Bad Tag', defaultHashtags: ['<script>'], internalBrands: {} }),
      expectBrandError('invalid_brand_field', 400),
    )
    await assert.rejects(
      () => createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Reserved', key: 'all', internalBrands: {} }),
      expectBrandError('invalid_brand_key', 400),
    )

    const first = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'First Brand', key: `first-${suffix}`,
      logoUrl: '/brand-logos/urbancv.png', website: 'brand.example.com',
      blogSource: 'https://blog.example.com/feed/', primaryColor: '#2563EB',
      internalBrands: {},
    })
    assert.equal(first.primaryColor, '#2563eb')
    const second = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'Second Brand', key: `second-${suffix}`,
      logoUrl: 'https://cdn.example.com/logo.png', website: 'https://second.example.com',
      internalBrands: {},
    })
    const otherBrand = await createBrandForOwner({
      ownerId: other.id, ownerEmail: otherEmail, name: 'Other Brand', key: `other-${suffix}`, internalBrands: {},
    })

    // No-op updates are rejected instead of silently writing a default colour.
    await assert.rejects(
      () => updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: first.id, internalBrands: {} }),
      expectBrandError('no_updates', 400),
    )
    const favourited = await updateBrandForOwner({
      ownerId: owner.id, ownerEmail, brandId: first.id, isFavorite: true, internalBrands: {},
    })
    assert.equal(favourited.isFavorite, true)
    assert.equal(favourited.primaryColor, '#2563eb', 'existing colour is preserved when not updated')

    // Archiving sets archivedAt once; later edits of an archived brand keep it.
    const archivedFirst = await updateBrandForOwner({
      ownerId: owner.id, ownerEmail, brandId: first.id, isArchived: true, internalBrands: {},
    })
    assert.equal(archivedFirst.isArchived, true)
    assert.ok(archivedFirst.archivedAt)
    await new Promise(resolve => setTimeout(resolve, 15))
    const renamedArchived = await updateBrandForOwner({
      ownerId: owner.id, ownerEmail, brandId: first.id, name: 'First Brand Renamed', isArchived: true, internalBrands: {},
    })
    assert.equal(renamedArchived.name, 'First Brand Renamed')
    assert.equal(new Date(renamedArchived.archivedAt as Date).getTime(), new Date(archivedFirst.archivedAt as Date).getTime(), 'archivedAt is not reset while remaining archived')
    // Accounts cannot be assigned to an archived brand.
    const assignableAccount = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `assign-${suffix}`,
        name: 'Assignable X', accessToken: 'token', isActive: true,
      },
    })
    const { assignAccountBrandForOwner } = await import('../lib/analytics/brand-management')
    await assert.rejects(
      () => assignAccountBrandForOwner({
        ownerId: owner.id, ownerEmail, accountId: assignableAccount.id, brandId: first.id, internalBrands: {},
        identityVerified: true, verificationEvidence: 'Verified provider profile and Page ID before assignment.',
      }),
      expectBrandError('brand_archived', 409),
    )
    await updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: first.id, isArchived: false, internalBrands: {} })

    const ordered = await reorderBrandsForOwner({
      ownerId: owner.id, ownerEmail, brandIds: [second.id, first.id],
    })
    assert.deepEqual(ordered.brands.map(brand => brand.id), [second.id, first.id])
    assert.deepEqual(ordered.brands.map(brand => brand.sortOrder), [10, 20])
    await assert.rejects(
      () => reorderBrandsForOwner({ ownerId: owner.id, ownerEmail, brandIds: [first.id, first.id] }),
      expectBrandError('invalid_brand_order', 400),
    )
    await assert.rejects(
      () => reorderBrandsForOwner({ ownerId: owner.id, ownerEmail, brandIds: [otherBrand.id] }),
      expectBrandError('brand_not_found', 404),
    )
    await assert.rejects(
      () => reorderBrandsForOwner({ ownerId: owner.id, ownerEmail, brandIds: 'nope' }),
      expectBrandError('invalid_brand_order', 400),
    )
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
  }
})

test('backfill script is idempotent, preserves mappings and never auto-assigns unclassified accounts', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `backfill-owner-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Backfill Owner', emailVerified: new Date() } })
  try {
    const mapped = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `bf-oc-${suffix}`,
        name: '9cv9 LinkedIn', accessToken: 'token', isActive: true,
      },
    })
    const personal = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: `bf-personal-${suffix}`,
        name: 'Personal LinkedIn', accessToken: 'token', isActive: true,
      },
    })
    const inventory = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', displayName: '9cv9 LinkedIn inventory',
        postifyAccountId: mapped.id, dedupeKey: `bf-inventory-${suffix}`,
        connectionStatus: 'owner_action', blockerMessage: 'Stale connected-account blocker',
      },
    })
    // A pre-existing unlinked inventory row matching an AppLabx candidate must
    // be enriched instead of duplicated.
    const preexistingCandidate = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'THREADS', accountType: 'PERSONAL', displayName: 'AppLabx Threads legacy row',
        handle: '@applabx.official', dedupeKey: `legacy-threads-${suffix}`,
      },
    })

    const internalBrands = JSON.stringify({
      '9cv9': { ownerEmail, accounts: [{ postifyAccountId: mapped.id, providerAccountId: mapped.externalId }] },
      'applabx': { ownerEmail, accounts: [] },
    })
    const runBackfill = () => {
      const output = execFileSync(process.execPath, [path.join(process.cwd(), 'scripts/backfill-brand-ux-01.mjs')], {
        env: { ...process.env, DATABASE_URL: dbUrl, POSTIFY_INTERNAL_BRANDS: internalBrands },
        encoding: 'utf8',
      })
      return JSON.parse(output) as {
        ok: boolean
        brandsCreated: string[]
        brandsExisting: string[]
        inventoryLinked: number
        inventoryMetadataReconciled: number
        candidatesCreated: string[]
        candidatesExisting: string[]
        candidatesLinkedToExistingInventory: string[]
        reconciliation: {
          totalAccounts: number
          authoritativeMappedAccounts: number
          explicitlyAssignedUnmappedAccounts: number
          unclassifiedAccounts: number
          persistedBrands: number
          persistedBrandKeys: string[]
        }
      }
    }

    const first = runBackfill()
    assert.equal(first.ok, true)
    assert.deepEqual(first.brandsCreated.sort(), ['9cv9', 'applabx'])
    assert.equal(first.inventoryLinked, 1)
    assert.equal(first.inventoryMetadataReconciled, 1, 'linked stale onboarding metadata is reconciled')
    const reconciledLinked = await prisma.accountInventory.findUniqueOrThrow({ where: { id: inventory.id } })
    assert.equal(reconciledLinked.connectionStatus, 'connected')
    assert.equal(reconciledLinked.blockerMessage, null)
    assert.ok(first.candidatesCreated.length > 0, 'known onboarding/blocker candidates are seeded')
    assert.equal(first.candidatesCreated.some(key => key.startsWith('candidate:applabx:')), true)
    assert.equal(first.candidatesLinkedToExistingInventory.length, 1)
    const enrichedLegacy = await prisma.accountInventory.findUniqueOrThrow({ where: { id: preexistingCandidate.id } })
    const applabxRow = await prisma.brand.findUniqueOrThrow({ where: { key: 'applabx' } })
    assert.equal(enrichedLegacy.brandId, applabxRow.id)
    assert.equal(enrichedLegacy.connectionStatus, 'owner_action')
    assert.equal(enrichedLegacy.displayName, 'AppLabx Threads legacy row', 'existing display name is preserved')
    assert.equal(first.candidatesCreated.some(key => key.includes('candidate:applabx:threads:')), false, 'matching candidate is not duplicated')
    assert.equal(first.reconciliation.totalAccounts, 2)
    assert.equal(first.reconciliation.authoritativeMappedAccounts, 1)
    assert.equal(first.reconciliation.unclassifiedAccounts, 1, 'personal account must stay unclassified')
    assert.ok(first.reconciliation.persistedBrandKeys.includes('9cv9'))
    assert.ok(first.reconciliation.persistedBrandKeys.includes('applabx'))

    const nineCv9 = await prisma.brand.findUnique({ where: { key: '9cv9' } })
    assert.equal(nineCv9?.ownerId, owner.id)
    assert.equal(nineCv9?.logoUrl, '/brand-logos/9cv9.png')
    const applabx = await prisma.brand.findUnique({ where: { key: 'applabx' } })
    assert.equal(applabx?.ownerId, owner.id)

    const mappedAfter = await prisma.socialAccount.findUnique({ where: { id: mapped.id } })
    const personalAfter = await prisma.socialAccount.findUnique({ where: { id: personal.id } })
    assert.equal(mappedAfter?.brandId, null, 'authoritative OpenClaw account keeps its SocialAccount row unchanged')
    assert.equal(personalAfter?.brandId, null, 'personal account is never auto-assigned')
    assert.equal((await prisma.accountInventory.findUnique({ where: { id: inventory.id } }))?.brandId, nineCv9?.id)

    // Owner-edited candidate details must survive a backfill re-run.
    const editedCandidate = await prisma.accountInventory.findFirstOrThrow({
      where: { ownerId: owner.id, dedupeKey: { startsWith: 'candidate:applabx:bluesky:' } },
    })
    await prisma.accountInventory.update({ where: { id: editedCandidate.id }, data: { blockerMessage: 'Owner edited blocker note', connectionStatus: 'deferred' } })

    const second = runBackfill()
    assert.equal(second.ok, true)
    const preserved = await prisma.accountInventory.findUniqueOrThrow({ where: { id: editedCandidate.id } })
    assert.equal(preserved.blockerMessage, 'Owner edited blocker note')
    assert.equal(preserved.connectionStatus, 'deferred')
    assert.deepEqual(second.brandsCreated, [])
    assert.deepEqual(second.brandsExisting.sort(), ['9cv9', 'applabx'])
    assert.equal(second.inventoryLinked, 0)
    assert.equal(second.inventoryMetadataReconciled, 0)
    assert.deepEqual(second.candidatesCreated, [])
    assert.deepEqual(second.candidatesExisting.sort(), [...first.candidatesCreated, ...first.candidatesExisting].sort())
    assert.equal(await prisma.brand.count({ where: { key: { in: ['9cv9', 'applabx'] } } }), 2)
    assert.equal(second.reconciliation.unclassifiedAccounts, 1)
  } finally {
    await prisma.user.deleteMany({ where: { id: owner.id } })
  }
})

test('publisher blocks pending publications for archived brands without calling providers', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { isTargetUncertain } = await import('../lib/publishing-outcome')
  const { createBrandForOwner, updateBrandForOwner } = await import('../lib/analytics/brand-management')

  const oldDryRun = process.env.PUBLISH_DRY_RUN
  const oldAdapter = http.defaults.adapter
  process.env.PUBLISH_DRY_RUN = 'false'
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `publish-owner-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Publish Owner', emailVerified: new Date() } })
  let providerCalls = 0
  http.defaults.adapter = (async (config: unknown) => {
    providerCalls++
    throw new Error(`Unexpected provider call: ${JSON.stringify(config)}`)
  }) as never
  try {
    const brand = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'Archived Brand', key: `arch-${suffix}`, internalBrands: {},
    })
    const account = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: `tw-${suffix}`,
        name: 'Archived Destination', accessToken: encryptSecret('token'), isActive: true, brandId: brand.id,
      },
    })
    await updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: brand.id, isArchived: true, internalBrands: {} })
    const post = await prisma.post.create({
      data: {
        userId: owner.id, text: 'Pending publication for archived brand', mediaUrls: [], mediaTypes: [],
        status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id, status: 'PENDING' }] },
      },
    })
    const result = await publishPost(post.id)
    assert.equal(providerCalls, 0, 'no provider request may be made for an archived brand')
    assert.equal(result.status, 'FAILED')
    assert.equal(result.failCount, 1)
    assert.equal(result.successCount, 0)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(target.errorMessage ?? '', /archived/i)
    assert.ok(target.dispatchAttemptId, 'blocked target is fenced with a definitive attempt id')
    assert.equal(target.attemptStartedAt, null, 'blocked target never entered provider dispatch')
    assert.equal(isTargetUncertain(target), false, 'archived block must not be mistaken for an uncertain provider outcome')
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: account.id } })).isActive, true, 'archiving never disconnects the account')

    // Reactivating does not automatically republish the failed target.
    await updateBrandForOwner({ ownerId: owner.id, ownerEmail, brandId: brand.id, isArchived: false, internalBrands: {} })
    const replay = await publishPost(post.id)
    assert.equal(providerCalls, 0)
    assert.equal(replay.status, 'FAILED')
  } finally {
    http.defaults.adapter = oldAdapter
    if (oldDryRun === undefined) delete process.env.PUBLISH_DRY_RUN
    else process.env.PUBLISH_DRY_RUN = oldDryRun
    await prisma.post.deleteMany({ where: { userId: owner.id } }).catch(() => {})
    await prisma.user.deleteMany({ where: { id: owner.id } })
  }
})

test('backfill does not recreate onboarding candidates for already connected accounts', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `backfill-connected-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Backfill Connected Owner', emailVerified: new Date() } })
  try {
    const threads = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'THREADS', accountType: 'PERSONAL',
        externalId: `threads-connected-${suffix}`, name: 'AppLabx', handle: 'applabx.official',
        accessToken: 'token', isActive: true,
      },
    })
    const bluesky = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'BLUESKY', accountType: 'PERSONAL',
        externalId: `did:plc:backfill-${suffix}`, name: 'applabx.bsky.social', handle: 'applabx.bsky.social',
        accessToken: 'token', isActive: true,
      },
    })
    const internalBrands = JSON.stringify({
      '9cv9': { ownerEmail, accounts: [] },
      'applabx': { ownerEmail, accounts: [] },
    })
    const output = execFileSync(process.execPath, [path.join(process.cwd(), 'scripts/backfill-brand-ux-01.mjs')], {
      env: { ...process.env, DATABASE_URL: dbUrl, POSTIFY_INTERNAL_BRANDS: internalBrands },
      encoding: 'utf8',
    })
    const result = JSON.parse(output) as { ok: boolean; candidatesSkippedConnected: string[]; candidatesCreated: string[] }
    assert.equal(result.ok, true)
    assert.ok(result.candidatesSkippedConnected.includes(`threads:${threads.id}`))
    assert.ok(result.candidatesSkippedConnected.includes(`bluesky:${bluesky.id}`))
    assert.equal(result.candidatesCreated.some(key => key.startsWith('candidate:applabx:threads:')), false)
    assert.equal(result.candidatesCreated.some(key => key.startsWith('candidate:applabx:bluesky:')), false)
    const rows = await prisma.accountInventory.findMany({ where: { ownerId: owner.id } })
    assert.equal(rows.some(row => row.platform === 'THREADS' && row.displayName === 'AppLabx' && !row.postifyAccountId), false)
    assert.equal(rows.some(row => row.platform === 'BLUESKY' && !row.postifyAccountId), false)
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('backfill refuses to run when POSTIFY_INTERNAL_BRANDS is missing or empty', { skip }, async () => {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: dbUrl }
  delete env.POSTIFY_INTERNAL_BRANDS
  for (const value of [undefined, '', '{}', '[]', 'not-json']) {
    if (value !== undefined) env.POSTIFY_INTERNAL_BRANDS = value
    let failed = false
    try {
      execFileSync(process.execPath, [path.join(process.cwd(), 'scripts/backfill-brand-ux-01.mjs')], { env, encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      failed = true
      const stderr = String((error as { stderr?: unknown }).stderr ?? '')
      assert.match(stderr, /POSTIFY_INTERNAL_BRANDS/)
    }
    assert.equal(failed, true, `backfill must fail for POSTIFY_INTERNAL_BRANDS=${String(value)}`)
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
