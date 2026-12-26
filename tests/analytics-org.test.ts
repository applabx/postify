import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-org-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

function day(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

test('provider coverage expectations use account-level metrics only for follow-only collectors', () => {
  return import('../lib/analytics/portfolio').then(({ EXPECTED_METRIC_KEYS }) => {
    assert.deepEqual(EXPECTED_METRIC_KEYS.BLUESKY, ['FOLLOWERS'])
    assert.deepEqual(EXPECTED_METRIC_KEYS.TIKTOK, ['FOLLOWERS'])
    assert.deepEqual(EXPECTED_METRIC_KEYS.TUMBLR, ['FOLLOWERS'])
    assert.deepEqual(EXPECTED_METRIC_KEYS.LINKEDIN_PAGE, ['FOLLOWERS', 'IMPRESSIONS', 'ENGAGEMENTS'])
  })
})

test('brand architecture exposes effective OpenClaw/Unclassified groups and supports bulk assignment with lock and cache-safe inventory sync', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createBrandForOwner, listBrandsForOwner, assignAccountsBrandForOwner } = await import('../lib/analytics/brand-management')
  const { createInventoryRecordForOwner } = await import('../lib/analytics/inventory')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `org-owner-${suffix}@test.invalid`
  const otherEmail = `org-other-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Org Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: otherEmail, name: 'Org Other', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const brandA = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Brand A', key: `org-a-${suffix}`, internalBrands: {} })
    const brandB = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Brand B', key: `org-b-${suffix}`, internalBrands: {} })
    const mapped = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `mapped-${suffix}`, name: 'Mapped Account', accessToken: 'token', isActive: true },
    })
    const free = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `free-${suffix}`, name: 'Free Account', accessToken: 'token', isActive: true },
    })
    const otherAccount = await prisma.socialAccount.create({
      data: { userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `other-${suffix}`, name: 'Other Account', accessToken: 'token', isActive: true },
    })
    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      'openclaw-org': {
        ownerEmail,
        accounts: [{ postifyAccountId: mapped.id, providerAccountId: mapped.externalId }],
      },
    })
    const linkedInventory = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE', displayName: 'Free Account',
      postifyAccountId: free.id, internalBrands: {},
    })
    const unconnected = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, platform: 'BLUESKY', accountType: 'PERSONAL', displayName: 'Future Bluesky',
      handle: '@future_org', internalBrands: {},
    })

    const listed = await listBrandsForOwner(owner.id, ownerEmail)
    const effective = listed.effectiveBrands
    assert.ok(effective.some(brand => brand.id === brandA.id && brand.source === 'explicit'))
    const openclawGroup = effective.find(brand => brand.source === 'openclaw')
    assert.equal(openclawGroup?.key, 'openclaw-org')
    assert.equal(openclawGroup?.accountCount, 1)
    const unclassified = effective.find(brand => brand.source === 'default')
    assert.equal(unclassified?.name, 'Unclassified')
    assert.equal(listed.unclassifiedCount, 1)
    const mappedListed = listed.accounts.find(account => account.id === mapped.id)!
    assert.equal(mappedListed.assignmentLocked, true)
    assert.equal(mappedListed.effectiveBrandSource, 'openclaw')
    assert.equal(listed.accounts.find(account => account.id === free.id)?.effectiveBrandSource, 'default')

    // Bulk assign: unlocked account moves, locked account is skipped, foreign ids are not leaked.
    const bulkVerification = {
      identityVerified: true,
      verificationEvidence: 'Verified provider account IDs and owner sign-in for bulk analytics grouping.',
    }
    const assigned = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail,
      accountIds: [free.id, mapped.id, otherAccount.id],
      brandId: brandB.id,
      internalBrands: {
        'openclaw-org': { ownerEmail, accounts: [{ postifyAccountId: mapped.id, providerAccountId: mapped.externalId }] },
      },
      ...bulkVerification,
    })
    assert.equal(assigned.auditEventIds.length, 1, 'only the changed connected account is audited')
    assert.equal(assigned.updatedAccounts.length, 1)
    assert.equal(assigned.updatedAccounts[0].accountId, free.id)
    assert.equal(assigned.updatedAccounts[0].brandId, brandB.id)
    const skippedCodes = assigned.skipped.map(item => `${item.id}:${item.code}`)
    assert.ok(skippedCodes.includes(`${mapped.id}:openclaw_mapping_locked`))
    assert.ok(skippedCodes.includes(`${otherAccount.id}:account_not_found`))
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, brandB.id)
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, brandB.id, 'linked inventory brand follows connected account')
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: mapped.id } })).brandId, null)

    // Bulk inventory assignment includes unconnected records and linked inventory accounts.
    const inventoryAssigned = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail,
      inventoryIds: [unconnected.id, linkedInventory.id],
      brandId: brandA.id,
      internalBrands: {},
      ...bulkVerification,
    })
    assert.equal(inventoryAssigned.updatedInventory.length, 1)
    assert.equal(inventoryAssigned.updatedInventory[0].inventoryId, unconnected.id)
    assert.equal(inventoryAssigned.updatedInventory[0].brandId, brandA.id)
    assert.equal(inventoryAssigned.updatedAccounts.length, 1)
    assert.equal(inventoryAssigned.updatedAccounts[0].accountId, free.id)
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: unconnected.id } })).brandId, brandA.id)
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, brandA.id)
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, brandA.id)

    // Assigning back to Unclassified is supported.
    const cleared = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail, accountIds: [free.id], brandId: null, internalBrands: {}, ...bulkVerification,
    })
    assert.equal(cleared.updatedAccounts.length, 1)
    assert.equal(cleared.updatedAccounts[0].brandId, null)
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, null)
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, null)
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.user.delete({ where: { id: owner.id } })
    await prisma.user.delete({ where: { id: other.id } })
  }
})

test('inventory bulk registration links existing connected accounts by provider identity without duplicates and auto-links manual records', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createInventoryRecordForOwner, bulkRegisterConnectedAccountsForOwner, InventoryError, inventoryDedupeKey } = await import('../lib/analytics/inventory')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `inv-bulk-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Bulk Inventory Owner', emailVerified: new Date() } })
  try {
    const brand = await prisma.brand.create({ data: { key: `inv-bulk-brand-${suffix}`, name: 'Inventory Brand', ownerId: owner.id } })
    const makeAccount = (key: string) => prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `ext-${key}-${suffix}`, name: `Connected ${key}`, handle: `handle-${key}`, accessToken: 'token', isActive: true,
      },
    })
    const accountA = await makeAccount('a')
    const accountB = await makeAccount('b')
    const accountC = await makeAccount('c')
    const accountD = await makeAccount('d')
    // B already exists as an unlinked inventory record for the same provider identity.
    const preRegisteredB = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', displayName: 'Pre-registered B',
        providerAccountId: accountB.externalId, dedupeKey: inventoryDedupeKey({ platform: 'LINKEDIN', providerAccountId: accountB.externalId, displayName: 'Connected b' }),
        notes: 'Manual record created before bulk registration',
        connectionStatus: 'owner_action', blockerMessage: 'Stale onboarding blocker',
      },
    })
    // C has an archived linked inventory record: bulk registration must preserve it.
    const archivedC = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', displayName: 'Archived C',
        providerAccountId: accountC.externalId, postifyAccountId: accountC.id,
        dedupeKey: inventoryDedupeKey({ platform: 'LINKEDIN', providerAccountId: accountC.externalId, displayName: 'Connected c' }),
        isArchived: true,
      },
    })
    // Manual create with only the authoritative provider account id auto-links D.
    const manualD = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE',
      displayName: 'Manual D', providerAccountId: accountD.externalId, internalBrands: {},
    })
    assert.equal(manualD.postifyAccountId, accountD.id)
    assert.equal(manualD.isArchived, false)

    const accountCountBefore = await prisma.socialAccount.count({ where: { userId: owner.id } })
    const first = await bulkRegisterConnectedAccountsForOwner({ ownerId: owner.id })
    assert.equal(first.candidates, 4)
    assert.equal(first.registered, 1, 'A gets a new linked inventory record')
    assert.equal(first.linkedExisting, 1, 'B existing unlinked record is linked')
    assert.equal(first.skippedAlreadyRegistered, 1, 'D was already linked via manual auto-link')
    assert.equal(first.skippedArchived, 1, 'C archived record is preserved and skipped')
    assert.equal(first.errors.length, 0)
    const rows = await prisma.accountInventory.findMany({ where: { ownerId: owner.id } })
    assert.equal(rows.length, 4, 'no duplicate inventory rows created')
    const linkedA = rows.find(row => row.postifyAccountId === accountA.id)!
    assert.equal(linkedA.providerAccountId, accountA.externalId)
    assert.equal(linkedA.brandId, brand.id)
    assert.equal(linkedA.isArchived, false)
    const linkedB = rows.find(row => row.id === preRegisteredB.id)!
    assert.equal(linkedB.postifyAccountId, accountB.id)
    assert.equal(linkedB.displayName, 'Pre-registered B', 'existing manual record metadata preserved on link')
    assert.equal(linkedB.connectionStatus, 'connected', 'stale onboarding metadata reconciled on link')
    assert.equal(linkedB.blockerMessage, null, 'stale blocker cleared on link')
    const archivedAfter = rows.find(row => row.id === archivedC.id)!
    assert.equal(archivedAfter.isArchived, true)
    assert.equal(archivedAfter.postifyAccountId, accountC.id)
    assert.equal(await prisma.socialAccount.count({ where: { userId: owner.id } }), accountCountBefore, 'bulk registration never creates SocialAccount rows')

    const second = await bulkRegisterConnectedAccountsForOwner({ ownerId: owner.id })
    assert.equal(second.registered, 0)
    assert.equal(second.linkedExisting, 0)
    assert.equal(second.skippedAlreadyRegistered, 3)
    assert.equal(second.skippedArchived, 1)
    assert.equal(await prisma.accountInventory.count({ where: { ownerId: owner.id } }), 4, 'repeat bulk registration is idempotent')
    // Already-linked stale metadata is reconciled on the next bulk pass.
    await prisma.accountInventory.update({
      where: { id: linkedB.id },
      data: { connectionStatus: 'owner_action', blockerMessage: 'Stale metadata after link' },
    })
    const third = await bulkRegisterConnectedAccountsForOwner({ ownerId: owner.id })
    assert.equal(third.reconciled, 1)
    const reconciledB = await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedB.id } })
    assert.equal(reconciledB.connectionStatus, 'connected')
    assert.equal(reconciledB.blockerMessage, null)

    // Duplicate provider identity is rejected rather than creating a second record.
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE',
        displayName: 'Duplicate A', providerAccountId: accountA.externalId, internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && (error.code === 'account_already_linked' || error.code === 'duplicate_inventory_record'),
    )
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('dashboard returns paginated account comparisons and factual change diagnostics when requested', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { buildDashboardData } = await import('../lib/analytics/dashboard')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `dash-v2-${suffix}@test.invalid`, name: 'Dashboard V2', emailVerified: new Date() } })
  try {
    const brand = await prisma.brand.create({ data: { key: `dash-v2-brand-${suffix}`, name: 'Brand V2', ownerId: owner.id } })
    const accountA = await prisma.socialAccount.create({
      data: { userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `dv2-a-${suffix}`, name: 'Brand Page', accessToken: 'token', isActive: true },
    })
    const accountB = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `dv2-b-${suffix}`, name: 'Unclassified Page', accessToken: 'token', isActive: true },
    })
    const addFlow = (accountId: string, key: string, metricDate: string, value: number) =>
      prisma.metricDailyAggregate.create({
        data: { socialAccountId: accountId, metricKey: key, providerMetric: 'fixture:daily', value, unit: 'count', metricDate: day(metricDate), capturedAt: day(metricDate), source: 'PROVIDER' },
      })
    await addFlow(accountA.id, 'IMPRESSIONS', '2026-12-10', 1000)
    await addFlow(accountA.id, 'IMPRESSIONS', '2026-11-10', 2500)
    await addFlow(accountA.id, 'ENGAGEMENTS', '2026-12-10', 80)
    await addFlow(accountA.id, 'ENGAGEMENTS', '2026-11-10', 60)
    await addFlow(accountB.id, 'IMPRESSIONS', '2026-12-10', 10000)
    await addFlow(accountB.id, 'IMPRESSIONS', '2026-11-10', 2000)
    await addFlow(accountB.id, 'ENGAGEMENTS', '2026-12-10', 30)
    await addFlow(accountB.id, 'ENGAGEMENTS', '2026-11-10', 40)

    const baseInput = {
      owner: { id: owner.id, email: owner.email, name: owner.name },
      now: new Date('2026-12-22T12:00:00.000Z'),
      filters: { from: '2026-12-01', to: '2026-12-22' },
      env: {},
    }
    const withoutAccounts = await buildDashboardData(baseInput)
    assert.equal(withoutAccounts.accounts.length, 0)
    assert.equal(withoutAccounts.pagination.accounts.total, 0)
    assert.ok(withoutAccounts.options.brands.some(brandOption => brandOption.name === 'Unclassified' && brandOption.source === 'default'))
    assert.equal(withoutAccounts.changeDiagnostics.length, 3)

    const withAccounts = await buildDashboardData({
      ...baseInput,
      filters: { from: '2026-12-01', to: '2026-12-22', includeAccounts: '1', accountsPageSize: '1' },
    })
    assert.equal(withAccounts.pagination.accounts.total, 2)
    assert.equal(withAccounts.pagination.accounts.hasMore, true)
    assert.equal(withAccounts.accounts.length, 1)
    assert.equal(withAccounts.accounts[0].accountCount, 1)
    assert.equal(withAccounts.accounts[0].metrics.IMPRESSIONS?.value, 1000)
    const page2 = await buildDashboardData({
      ...baseInput,
      filters: { from: '2026-12-01', to: '2026-12-22', includeAccounts: '1', accountsPageSize: '1', accountsPage: '2' },
    })
    assert.equal(page2.accounts.length, 1)
    assert.equal(page2.pagination.accounts.hasMore, false)
    assert.equal(page2.accounts[0].metrics.IMPRESSIONS?.value, 10000)

    const impressions = withAccounts.changeDiagnostics.find(item => item.metricKey === 'IMPRESSIONS')!
    assert.equal(impressions.current, 11000)
    assert.equal(impressions.previous, 4500)
    assert.equal(impressions.delta, 6500)
    assert.equal(impressions.comparable, true)
    assert.equal(impressions.topGrowers[0].accountName, 'Unclassified Page')
    assert.ok(impressions.notes.some(note => note.includes('Impressions')))
    assert.ok(impressions.notes.some(note => note.includes('Period change') && note.includes('comparable')))
    const engagements = withAccounts.changeDiagnostics.find(item => item.metricKey === 'ENGAGEMENTS')!
    assert.equal(engagements.current, 110)
    assert.equal(engagements.previous, 100)
    assert.equal(engagements.topDecliners[0].accountName, 'Unclassified Page')
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  if (!skip) {
    const { prisma } = await import('../lib/prisma')
    await prisma.$disconnect()
  }
})
