#!/usr/bin/env node
/**
 * POSTIFY-BRAND-UX-01 idempotent production backfill.
 *
 * Safe to run automatically from docker-entrypoint.sh after `prisma migrate
 * deploy` and safe to re-run manually at any time:
 * - Persists Brand metadata rows for existing OpenClaw effective brands using
 *   the exact immutable keys (never duplicates keys, never changes OpenClaw mappings).
 * - Preserves owner-customised metadata on existing Brand rows; fills only missing defaults.
 * - Links existing connected-account inventory records to the brand that owns
 *   the authoritative OpenClaw mapping only; never assigns unclassified accounts
 *   and never rewrites SocialAccount.brandId for OpenClaw accounts.
 * - Registers known unconnected AppLabx/9cv9 onboarding candidates in
 *   AccountInventory (no SocialAccount/token is created and no provider state changes).
 *   Existing candidate rows are never overwritten on re-run, so owner edits survive.
 */
import { PrismaClient, Prisma } from '@prisma/client'

const prisma = new PrismaClient()
const BRAND_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/

const SEED = {
  '9cv9': {
    name: '9cv9', website: 'https://9cv9.com', blogSource: 'https://blog.9cv9.com/feed/',
    logoUrl: '/brand-logos/9cv9.png', primaryColor: '#6c5ce7',
    brandVoice: 'Professional, factual and practical. Career and technology insights without hype.',
    defaultHashtags: ['#9cv9', '#Careers', '#Technology'], sortOrder: 10,
  },
  'applabx': {
    name: 'AppLabx', website: 'https://applabx.com', blogSource: 'https://blog.applabx.com/feed/',
    logoUrl: '/brand-logos/applabx.png', primaryColor: '#7c6eff',
    brandVoice: 'Professional, factual, informative and practical. Digital marketing, SEO, GEO and product development.',
    defaultHashtags: ['#AppLabx', '#DigitalMarketing', '#SEO'], sortOrder: 20,
  },
  'invest-vietnam': {
    name: 'Invest Vietnam', logoUrl: '/brand-logos/invest-vietnam.png', primaryColor: '#0f766e',
    brandVoice: 'Informative and trustworthy. Practical investment and market entry guidance for Vietnam.',
    defaultHashtags: ['#InvestVietnam', '#VietnamBusiness'], sortOrder: 30,
  },
  'urbancv': {
    name: 'UrbanCV', website: 'https://urbancv.com', logoUrl: '/brand-logos/urbancv.png', primaryColor: '#2563eb',
    brandVoice: 'Friendly, clear and career-focused. Help professionals present their best work.',
    defaultHashtags: ['#UrbanCV', '#CVTips', '#CareerGrowth'], sortOrder: 40,
  },
  'jobsrefer': {
    name: 'Jobsrefer', logoUrl: '/brand-logos/jobsrefer.png', primaryColor: '#e67e22',
    brandVoice: 'Helpful, direct and people-first. Referral-led hiring insights for employers and candidates.',
    defaultHashtags: ['#Jobsrefer', '#Hiring', '#Referrals'], sortOrder: 50,
  },
  'gils-product-studio': {
    name: "Gil's Product Studio", primaryColor: '#334155',
    brandVoice: 'Thoughtful, candid and product-led. Notes from building useful software.',
    defaultHashtags: ['#ProductStudio', '#ProductDesign'], sortOrder: 60,
  },
  'sunnyanhanh': {
    name: 'Sunny & AnhAnh', primaryColor: '#db2777',
    brandVoice: 'Warm, creative and personal. Behind-the-scenes stories and production updates.',
    defaultHashtags: ['#SunnyAnhAnh', '#Production'], sortOrder: 70,
  },
  'nghe-dev': {
    name: 'Nghe Dev', primaryColor: '#0d9488',
    brandVoice: 'Technical, concise and community-minded. Practical notes for software developers.',
    defaultHashtags: ['#NgheDev', '#DevCommunity', '#SoftwareEngineering'], sortOrder: 80,
  },
  'ao-dai-store': {
    name: 'Ao Dai Store', primaryColor: '#be123c',
    brandVoice: 'Elegant, warm and detail-oriented. Traditional Vietnamese craft with a modern voice.',
    defaultHashtags: ['#AoDai', '#VietnameseCraft'], sortOrder: 90,
  },
  'postify': {
    name: 'Postify', website: 'https://postify.applabx.com', primaryColor: '#7c6eff',
    brandVoice: 'Clear, efficient and product-focused. Practical multi-platform publishing updates.',
    defaultHashtags: ['#Postify', '#SocialMediaManagement'], sortOrder: 100,
  },
}

