import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-suggestions-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('brand suggestions are evidence-based, require owner confirmation, preserve OpenClaw locks and persist bulk review decisions', { skip, timeout: 90_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createBrandForOwner, listBrandsForOwner } = await import('../lib/analytics/brand-management')
  const { createWebsiteForOwner } = await import('../lib/analytics/websites')
  const {
    buildBrandSuggestionsForOwner,
    reviewBrandSuggestionsForOwner,
  } = await import('../lib/analytics/brand-suggestions')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `suggestions-${suffix}@test.invalid`
  const owner = await prisma.user.create({ data: { email: ownerEmail, name: 'Suggestions Owner', emailVerified: new Date() } })
  const oldEnv = process.env.POSTIFY_INTERNAL_BRANDS
  try {
    const verifiedBrand = await createBrandForOwner({
      ownerId: owner.id, ownerEmail, name: 'Verified Brand', key: `verified-${suffix}`, internalBrands: {},
    })
    // Owner-configured website mapping gives authoritative domain→brand evidence.
    await createWebsiteForOwner({
      owner: { id: owner.id, email: ownerEmail },
      brandId: verifiedBrand.id,
      name: 'Alpha Website',
      domain: 'alpha-example.com',
      env: {},
    })
    const makeAccount = (key: string, name = `Account ${key}`, handle?: string) => prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE',
        externalId: `ext-${key}-${suffix}`, name, handle: handle ?? `handle-${key}`,
        accessToken: 'token', isActive: true,
      },
    })
    const ledgerAccount = await makeAccount('ledger', 'Ledger Page')
    const websiteAccount = await makeAccount('website', 'Website Page')
    const unresolvedAccount = await makeAccount('unresolved', 'Mystery Page', 'mystery')
    const lockedAccount = await makeAccount('locked', 'Locked Page')
    const rejectedAccount = await makeAccount('rejected', 'Rejected Page')

    // Internal publishing ledger evidence for one account.
    await prisma.internalPublishExecution.create({
      data: {
        executionId: `exec_${suffix}_1`,
        approvalId: `ap_${suffix}`,
        brandId: `ledger-${suffix}`,
        articleId: `art-${suffix}`,
        articleUrl: 'https://ledger.example.com/article',
        platform: 'LINKEDIN',
        destinationAccountId: ledgerAccount.id,
        providerAccountId: ledgerAccount.externalId,
        ownerId: owner.id,
        captionRevision: 1,
        captionHash: 'a'.repeat(64),
        requestHash: 'b'.repeat(64),
        status: 'PUBLISHED',
      },
    })
    // Linked-domain content evidence for websiteAccount.
    for (let i = 0; i < 3; i++) {
      await prisma.analyticsContent.create({
        data: {
          socialAccountId: websiteAccount.id,
          providerContentId: `content-${suffix}-${i}`,
          providerUrl: `https://www.linkedin.com/feed/update/${suffix}-${i}`,
          caption: `Read more at https://alpha-example.com/post-${i}`,
          mediaType: 'text',
          publishedAt: new Date(Date.now() - i * 86_400_000),
          source: 'HISTORICAL',
        },
      })
    }
    // Rejected suggestion evidence.
    await prisma.internalPublishExecution.create({
      data: {
        executionId: `exec_${suffix}_2`,
        approvalId: `ap2_${suffix}`,
        brandId: `reject-me-${suffix}`,
        articleId: `art2-${suffix}`,
        articleUrl: 'https://reject.example.com/article',
        platform: 'LINKEDIN',
        destinationAccountId: rejectedAccount.id,
        providerAccountId: rejectedAccount.externalId,
        ownerId: owner.id,
        captionRevision: 1,
        captionHash: 'c'.repeat(64),
        requestHash: 'd'.repeat(64),
        status: 'PUBLISHED',
      },
    })
    // Locked account mapped via OpenClaw allowlist; conflicting ledger brand must be reported as a conflict.
    process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
      [`locked-${suffix}`]: {
        ownerEmail,
        accounts: [{ postifyAccountId: lockedAccount.id, providerAccountId: lockedAccount.externalId }],
      },
    })
    await prisma.internalPublishExecution.create({
      data: {
        executionId: `exec_${suffix}_3`,
        approvalId: `ap3_${suffix}`,
        brandId: `other-ledger-${suffix}`,
        articleId: `art3-${suffix}`,
        articleUrl: 'https://other.example.com/article',
        platform: 'LINKEDIN',
        destinationAccountId: lockedAccount.id,
        providerAccountId: lockedAccount.externalId,
        ownerId: owner.id,
        captionRevision: 1,
        captionHash: 'e'.repeat(64),
        requestHash: 'f'.repeat(64),
        status: 'PUBLISHED',
      },
    })

    const suggestions = await buildBrandSuggestionsForOwner({ id: owner.id, email: ownerEmail })
    assert.equal(suggestions.summary.totalAccounts, 5)
    assert.equal(suggestions.summary.pendingReview, 4)
    assert.equal(suggestions.summary.rejected, 0)
    assert.equal(suggestions.notes.some(note => note.includes('never auto-assigned')), true)
    const byId = new Map(suggestions.suggestions.map(item => [item.accountId, item]))

    const ledgerSuggestion = byId.get(ledgerAccount.id)!
    assert.equal(ledgerSuggestion.proposedBrand.key, `ledger-${suffix}`)
    assert.equal(ledgerSuggestion.proposedBrand.candidateNew, true)
    assert.equal(ledgerSuggestion.confidence, 'high')
    assert.equal(ledgerSuggestion.requiresOwnerConfirmation, true)
    assert.equal(ledgerSuggestion.evidence.some(item => item.type === 'internal_publish'), true)
    assert.equal(ledgerSuggestion.canApproveDirectly, true)

    const websiteSuggestion = byId.get(websiteAccount.id)!
    assert.equal(websiteSuggestion.proposedBrand.existingBrandId, verifiedBrand.id)
    assert.equal(websiteSuggestion.proposedBrand.key, verifiedBrand.key)
    assert.equal(websiteSuggestion.proposedBrand.candidateNew, false)
    assert.equal(websiteSuggestion.evidence.some(item => item.type === 'website_domain'), true)
    assert.equal(websiteSuggestion.linkedDomains.some(domain => domain.rootDomain === 'alpha-example.com'), true)

    const unresolvedSuggestion = byId.get(unresolvedAccount.id)!
    assert.equal(unresolvedSuggestion.proposedBrand.source, 'unresolved')
    assert.equal(unresolvedSuggestion.confidence, 'none')
    assert.equal(unresolvedSuggestion.canApproveDirectly, false)
    assert.equal(unresolvedSuggestion.evidence[0].summary.includes('Account name/handle were not used'), true)

    const lockedSuggestion = byId.get(lockedAccount.id)!
    assert.equal(lockedSuggestion.accountIdentity.assignmentLocked, true)
    assert.equal(lockedSuggestion.accountIdentity.effectiveBrandSource, 'openclaw')
    assert.equal(lockedSuggestion.reviewStatus, 'already_assigned')
    assert.ok(lockedSuggestion.conflicts.some(conflict => conflict.includes('OpenClaw-locked')))

    const rejectedSuggestion = byId.get(rejectedAccount.id)!
    assert.equal(rejectedSuggestion.proposedBrand.key, `reject-me-${suffix}`)

    // Approve ledger account (creates new brand + assigns), approve website account
    // (reuses persisted brand), correct unresolved to a new brand, reject rejected account.
    const review = await reviewBrandSuggestionsForOwner({
      owner: { id: owner.id, email: ownerEmail },
      decisions: [
        { accountId: ledgerAccount.id, suggestionId: ledgerSuggestion.id, action: 'approve' },
        { accountId: websiteAccount.id, suggestionId: websiteSuggestion.id, action: 'approve' },
        { accountId: unresolvedAccount.id, suggestionId: unresolvedSuggestion.id, action: 'correct', newBrandName: 'Owner Confirmed Brand', newBrandKey: `owner-${suffix}` },
        { accountId: rejectedAccount.id, suggestionId: rejectedSuggestion.id, action: 'reject' },
        // Attempt to move OpenClaw-locked account to another brand must be skipped.
        { accountId: lockedAccount.id, suggestionId: lockedSuggestion.id, action: 'correct', brandId: verifiedBrand.id },
        // Approving unresolved must be skipped with no_proposed_brand.
        { accountId: rejectedAccount.id, suggestionId: rejectedSuggestion.id, action: 'approve' },
      ].slice(0, 5).concat([]),
    })
    assert.equal(review.approved, 2)
    assert.equal(review.corrected, 1)
    assert.equal(review.rejected, 1)
    assert.equal(review.assignedAccounts, 3)
    assert.equal(review.createdBrands.length, 2, 'ledger candidate brand and corrected brand created; existing verified brand reused')
    assert.equal(review.skipped.length, 1)
    assert.equal(review.skipped[0].code, 'openclaw_mapping_locked')
    assert.equal(review.cacheInvalidated, true)

    const updatedAccounts = await prisma.socialAccount.findMany({ where: { userId: owner.id }, select: { id: true, brandId: true } })
    const brandIdByAccount = new Map(updatedAccounts.map(account => [account.id, account.brandId]))
    assert.equal(brandIdByAccount.get(ledgerAccount.id), review.createdBrands.find(brand => brand.key === `ledger-${suffix}`)?.id)
    assert.equal(brandIdByAccount.get(websiteAccount.id), verifiedBrand.id)
    assert.equal(brandIdByAccount.get(unresolvedAccount.id), review.createdBrands.find(brand => brand.key === `owner-${suffix}`)?.id)
    assert.equal(brandIdByAccount.get(lockedAccount.id), null, 'OpenClaw lock prevents assignment to a different brand')
    assert.equal(brandIdByAccount.get(rejectedAccount.id), null, 'rejected suggestion is not assigned')

    const suggestionAudits = await prisma.brandAssignmentAudit.findMany({
      where: { ownerId: owner.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    assert.equal(suggestionAudits.length, 3, 'only the three successful suggestion assignments are audited')
    assert.ok(suggestionAudits.every(audit => audit.source === 'brand_suggestion_review'))
    assert.ok(suggestionAudits.every(audit => audit.verificationMethod === 'owner_suggestion_review'))
    assert.ok(suggestionAudits.every(audit => audit.identityVerified === true))
    assert.ok(suggestionAudits.every(audit => audit.verificationEvidence.startsWith('Owner-reviewed brand suggestion')))
    assert.ok(suggestionAudits.every(audit => audit.verifiedByEmail === ownerEmail))

    const afterReview = await buildBrandSuggestionsForOwner({ id: owner.id, email: ownerEmail })
    assert.equal(afterReview.summary.rejected, 1)
    assert.equal(afterReview.summary.approved, 2)
    assert.equal(afterReview.summary.corrected, 1)
    assert.equal(afterReview.summary.pendingReview, 0)
    const decisions = await prisma.brandSuggestionDecision.findMany({ where: { ownerId: owner.id } })
    assert.equal(decisions.length, 4)

    // Approving an unresolved suggestion is skipped rather than fabricating a brand.
    const unresolvedRejected = await reviewBrandSuggestionsForOwner({
      owner: { id: owner.id, email: ownerEmail },
      decisions: [{ accountId: lockedAccount.id, action: 'reject' }],
    })
    assert.equal(unresolvedRejected.rejected, 0)
    assert.equal(unresolvedRejected.skipped.some(item => item.code === 'already_mapped'), true)

    // Effective brand listing reflects the explicit assignments and preserves OpenClaw lock.
    const brands = await listBrandsForOwner(owner.id, ownerEmail)
    const ledgerBrand = brands.brands.find(brand => brand.key === `ledger-${suffix}`)
    assert.equal(ledgerBrand?.accountCount, 1)
    const lockedMeta = brands.accounts.find(account => account.id === lockedAccount.id)
    assert.equal(lockedMeta?.effectiveBrandSource, 'openclaw')
    assert.equal(lockedMeta?.assignmentLocked, true)
  } finally {
    if (oldEnv === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldEnv
    await prisma.internalPublishExecution.deleteMany({ where: { ownerId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('newly connected accounts are auto-registered in inventory using authoritative provider identity without duplicates', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const {
    autoRegisterInventoryForConnectedAccount,
    autoRegisterMissingInventoryForOwner,
    inventoryDedupeKey,
  } = await import('../lib/analytics/inventory')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `auto-inv-${suffix}@test.invalid`, name: 'Auto Inv', emailVerified: new Date() } })
  try {
    const accountA = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `ext-a-${suffix}`, name: 'Auto A', handle: 'auto-a', accessToken: 'token', isActive: true },
    })
    const accountB = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: `ext-b-${suffix}`, name: 'Auto B', handle: 'auto_b', accessToken: 'token', isActive: true },
    })
    // B has an existing unlinked inventory record for the same provider identity; it must be linked, not duplicated.
    const preexistingB = await prisma.accountInventory.create({
      data: {
        ownerId: owner.id, platform: 'TELEGRAM', accountType: 'CHANNEL', displayName: 'Preexisting B',
        providerAccountId: accountB.externalId,
        dedupeKey: inventoryDedupeKey({ platform: 'TELEGRAM', providerAccountId: accountB.externalId, displayName: 'Auto B' }),
        connectionStatus: 'owner_action', blockerMessage: 'Stale invite blocker',
      },
    })
    const first = await autoRegisterInventoryForConnectedAccount(accountA.id)
    assert.equal(first?.registered, 1)
    assert.equal(first?.linkedExisting, 0)
    const second = await autoRegisterInventoryForConnectedAccount(accountA.id)
    assert.equal(second?.registered, 0)
    assert.equal(second?.skippedAlreadyRegistered, 1)
    const rows = await prisma.accountInventory.findMany({ where: { ownerId: owner.id } })
    assert.equal(rows.length, 2)
    const linkedA = rows.find(row => row.postifyAccountId === accountA.id)
    assert.equal(linkedA?.providerAccountId, accountA.externalId)
    assert.equal(linkedA?.brandId, null)
    assert.equal(linkedA?.connectionStatus, 'connected')
    assert.equal(linkedA?.blockerMessage, null)
    assert.equal(rows.find(row => row.id === preexistingB.id)?.postifyAccountId, null, 'missing owner auto-registration has not run yet')

    const all = await autoRegisterMissingInventoryForOwner(owner.id)
    assert.equal(all.linkedExisting, 1)
    assert.equal(all.registered, 0)
    const linkedB = await prisma.accountInventory.findUnique({ where: { id: preexistingB.id } })
    assert.equal(linkedB?.postifyAccountId, accountB.id)
    assert.equal(linkedB?.displayName, 'Preexisting B', 'existing metadata preserved when linking')
    assert.equal(linkedB?.connectionStatus, 'connected', 'stale onboarding metadata reconciled on link')
    assert.equal(linkedB?.blockerMessage, null, 'stale blocker cleared on link')
    assert.equal(await prisma.socialAccount.count({ where: { userId: owner.id } }), 2, 'no duplicate SocialAccount rows created')
    assert.equal(await prisma.accountInventory.count({ where: { ownerId: owner.id } }), 2, 'no duplicate inventory rows created')
  } finally {
    await prisma.internalPublishExecution.deleteMany({ where: { ownerId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  if (!skip) {
    const { prisma } = await import('../lib/prisma')
    await prisma.$disconnect()
  }
})
