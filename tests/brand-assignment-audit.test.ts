import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'brand-assignment-audit-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('account identity verification evidence is required, owner-scoped, persisted and auditable', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    BrandManagementError,
    assignAccountBrandForOwner,
    assignAccountsBrandForOwner,
    createBrandForOwner,
    listBrandAssignmentAuditsForOwner,
  } = await import('../lib/analytics/brand-management')

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `audit-owner-${suffix}@test.invalid`
  const otherEmail = `audit-other-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Audit Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: otherEmail, name: 'Audit Other', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const brandA = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Audit Brand A', key: `audit-a-${suffix}`, internalBrands: {} })
    const brandB = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Audit Brand B', key: `audit-b-${suffix}`, internalBrands: {} })
    const otherBrand = await createBrandForOwner({ ownerId: other.id, ownerEmail: otherEmail, name: 'Other Audit Brand', key: `audit-o-${suffix}`, internalBrands: {} })
    const makeAccount = (externalId: string, name: string, platform: 'LINKEDIN' | 'TWITTER' = 'LINKEDIN') =>
      prisma.socialAccount.create({
        data: {
          userId: owner.id, platform, accountType: 'PAGE', externalId, name,
          handle: name.toLowerCase().replace(/\s+/g, '-'), accessToken: 'token-unchanged', isActive: true,
        },
      })
    const free = await makeAccount(`audit-free-${suffix}`, 'Audit Free Page')
    const second = await makeAccount(`audit-second-${suffix}`, 'Audit Second Page')
    const mapped = await makeAccount(`audit-mapped-${suffix}`, 'Audit OpenClaw Page')
    const otherAccount = await prisma.socialAccount.create({
      data: {
        userId: other.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `audit-other-${suffix}`,
        name: 'Other Owner Page', accessToken: 'token-unchanged', isActive: true,
      },
    })
    const linkedInventory = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', displayName: 'Audit Free Page',
        postifyAccountId: free.id, dedupeKey: `audit-linked-${suffix}`,
      },
    })
    const unlinkedInventory = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'THREADS', accountType: 'PERSONAL', displayName: 'Audit Threads Candidate',
        dedupeKey: `audit-unlinked-${suffix}`,
      },
    })

    const expectError = (code: string, status: number) => (error: unknown) =>
      error instanceof BrandManagementError && error.code === code && error.status === status
    const evidence = 'Confirmed the official LinkedIn page URL, provider Page ID and owner sign-in.'
    const verified = { identityVerified: true, verificationEvidence: evidence }
    const auditCount = () => prisma.brandAssignmentAudit.count({ where: { ownerId: owner.id } })

    // Single-account assignments require explicit acknowledgement + evidence BEFORE writes.
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {} }),
      expectError('identity_verification_required', 400),
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {}, identityVerified: false, verificationEvidence: evidence }),
      expectError('identity_verification_required', 400),
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {}, identityVerified: true }),
      expectError('verification_evidence_required', 400),
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {}, identityVerified: true, verificationEvidence: 'short' }),
      expectError('verification_evidence_required', 400),
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {}, identityVerified: true, verificationEvidence: 'x'.repeat(501) }),
      expectError('verification_evidence_invalid', 400),
    )
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, null, 'rejected verification must not change account brand')
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, null)
    assert.equal(await auditCount(), 0, 'rejected verification must not create audit evidence')

    // Successful owner-confirmed assignment persists exact evidence + owner snapshot.
    const assigned = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandA.id, internalBrands: {}, ...verified,
    })
    assert.equal(assigned.brandId, brandA.id)
    assert.equal(assigned.accountId, free.id)
    assert.ok(assigned.audit?.id)
    assert.equal(assigned.audit?.action, 'ASSIGN')
    assert.equal(assigned.audit?.brandKey, brandA.key)
    const afterAssign = await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })
    assert.equal(afterAssign.brandId, brandA.id)
    assert.equal(afterAssign.id, free.id)
    assert.equal(afterAssign.accessToken, 'token-unchanged', 'credentials are preserved untouched')
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, brandA.id)
    const auditRows = await prisma.brandAssignmentAudit.findMany({ where: { ownerId: owner.id }, orderBy: { createdAt: 'asc' } })
    assert.equal(auditRows.length, 1)
    const row = auditRows[0]
    assert.equal(row.id, assigned.audit?.id)
    assert.equal(row.ownerId, owner.id)
    assert.equal(row.accountId, free.id)
    assert.equal(row.accountName, 'Audit Free Page')
    assert.equal(row.platform, 'LINKEDIN')
    assert.equal(row.externalId, `audit-free-${suffix}`)
    assert.equal(row.action, 'ASSIGN')
    assert.equal(row.previousBrandId, null)
    assert.equal(row.brandId, brandA.id)
    assert.equal(row.brandKey, brandA.key)
    assert.deepEqual(row.openclawBrandKeys, [])
    assert.equal(row.identityVerified, true)
    assert.equal(row.verificationMethod, 'owner_identity_verification')
    assert.equal(row.verificationEvidence, evidence)
    assert.equal(row.verifiedByUserId, owner.id)
    assert.equal(row.verifiedByEmail, ownerEmail)
    assert.equal(row.source, 'unassigned_admin')
    assert.equal(JSON.stringify(row).includes('token-unchanged'), false, 'audit rows never contain OAuth credentials')
    // The database enforces append-only integrity: audit evidence cannot be edited or deleted.
    await assert.rejects(
      () => prisma.brandAssignmentAudit.update({ where: { id: row.id }, data: { verificationEvidence: 'tampered' } }),
      /append-only/i,
    )
    await assert.rejects(
      () => prisma.brandAssignmentAudit.delete({ where: { id: row.id } }),
      /append-only/i,
    )
    const immutableRow = await prisma.brandAssignmentAudit.findUniqueOrThrow({ where: { id: row.id } })
    assert.equal(immutableRow.verificationEvidence, evidence)
    assert.equal(await prisma.brandAssignmentAudit.count({ where: { ownerId: owner.id } }), 1)

    // OpenClaw-mapped accounts cannot be moved to a different brand and rejections are not audited.
    const internalBrands = {
      'audit-openclaw': { ownerEmail, accounts: [{ postifyAccountId: mapped.id, providerAccountId: mapped.externalId }] },
    }
    const countBeforeLocked = await auditCount()
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: mapped.id, brandId: brandA.id, internalBrands, ...verified }),
      expectError('openclaw_mapping_locked', 409),
    )
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: mapped.id } })).brandId, null)
    assert.equal(await auditCount(), countBeforeLocked, 'locked rejection creates no audit evidence')
    // Matching the authoritative OpenClaw key is allowed and records the lock context.
    const openclawBrand = await createBrandForOwner({ ownerId: owner.id, ownerEmail, name: 'Audit OpenClaw', key: 'audit-openclaw', internalBrands })
    const mappedAssign = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: mapped.id, brandId: openclawBrand.id, internalBrands, ...verified,
    })
    assert.equal(mappedAssign.brandId, openclawBrand.id)
    assert.deepEqual(mappedAssign.openclawBrandKeys, ['audit-openclaw'])
    const mappedAudit = await prisma.brandAssignmentAudit.findFirstOrThrow({ where: { ownerId: owner.id, accountId: mapped.id } })
    assert.deepEqual(mappedAudit.openclawBrandKeys, ['audit-openclaw'])
    assert.equal(mappedAudit.brandKey, 'audit-openclaw')

    // Cross-owner attempts do not assign or audit.
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: other.id, ownerEmail: otherEmail, accountId: free.id, brandId: otherBrand.id, internalBrands: {}, ...verified }),
      expectError('account_not_found', 404),
    )
    await assert.rejects(
      () => assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: second.id, brandId: otherBrand.id, internalBrands: {}, ...verified }),
      expectError('brand_not_found', 404),
    )
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, brandA.id)

    // Unassignment is audited with previous brand retained.
    const unassigned = await assignAccountBrandForOwner({
      ownerId: owner.id, ownerEmail, accountId: free.id, brandId: null, internalBrands: {}, ...verified,
    })
    assert.equal(unassigned.brandId, null)
    assert.equal(unassigned.audit?.action, 'UNASSIGN')
    const unassignRow = await prisma.brandAssignmentAudit.findUniqueOrThrow({ where: { id: unassigned.audit!.id } })
    assert.equal(unassignRow.previousBrandId, brandA.id)
    assert.equal(unassignRow.brandId, null)
    assert.equal(unassignRow.brandKey, 'unclassified')
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, null)

    // Reassign to brand B for bulk tests.
    await assignAccountBrandForOwner({ ownerId: owner.id, ownerEmail, accountId: free.id, brandId: brandB.id, internalBrands: {}, ...verified })

    // Bulk assignment of connected accounts requires verification before ANY write.
    const countBeforeBulk = await auditCount()
    await assert.rejects(
      () => assignAccountsBrandForOwner({
        ownerId: owner.id, ownerEmail, accountIds: [free.id, second.id], brandId: brandA.id, internalBrands: {},
      }),
      expectError('identity_verification_required', 400),
    )
    await assert.rejects(
      () => assignAccountsBrandForOwner({
        ownerId: owner.id, ownerEmail, accountIds: [free.id], brandId: brandA.id, internalBrands: {}, identityVerified: true, verificationEvidence: 'nope',
      }),
      expectError('verification_evidence_required', 400),
    )
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, brandB.id, 'rejected bulk request must not move account')
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: second.id } })).brandId, null)
    assert.equal(await auditCount(), countBeforeBulk)

    // Linked inventory-only bulk assignment still resolves to a connected account and needs verification.
    await assert.rejects(
      () => assignAccountsBrandForOwner({
        ownerId: owner.id, ownerEmail, inventoryIds: [linkedInventory.id], brandId: brandA.id, internalBrands: {},
      }),
      expectError('identity_verification_required', 400),
    )
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: linkedInventory.id } })).brandId, brandB.id, 'linked inventory must not move before verification')

    // Unlinked inventory (onboarding candidate) assignment works without account verification and creates no account audit row.
    const inventoryOnly = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail, inventoryIds: [unlinkedInventory.id], brandId: brandA.id, internalBrands: {},
    })
    assert.equal(inventoryOnly.updatedInventory.length, 1)
    assert.equal(inventoryOnly.auditEventIds.length, 0)
    assert.equal((await prisma.accountInventory.findUniqueOrThrow({ where: { id: unlinkedInventory.id } })).brandId, brandA.id)

    // Verified bulk assignment succeeds and audits every changed account with source bulk_assignment.
    const bulk = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail, accountIds: [free.id, second.id], brandId: brandA.id, internalBrands: {},
      identityVerified: true, verificationEvidence: 'Bulk verified provider IDs with owner sign-in for analytics grouping.',
    })
    assert.equal(bulk.updatedAccounts.length, 2)
    assert.equal(bulk.auditEventIds.length, 2)
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: free.id } })).brandId, brandA.id)
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: second.id } })).brandId, brandA.id)
    const bulkAudits = await prisma.brandAssignmentAudit.findMany({ where: { id: { in: bulk.auditEventIds } } })
    assert.equal(bulkAudits.length, 2)
    assert.ok(bulkAudits.every(item => item.source === 'bulk_assignment' && item.identityVerified === true && item.verificationEvidence.includes('Bulk verified')))
    assert.ok(bulkAudits.every(item => item.verifiedByUserId === owner.id && item.verifiedByEmail === ownerEmail))

    // Repeating a no-op assignment does not append another audit row.
    const countBeforeNoop = await auditCount()
    const noop = await assignAccountsBrandForOwner({
      ownerId: owner.id, ownerEmail, accountIds: [free.id], brandId: brandA.id, internalBrands: {},
      identityVerified: true, verificationEvidence: 'No-op confirmation should not add audit evidence.',
    })
    assert.equal(noop.updatedAccounts.length, 1)
    assert.equal(noop.auditEventIds.length, 0)
    assert.equal(await auditCount(), countBeforeNoop)

    // Audit listing is owner-scoped, filterable and limit-bounded.
    const listed = await listBrandAssignmentAuditsForOwner({ ownerId: owner.id, limit: 100 })
    assert.equal(listed.total, 6, 'expected: free assign A, unassign, OpenClaw assign, reassign B, bulk free->A, bulk second->A')
    assert.ok(listed.events.every(item => listed.events.length <= 100))
    const forFree = await listBrandAssignmentAuditsForOwner({ ownerId: owner.id, accountId: free.id, limit: 10 })
    assert.equal(forFree.total, 4, 'free account: assign A, unassign, assign B, bulk assign A')
    assert.ok(forFree.events.every(item => item.accountId === free.id))
    assert.ok(forFree.events.every(item => item.verifiedByEmail === ownerEmail && item.identityVerified === true))
    const forBrandA = await listBrandAssignmentAuditsForOwner({ ownerId: owner.id, brandId: brandA.id, limit: 10 })
    assert.ok(forBrandA.events.every(item => item.brandId === brandA.id))
    assert.ok(forBrandA.total >= 3)
    const limited = await listBrandAssignmentAuditsForOwner({ ownerId: owner.id, limit: 1 })
    assert.equal(limited.events.length, 1)
    assert.equal(limited.limit, 1)
    assert.ok(limited.total > 1)
    const otherList = await listBrandAssignmentAuditsForOwner({ ownerId: other.id })
    assert.equal(otherList.total, 0)
    assert.deepEqual(otherList.events, [])
    assert.equal(otherAccount.id.length > 0 && otherBrand.id.length > 0, true)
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