const CANDIDATES = [
  // AppLabx — authoritative OC-SOCIAL-09/09A statuses (inventory only; no SocialAccount created).
  {
    ownerKey: 'applabx', platform: 'FACEBOOK', accountType: 'PAGE', displayName: 'AppLabx Page',
    handle: '1656709764567789', profileUrl: 'https://www.facebook.com/applabx/', providerAccountId: '1656709764567789',
    connectionStatus: 'externally_blocked',
    blockerMessage: 'Meta business portfolio AppLabx (1120587641367329) is restricted since 2020-11-14 including “Can’t add or share Pages”. Page access cannot be shared with the Postify Meta app.',
    notes: 'Official AppLabx Facebook Page candidate; Meta portfolio restriction blocks OAuth asset access.',
  },
  {
    ownerKey: 'applabx', platform: 'INSTAGRAM', accountType: 'PERSONAL', displayName: 'AppLabx',
    handle: '@applabx.official', profileUrl: 'https://www.instagram.com/applabx.official/', providerAccountId: '17841403111703345',
    connectionStatus: 'externally_blocked',
    blockerMessage: 'Linked to the restricted AppLabx Meta business portfolio (1120587641367329); Facebook-Login-via-Page cannot access it and Postify has no Instagram Login connector.',
    notes: 'Official Instagram @applabx.official; legacy @applabx.co does not exist.',
  },
  {
    ownerKey: 'applabx', platform: 'THREADS', accountType: 'PERSONAL', displayName: 'AppLabx',
    handle: '@applabx.official', profileUrl: 'https://www.threads.com/@applabx.official', providerAccountId: null,
    connectionStatus: 'owner_action',
    blockerMessage: 'Postify Threads Tester invitation has been sent to @applabx.official. Accept it in Threads → Website permissions → Invites, then connect Threads from Postify while signed in as @applabx.official.',
    notes: 'Existing Postify Threads app reused; tester invitation pending acceptance.',
  },
  {
    ownerKey: 'applabx', platform: 'BLUESKY', accountType: 'PERSONAL', displayName: 'AppLabx',
    handle: 'applabx.bsky.social', profileUrl: 'https://bsky.app/profile/applabx.bsky.social', providerAccountId: 'did:plc:znkkjfonq4xmztm6zp3xuj7f',
    connectionStatus: 'owner_action',
    blockerMessage: 'Create a dedicated App Password for applabx.bsky.social in Bluesky settings and enter it directly in Postify → Accounts → Bluesky. Never share the password in chat or logs.',
    notes: 'Official AppLabx Bluesky account verified via public profile/content.',
  },
  {
    ownerKey: 'applabx', platform: 'PINTEREST', accountType: 'PAGE', displayName: 'AppLabx',
    handle: 'applabx', profileUrl: 'https://www.pinterest.com/applabx/', providerAccountId: 'applabx',
    connectionStatus: 'externally_blocked',
    blockerMessage: 'Existing Pinterest developer app Postify by 9cv9 (ID 1660218) is Trial access pending; app secret and redirect URI editing are unavailable and PINTEREST_CLIENT_ID/SECRET are not configured.',
    notes: 'Official AppLabx Pinterest profile candidate; waiting on existing provider application approval.',
  },
  {
    ownerKey: 'applabx', platform: 'YOUTUBE', accountType: 'CHANNEL', displayName: 'AppLabx Digital Marketing',
    handle: '@applabx.marketing', profileUrl: 'https://www.youtube.com/@applabx.marketing', providerAccountId: 'UCZWVyqUebbau8vbJRfTxSUQ',
    connectionStatus: 'setup_required',
    blockerMessage: 'YouTube connector setup is deferred; Google OAuth credentials are not configured on this server.',
    notes: 'Original AppLabx channel candidate; no connector development in current scope.',
  },
  {
    ownerKey: 'applabx', platform: 'TIKTOK', accountType: 'PERSONAL', displayName: 'AppLabx Digital AI Agency',
    handle: '@applabx', profileUrl: 'https://www.tiktok.com/@applabx', providerAccountId: 'applabx',
    connectionStatus: 'setup_required',
    blockerMessage: 'TikTok connector setup is deferred; developer credentials are not configured on this server.',
    notes: 'TikTok account candidate; no connector development in current scope.',
  },
  {
    ownerKey: 'applabx', platform: 'TELEGRAM', accountType: 'CHANNEL', displayName: 'AppLabx channel (proposed)',
    handle: '@applabx_official', profileUrl: 'https://t.me/applabx_official', providerAccountId: null,
    connectionStatus: 'setup_required',
    blockerMessage: 'No official AppLabx Telegram broadcast channel exists. Owner approval is required before creating @applabx_official and connecting a bot.',
    notes: 'Existing @applabx is a user account and must remain untouched.',
  },
  {
    ownerKey: 'applabx', platform: 'TUMBLR', accountType: 'BLOG', displayName: 'AppLabx blog (proposed)',
    handle: 'applabx.tumblr.com', profileUrl: 'https://applabx.tumblr.com/', providerAccountId: null,
    connectionStatus: 'setup_required',
    blockerMessage: 'No existing AppLabx Tumblr blog was found. Owner approval is required before creating a new blog.',
    notes: 'Proposed blog username; do not create without explicit owner approval.',
  },
  {
    ownerKey: 'applabx', platform: 'TWITTER', accountType: 'PERSONAL', displayName: 'AppLabx',
    handle: '@applabx_com', profileUrl: 'https://x.com/applabx_com', providerAccountId: 'applabx_com',
    connectionStatus: 'deferred',
    blockerMessage: 'X publishing is deferred under FREE_ONLY; no free API write tier is available. Owner-manual only.',
    notes: 'Website @applabx_co link is stale; active account is @applabx_com.',
  },
  // 9cv9 — documented external blockers preserved for the Accounts view.
  {
    ownerKey: '9cv9', platform: 'FACEBOOK', accountType: 'PAGE', displayName: '9cv9 Official (restricted Page)',
    handle: '595231040652694', profileUrl: 'https://www.facebook.com/9cv9.official/', providerAccountId: '595231040652694',
    connectionStatus: 'externally_blocked',
    blockerMessage: 'Owned by Meta business portfolio 9cv9 (Vietnam) (243623722887017), permanently restricted since 2021-05-18 including “Can’t add or share Pages”. Connected permitted alternative is 9cv9 Singapore.',
    notes: 'Official 9cv9 Page remains owner-manual via Meta Business Suite; not connected.',
  },
  {
    ownerKey: '9cv9', platform: 'PINTEREST', accountType: 'PAGE', displayName: '9cv9',
    handle: '9cv9official', profileUrl: 'https://www.pinterest.com/9cv9official/', providerAccountId: '9cv9official',
    connectionStatus: 'externally_blocked',
    blockerMessage: 'Existing Pinterest developer app Postify by 9cv9 (ID 1660218) is Trial access pending; app secret and redirect URI editing are unavailable and PINTEREST_CLIENT_ID/SECRET are not configured.',
    notes: 'Official 9cv9 Pinterest candidate; waiting on existing provider application approval.',
  },
  {
    ownerKey: '9cv9', platform: 'TWITTER', accountType: 'PERSONAL', displayName: '9cv9',
    handle: '@9cv9_Official', profileUrl: 'https://x.com/9cv9_Official', providerAccountId: '9cv9_Official',
    connectionStatus: 'deferred',
    blockerMessage: 'X publishing is deferred under FREE_ONLY; no free API write tier is available. Owner-manual only.',
    notes: 'Existing owner-manual X account.',
  },
]

