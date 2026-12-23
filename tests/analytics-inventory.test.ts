import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-inventory-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('account inventory CRUD enforces ownership, dedupe, linking, OpenClaw locks and archive lifecycle', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    InventoryError,
    createInventoryRecordForOwner,
    updateInventoryRecordForOwner,
  } = await import('../lib/analytics/inventory')
  const { buildPortfolioResponse, loadPortfolioForOwner, summarizeCoverage, filterPortfolioEntries } = await import('../lib/analytics/portfolio')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `inventory-owner-${suffix}@test.invalid`
  const otherEmail = `inventory-other-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Inventory Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: otherEmail, name: 'Other Owner', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const brandA = await prisma.brand.create({ data: { key: `inv-a-${suffix}`, name: 'Inventory Brand A', ownerId: owner.id } })
    const brandB = await prisma.brand.create({ data: { key: `inv-b-${suffix}`, name: 'Inventory Brand B', ownerId: owner.id } })
    const otherBrand = await prisma.brand.create({ data: { key: `inv-other-${suffix}`, name: 'Other Brand', ownerId: other.id } })

    const connected = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brandA.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `inv-li-${suffix}`, pageId: `urn:li:organization:${suffix.replace(/\D/g, '').slice(-10)}`,
        name: 'Connected LinkedIn Page', handle: 'connected-page', accessToken: 'encrypted-placeholder', isActive: true,
        scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
      },
    })
    const mapped = await prisma.socialAccount.create({
      data: {
        userId: owner.id, brandId: brandA.id, platform: 'BLUESKY', accountType: 'PERSONAL',
        externalId: `did:plc:mapped-${suffix}`, name: 'Mapped Bluesky', accessToken: '', isActive: true,
      },
    })
    const otherAccount = await prisma.socialAccount.create({
      data: {
        userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `inv-other-${suffix}`,
        name: 'Other LinkedIn', accessToken: 'x', isActive: true,
      },
    })
    const unregistered = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: `-100${suffix.replace(/\D/g, '').slice(-9)}`,
        name: 'Unregistered Telegram', accessToken: 'x', isActive: true,
      },
    })
    assert.ok(unregistered)
    const post = await prisma.post.create({
      data: {
        userId: owner.id, text: 'Publishing isolation check', mediaUrls: [], mediaTypes: [],
        status: 'PUBLISHED', publishedAt: new Date('2026-12-20T00:00:00Z'),
        targets: { create: [{ socialAccountId: connected.id, status: 'SUCCESS', externalPostId: 'li-post-x', publishedAt: new Date('2026-12-20T00:00:00Z') }] },
      },
      include: { targets: true },
    })
    await prisma.metricDailyAggregate.create({
      data: {
        socialAccountId: connected.id, metricKey: 'IMPRESSIONS', providerMetric: 'fixture:imp', value: 1000,
        unit: 'count', metricDate: new Date('2026-12-20T00:00:00Z'), capturedAt: new Date('2026-12-20T00:00:00Z'), source: 'PROVIDER',
      },
    })

    // Create unconnected inventory record; duplicate provider id/URL/handle rejected.
    const unconnected = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, brandId: brandA.id, platform: 'PINTEREST', accountType: 'PAGE',
      displayName: 'Unconnected Pinterest', handle: '@unconnected_pin', profileUrl: 'https://pinterest.com/unconnected_pin/',
      providerAccountId: `pin-${suffix}`, notes: 'Awaiting OAuth', internalBrands: {},
    })
    assert.equal(unconnected.postifyAccountId, null)
    assert.equal(String(unconnected.platform), 'PINTEREST')
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'PINTEREST', accountType: 'PAGE',
        displayName: 'Duplicate ID', providerAccountId: `PIN-${suffix}`, internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 409 && error.code === 'duplicate_inventory_record',
    )
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'PINTEREST', accountType: 'PAGE',
        displayName: 'Duplicate URL', profileUrl: 'https://www.pinterest.com/unconnected_pin', internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 409 && error.code === 'duplicate_inventory_record',
    )
    // Cross-owner brands/accounts are rejected.
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, brandId: otherBrand.id, platform: 'LINKEDIN', accountType: 'PAGE',
        displayName: 'Wrong brand', internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 404 && error.code === 'brand_not_found',
    )
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE',
        displayName: 'Wrong account', postifyAccountId: otherAccount.id, internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 404 && error.code === 'account_not_found',
    )
    // Platform must match a linked account.
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'INSTAGRAM', accountType: 'PERSONAL',
        displayName: 'Wrong platform', postifyAccountId: connected.id, internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 409 && error.code === 'platform_mismatch',
    )

    // Link an inventory record to the existing connected account; no duplicate
    // SocialAccount/PostTarget/metrics rows are created.
    const accountCountBefore = await prisma.socialAccount.count({ where: { userId: owner.id } })
    const targetCountBefore = await prisma.postTarget.count({ where: { socialAccount: { userId: owner.id } } })
    const linked = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE',
      displayName: 'Connected LinkedIn Page (inventory)', providerAccountId: connected.externalId,
      postifyAccountId: connected.id, internalBrands: {},
    })
    assert.equal(linked.postifyAccountId, connected.id)
    assert.equal(linked.brandId, brandA.id, 'inventory adopts linked account brand when none supplied')
    assert.equal(await prisma.socialAccount.count({ where: { userId: owner.id } }), accountCountBefore)
    assert.equal(await prisma.postTarget.count({ where: { socialAccount: { userId: owner.id } } }), targetCountBefore)
    await assert.rejects(
      () => createInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, platform: 'LINKEDIN', accountType: 'PAGE',
        displayName: 'Second link', postifyAccountId: connected.id, internalBrands: {},
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 409 && error.code === 'account_already_linked',
    )
    const targetAfter = await prisma.postTarget.findUnique({ where: { id: post.targets[0].id } })
    assert.equal(targetAfter?.socialAccountId, connected.id)

    // OpenClaw-mapped linked account cannot move to a different brand key.
    const internalBrands = {
      'openclaw-key': {
        ownerEmail,
        accounts: [{ postifyAccountId: mapped.id, providerAccountId: mapped.externalId }],
      },
    }
    const mappedInventory = await createInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, platform: 'BLUESKY', accountType: 'PERSONAL',
      displayName: 'Mapped Bluesky inventory', postifyAccountId: mapped.id, internalBrands,
    })
    assert.equal(mappedInventory.brandId, brandA.id)
    await assert.rejects(
      () => updateInventoryRecordForOwner({
        ownerId: owner.id, ownerEmail, recordId: mappedInventory.id, brandId: brandB.id, internalBrands,
      }),
      (error: unknown) => error instanceof InventoryError && error.status === 409 && error.code === 'openclaw_mapping_locked',
    )
    const matchingBrand = await prisma.brand.create({ data: { key: 'openclaw-key', name: 'OpenClaw Brand', ownerId: owner.id } })
    const moved = await updateInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, recordId: mappedInventory.id, brandId: matchingBrand.id, internalBrands,
    })
    assert.equal(moved.brandId, matchingBrand.id)
    assert.equal((await prisma.socialAccount.findUnique({ where: { id: mapped.id } }))?.brandId, matchingBrand.id)

    // Update and archive/unarchive lifecycle; other owner cannot modify.
    const edited = await updateInventoryRecordForOwner({
      ownerId: owner.id, ownerEmail, recordId: unconnected.id,
      displayName: 'Unconnected Pinterest (edited)', notes: 'Updated note', handle: '@new_handle', internalBrands: {},
    })
    assert.equal(edited.displayName, 'Unconnected Pinterest (edited)')
    assert.equal(edited.notes, 'Updated note')
    await assert.rejects(
      () => updateInventoryRecordForOwner({ ownerId: other.id, ownerEmail: otherEmail, recordId: unconnected.id, notes: 'hack', internalBrands: {} }),
      (error: unknown) => error instanceof InventoryError && error.status === 404,
    )
    const archived = await updateInventoryRecordForOwner({ ownerId: owner.id, ownerEmail, recordId: unconnected.id, isArchived: true, internalBrands: {} })
    assert.equal(archived.isArchived, true)
    const restored = await updateInventoryRecordForOwner({ ownerId: owner.id, ownerEmail, recordId: unconnected.id, isArchived: false, internalBrands: {} })
    assert.equal(restored.isArchived, false)

    // Portfolio merges connected accounts + unlinked inventory without inflating metrics.
    const portfolio = await loadPortfolioForOwner({ id: owner.id, email: ownerEmail }, { env: {} })
    assert.equal(portfolio.entries.filter(entry => entry.postifyAccountId === connected.id).length, 1)
    const connectedEntry = portfolio.entries.find(entry => entry.postifyAccountId === connected.id)!
    assert.equal(connectedEntry.inventoryRecorded, true)
    assert.equal(connectedEntry.displayName, 'Connected LinkedIn Page (inventory)')
    assert.equal(connectedEntry.hasAnalyticsData, true)
    const unconnectedEntry = portfolio.entries.find(entry => entry.inventoryId === unconnected.id)!
    assert.equal(unconnectedEntry.connected, false)
    assert.equal(unconnectedEntry.awaitingConnection, true)
    assert.equal(unconnectedEntry.hasAnalyticsData, false)
    assert.equal(unconnectedEntry.metricKeys.length, 0)
    const summary = summarizeCoverage(portfolio.entries.filter(entry => !entry.isArchived))
    assert.ok(summary.registeredAccountsTotal >= 3)
    assert.ok(summary.awaitingConnection >= 1)
    assert.equal(summary.connectedAccountsWithoutInventory, 1, 'connected account without inventory is flagged as incomplete inventory')
    assert.equal(summary.inventoryIncomplete, true)
    const filtered = filterPortfolioEntries(portfolio.entries, { status: 'awaiting_connection' })
    assert.ok(filtered.some(entry => entry.inventoryId === unconnected.id))
    assert.ok(filtered.every(entry => entry.awaitingConnection))
    assert.ok(portfolio.brands.some(brand => brand.id.startsWith('default:')), 'portfolio brand filter includes virtual default brand')
    assert.equal(portfolio.summary.brandsTotal, 2, 'virtual default brand is excluded from brandsTotal')
    const brandFiltered = await buildPortfolioResponse({ id: owner.id, email: ownerEmail }, { brandId: brandA.id, pageSize: 50 }, { env: {} })
    assert.ok(brandFiltered.entries.every(entry => entry.brandId === brandA.id))
    assert.ok(brandFiltered.options.assignableBrands.some(brand => brand.id === brandB.id))

    // Inventory records do not inflate dashboard analytics totals.
    const { buildDashboardData } = await import('../lib/analytics/dashboard')
    const dashboard = await buildDashboardData({
      owner: { id: owner.id, email: ownerEmail },
      now: new Date('2026-12-22T12:00:00Z'),
      filters: {},
      env: {},
    })
    const impressions = dashboard.kpis.find(metric => metric.metricKey === 'IMPRESSIONS')
    assert.equal(impressions?.value, 1000, 'unconnected inventory never enters metric totals as zero or extra account')
    assert.ok(dashboard.accountCoverage.registeredAccountsTotal >= 3)
    assert.ok(dashboard.accountCoverage.awaitingConnection >= 1)
    assert.equal(dashboard.accountCoverage.inventoryRecordsTotal >= 2, true)
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.post.deleteMany({ where: { userId: owner.id } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