function parseAllowlist(rawValue) {
  const raw = (rawValue ?? '').trim()
  if (!raw) {
    throw new Error('POSTIFY_INTERNAL_BRANDS is missing or empty; refusing to run the brand backfill without authoritative mappings.')
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('POSTIFY_INTERNAL_BRANDS is not valid JSON; refusing to run the brand backfill.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('POSTIFY_INTERNAL_BRANDS must be a JSON object; refusing to run the brand backfill.')
  }
  const entries = []
  for (const [key, cfg] of Object.entries(parsed)) {
    if (!BRAND_KEY.test(key)) continue
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue
    const ownerEmail = typeof cfg.ownerEmail === 'string' ? cfg.ownerEmail.trim().toLowerCase() : ''
    if (!ownerEmail) continue
    const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : []
    entries.push({ key, ownerEmail, accounts })
  }
  if (entries.length === 0) {
    throw new Error('POSTIFY_INTERNAL_BRANDS contains no valid brand mappings with an ownerEmail; refusing to run the brand backfill.')
  }
  return { parsed, entries }
}

function safeBrandDefaults(current, seed) {
  const data = {}
  if (current.name === current.key && seed.name && seed.name !== current.key) data.name = seed.name
  if (!current.website && seed.website) data.website = seed.website
  if (!current.blogSource && seed.blogSource) data.blogSource = seed.blogSource
  if (!current.logoUrl && seed.logoUrl) data.logoUrl = seed.logoUrl
  if (current.primaryColor === '#7c6eff' && seed.primaryColor && seed.primaryColor !== '#7c6eff') data.primaryColor = seed.primaryColor
  if (!current.brandVoice && seed.brandVoice) data.brandVoice = seed.brandVoice
  if ((current.defaultHashtags?.length ?? 0) === 0 && seed.defaultHashtags) data.defaultHashtags = seed.defaultHashtags
  if (current.sortOrder === 0 && seed.sortOrder) data.sortOrder = seed.sortOrder
  return data
}

async function persistBrand(key, owner, seed) {
  const existing = await prisma.brand.findUnique({ where: { key } })
  if (existing) {
    if (existing.ownerId !== owner.id) {
      throw new Error(`Brand key ${key} already exists for a different owner; refusing to modify.`)
    }
    const patch = safeBrandDefaults(existing, seed)
    const brand = Object.keys(patch).length > 0
      ? await prisma.brand.update({ where: { id: existing.id }, data: patch })
      : existing
    return { brand, created: false }
  }
  try {
    const brand = await prisma.brand.create({
      data: {
        key, name: seed.name ?? key, ownerId: owner.id,
        website: seed.website ?? null, blogSource: seed.blogSource ?? null,
        logoUrl: seed.logoUrl ?? null, primaryColor: seed.primaryColor ?? '#7c6eff',
        brandVoice: seed.brandVoice ?? null, defaultHashtags: seed.defaultHashtags ?? [],
        sortOrder: seed.sortOrder ?? 0,
      },
    })
    return { brand, created: true }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // Another replica ran the idempotent backfill concurrently.
      const raced = await prisma.brand.findUnique({ where: { key } })
      if (!raced) throw error
      if (raced.ownerId !== owner.id) {
        throw new Error(`Brand key ${key} already exists for a different owner; refusing to modify.`)
      }
      return { brand: raced, created: false }
    }
    throw error
  }
}

function candidateDedupeKey(candidate) {
  return `candidate:${candidate.ownerKey}:${candidate.platform.toLowerCase()}:${candidate.providerAccountId || candidate.handle || candidate.displayName}`.toLowerCase().slice(0, 180)
}

function candidateFields(candidate) {
  return {
    accountType: candidate.accountType,
    displayName: candidate.displayName,
    handle: candidate.handle,
    profileUrl: candidate.profileUrl,
    providerAccountId: candidate.providerAccountId,
    notes: candidate.notes,
    connectionStatus: candidate.connectionStatus,
    blockerMessage: candidate.blockerMessage,
  }
}

async function main() {
  const { entries } = parseAllowlist(process.env.POSTIFY_INTERNAL_BRANDS)

  const ownerByEmail = new Map()
  const ownerIds = new Set()
  for (const entry of entries) {
    if (ownerByEmail.has(entry.ownerEmail)) continue
    const owner = await prisma.user.findFirst({
      where: { email: { equals: entry.ownerEmail, mode: 'insensitive' } },
      select: { id: true, email: true },
    })
    if (!owner) {
      throw new Error(`No owner account found for POSTIFY_INTERNAL_BRANDS entry ownerEmail=${entry.ownerEmail}; refusing to continue.`)
    }
    ownerByEmail.set(entry.ownerEmail, owner)
    ownerIds.add(owner.id)
  }

  const summary = {
    brandsCreated: [], brandsExisting: [], owners: [],
    inventoryLinked: 0, inventoryPreservedUnclassified: 0,
    inventoryMetadataReconciled: 0,
    candidatesCreated: [], candidatesExisting: [], candidatesLinkedToExistingInventory: [],
    candidatesSkippedConnected: [],
  }

  const brandByKey = new Map()
  for (const entry of entries) {
    const owner = ownerByEmail.get(entry.ownerEmail)
    if (!summary.owners.includes(owner.email)) summary.owners.push(owner.email)
    const seed = SEED[entry.key] ?? { name: entry.key }
    const { brand, created } = await persistBrand(entry.key, owner, seed)
    brandByKey.set(entry.key, { brand, owner })
    if (created) summary.brandsCreated.push(entry.key)
    else summary.brandsExisting.push(entry.key)

    // Reconcile inventory records for existing connected accounts mapped by OpenClaw.
    for (const account of entry.accounts) {
      if (!account?.postifyAccountId) continue
      const updated = await prisma.accountInventory.updateMany({
        where: { ownerId: owner.id, postifyAccountId: account.postifyAccountId, brandId: null },
        data: { brandId: brand.id },
      })
      summary.inventoryLinked += updated.count
    }
  }

  // Report unclassified accounts (never auto-assigned).
  const [allAccounts, ownerBrands] = await Promise.all([
    prisma.socialAccount.findMany({
      where: { userId: { in: [...ownerIds] } },
      select: { id: true, name: true, platform: true, isActive: true, brandId: true },
    }),
    prisma.brand.findMany({
      where: { ownerId: { in: [...ownerIds] } },
      select: { key: true, sortOrder: true, name: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
  ])
  const mappedAccountIds = new Set(entries.flatMap(entry => entry.accounts.map(account => account?.postifyAccountId).filter(Boolean)))
  const mappedAccounts = allAccounts.filter(account => mappedAccountIds.has(account.id))
  const explicitlyAssignedUnmapped = allAccounts.filter(account => account.brandId && !mappedAccountIds.has(account.id))
  const unclassifiedAccounts = allAccounts.filter(account => !account.brandId && !mappedAccountIds.has(account.id))
  summary.inventoryPreservedUnclassified = unclassifiedAccounts.length
  summary.reconciliation = {
    totalAccounts: allAccounts.length,
    authoritativeMappedAccounts: mappedAccounts.length,
    explicitlyAssignedUnmappedAccounts: explicitlyAssignedUnmapped.length,
    unclassifiedAccounts: unclassifiedAccounts.length,
    unclassifiedDetails: unclassifiedAccounts.map(account => ({ name: account.name, platform: account.platform, active: account.isActive })),
    persistedBrands: ownerBrands.length,
    persistedBrandKeys: ownerBrands.map(brand => brand.key),
  }

  // Upsert onboarding/blocker candidates only for brands whose persisted row
  // exists. Existing candidate rows are never overwritten (owner edits survive
  // re-runs) and matching existing inventory rows are enriched instead of duplicated.
  for (const candidate of CANDIDATES) {
    const target = brandByKey.get(candidate.ownerKey)
    if (!target) continue
    const { brand, owner } = target
    // Never re-seed an onboarding candidate for an account that is already
    // connected (linked inventory rows change dedupeKey, so the candidate key
    // alone is not enough to detect prior connection).
    const candidateHandle = String(candidate.handle || '').replace(/^@+/, '').trim()
    const connectedIdentity = [
      ...(candidate.providerAccountId ? [{ externalId: candidate.providerAccountId }] : []),
      ...(candidateHandle ? [{ handle: { equals: candidateHandle, mode: 'insensitive' } }] : []),
    ]
    if (connectedIdentity.length > 0) {
      const connected = await prisma.socialAccount.findFirst({
        where: { userId: owner.id, platform: candidate.platform, OR: connectedIdentity },
        select: { id: true },
      })
      if (connected) {
        summary.candidatesSkippedConnected.push(`${candidate.platform.toLowerCase()}:${connected.id}`)
        continue
      }
    }
    const dedupeKey = candidateDedupeKey(candidate)
    const existing = await prisma.accountInventory.findUnique({
      where: { ownerId_platform_dedupeKey: { ownerId: owner.id, platform: candidate.platform, dedupeKey } },
      select: { id: true, brandId: true },
    })
    if (existing) {
      summary.candidatesExisting.push(dedupeKey)
      if (!existing.brandId) {
        await prisma.accountInventory.update({ where: { id: existing.id }, data: { brandId: brand.id } })
      }
      continue
    }

    // Look for an existing unconnected inventory row for the same profile that
    // predates this backfill; enrich it instead of creating a duplicate.
    const matchOr = []
    if (candidate.providerAccountId) matchOr.push({ providerAccountId: candidate.providerAccountId })
    if (candidate.profileUrl) matchOr.push({ profileUrl: candidate.profileUrl })
    if (candidate.handle) matchOr.push({ handle: candidate.handle })
    const matched = matchOr.length > 0
      ? await prisma.accountInventory.findFirst({
          where: { ownerId: owner.id, platform: candidate.platform, postifyAccountId: null, OR: matchOr },
          select: { id: true, brandId: true, connectionStatus: true, displayName: true, accountType: true, handle: true, profileUrl: true, providerAccountId: true, notes: true, blockerMessage: true },
        })
      : null
    if (matched) {
      summary.candidatesExisting.push(dedupeKey)
      summary.candidatesLinkedToExistingInventory.push(dedupeKey)
      if (!matched.brandId && (matched.connectionStatus ?? 'connect_available') === 'connect_available') {
        await prisma.accountInventory.update({
          where: { id: matched.id },
          data: {
            brandId: brand.id,
            connectionStatus: candidate.connectionStatus,
            blockerMessage: matched.blockerMessage ?? candidate.blockerMessage,
            accountType: matched.accountType ?? candidate.accountType,
            handle: matched.handle ?? candidate.handle,
            profileUrl: matched.profileUrl ?? candidate.profileUrl,
            providerAccountId: matched.providerAccountId ?? candidate.providerAccountId,
            notes: matched.notes ?? candidate.notes,
          },
        })
      }
      continue
    }

    try {
      await prisma.accountInventory.create({
        data: {
          ownerId: owner.id,
          brandId: brand.id,
          platform: candidate.platform,
          dedupeKey,
          ...candidateFields(candidate),
          isArchived: false,
        },
      })
      summary.candidatesCreated.push(dedupeKey)
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        summary.candidatesExisting.push(dedupeKey)
      } else {
        throw error
      }
    }
  }

  // Linked inventory records represent connected accounts; clear stale
  // onboarding candidate status/blockers. Unlinked candidate rows (including
  // owner-edited blockers) are never touched.
  const reconciledMetadata = await prisma.accountInventory.updateMany({
    where: {
      postifyAccountId: { not: null },
      OR: [
        { connectionStatus: { in: ['owner_action', 'externally_blocked', 'setup_required', 'deferred'] } },
        { blockerMessage: { not: null } },
      ],
    },
    data: { connectionStatus: 'connected', blockerMessage: null },
  })
  summary.inventoryMetadataReconciled = reconciledMetadata.count

  console.log(JSON.stringify({ ok: true, backfill: 'POSTIFY-BRAND-UX-01', ...summary }, null, 2))
}

main()
  .catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
