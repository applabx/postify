import { prisma } from '../prisma'
import { parseInternalBrands, resolveBrandGroups, type BrandGroup } from './brands'
import { evaluateAccountCapability, PROVIDER_CAPABILITIES, providerKeyForAccount } from './providers'
import type {
  AnalyticsAccountCoverageSummary,
  AnalyticsPortfolioEntry,
  AnalyticsPortfolioResponse,
  PortfolioCoverageFilter,
} from './contracts'
import type { ProviderAnalyticsKey } from './types'

export const EXPECTED_METRIC_KEYS: Record<ProviderAnalyticsKey, string[]> = {
  LINKEDIN_PAGE: ['FOLLOWERS', 'IMPRESSIONS', 'ENGAGEMENTS'],
  LINKEDIN_PERSONAL: ['IMPRESSIONS', 'ENGAGEMENTS'],
  INSTAGRAM: ['FOLLOWERS', 'CONTENT_VIEWS', 'ENGAGEMENTS'],
  FACEBOOK_PAGE: ['FOLLOWERS', 'IMPRESSIONS'],
  THREADS: ['FOLLOWERS', 'CONTENT_VIEWS', 'ENGAGEMENTS'],
  PINTEREST: ['FOLLOWERS', 'IMPRESSIONS', 'SAVES'],
  YOUTUBE: ['FOLLOWERS', 'VIDEO_VIEWS', 'LIKES'],
  TIKTOK: ['FOLLOWERS', 'LIKES', 'VIDEO_VIEWS'],
  BLUESKY: ['FOLLOWERS', 'LIKES', 'COMMENTS', 'SHARES'],
  TELEGRAM: ['FOLLOWERS'],
  TWITTER: ['FOLLOWERS', 'LIKES'],
  TUMBLR: ['FOLLOWERS', 'ENGAGEMENTS'],
}

const PROVIDER_LATENCY_HOURS: Record<ProviderAnalyticsKey, number> = {
  LINKEDIN_PAGE: 24,
  LINKEDIN_PERSONAL: 24,
  INSTAGRAM: 48,
  FACEBOOK_PAGE: 48,
  THREADS: 24,
  PINTEREST: 24,
  YOUTUBE: 72,
  TIKTOK: 24,
  BLUESKY: 4,
  TELEGRAM: 4,
  TWITTER: 24,
  TUMBLR: 8,
}

export function staleThresholdHours(
  providerKey: ProviderAnalyticsKey | null,
  syncFrequencyMinutes: number | null | undefined,
  env: Record<string, string | undefined> = process.env,
): number {
  const override = Number(env.ANALYTICS_STALE_HOURS)
  if (Number.isFinite(override) && override > 0) return override
  const frequencyHours = Math.max(15, syncFrequencyMinutes && Number.isFinite(syncFrequencyMinutes) ? syncFrequencyMinutes : 360) / 60
  const latency = providerKey ? PROVIDER_LATENCY_HOURS[providerKey] : 24
  return Math.max(frequencyHours * 2, latency)
}

export function portfolioStatuses(entry: AnalyticsPortfolioEntry): PortfolioCoverageFilter[] {
  const statuses: PortfolioCoverageFilter[] = []
  if (entry.isArchived) statuses.push('archived')
  if (entry.analyticsActive) statuses.push('analytics_active')
  if (entry.requiresPermissions) statuses.push('requires_permissions')
  if (entry.awaitingConnection) statuses.push('awaiting_connection')
  if (entry.staleAnalytics) statuses.push('stale')
  if (entry.partialMetricCoverage) statuses.push('partial_coverage')
  if (entry.unsupported) statuses.push('unsupported')
  if (entry.policyPaused) statuses.push('policy_paused')
  return statuses
}

export function summarizeCoverage(entries: AnalyticsPortfolioEntry[]): AnalyticsAccountCoverageSummary {
  const activeEntries = entries.filter(entry => !entry.isArchived)
  const connectedWithoutInventory = activeEntries.filter(entry => entry.connected && !entry.inventoryRecorded).length
  const notes = [
    'Connected accounts are included automatically. Unconnected accounts appear only after being added to the account inventory.',
  ]
  if (connectedWithoutInventory > 0) {
    notes.push(`${connectedWithoutInventory} connected account${connectedWithoutInventory === 1 ? ' is' : 's are'} not yet linked to an inventory record.`)
  } else if (activeEntries.some(entry => entry.connected)) {
    notes.push('Every connected account is registered in the inventory.')
  }
  return {
    brandsTotal: new Set(activeEntries.map(entry => entry.brandId).filter((id): id is string => typeof id === 'string' && id.length > 0 && !id.startsWith('default:'))).size,
    inventoryRecordsTotal: activeEntries.filter(entry => entry.inventoryRecorded).length,
    registeredAccountsTotal: activeEntries.length,
    connectedAccountsTotal: activeEntries.filter(entry => entry.connected).length,
    publishingConnected: activeEntries.filter(entry => entry.publishingConnected).length,
    analyticsActive: activeEntries.filter(entry => entry.analyticsActive).length,
    requiresPermissions: activeEntries.filter(entry => entry.requiresPermissions).length,
    awaitingConnection: activeEntries.filter(entry => entry.awaitingConnection).length,
    staleAnalytics: activeEntries.filter(entry => entry.staleAnalytics).length,
    partialMetricCoverage: activeEntries.filter(entry => entry.partialMetricCoverage).length,
    unsupportedAccounts: activeEntries.filter(entry => entry.unsupported).length,
    policyPausedAccounts: activeEntries.filter(entry => entry.policyPaused).length,
    connectedAccountsWithoutInventory: connectedWithoutInventory,
    inventoryIncomplete: connectedWithoutInventory > 0,
    notes,
  }
}

interface LoadedAccount {
  id: string
  userId: string
  platform: string
  accountType: string
  externalId: string
  name: string
  handle: string | null
  avatarUrl: string | null
  pageId: string | null
  accessToken: string
  refreshToken: string | null
  pageToken: string | null
  tokenExpiry: Date | null
  scopes: string[]
  isActive: boolean
  brandId: string | null
  createdAt: Date
  updatedAt: Date
}

export interface PortfolioLoadOptions {
  env?: Record<string, string | undefined>
  now?: Date
}

export interface PortfolioLoadResult {
  generatedAt: string
  entries: AnalyticsPortfolioEntry[]
  summary: AnalyticsAccountCoverageSummary
  brands: Array<{ id: string; key: string; name: string; accountCount: number }>
  assignableBrands: Array<{ id: string; key: string; name: string }>
  platforms: string[]
}

/**
 * Builds the combined portfolio of connected SocialAccount rows and unlinked
 * account inventory records. Never returns credential material.
 */
export async function loadPortfolioForOwner(
  owner: { id: string; email?: string | null },
  options: PortfolioLoadOptions = {},
): Promise<PortfolioLoadResult> {
  const env = options.env ?? process.env
  const now = options.now ?? new Date()
  const [brandRows, rawAccounts, inventoryRows, states, latestRuns, metricRows] = await Promise.all([
    prisma.brand.findMany({
      where: { ownerId: owner.id },
      select: { id: true, key: true, name: true, ownerId: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, avatarUrl: true, pageId: true, accessToken: true,
        refreshToken: true, pageToken: true, tokenExpiry: true, scopes: true,
        isActive: true, brandId: true, createdAt: true, updatedAt: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
    prisma.accountInventory.findMany({
      where: { ownerId: owner.id },
      orderBy: [{ isArchived: 'asc' }, { displayName: 'asc' }, { id: 'asc' }],
    }),
    prisma.analyticsSyncState.findMany({
      where: { socialAccount: { userId: owner.id } },
      select: {
        socialAccountId: true, enabled: true, syncFrequencyMinutes: true,
        lastAttemptAt: true, lastSuccessAt: true, backfillStatus: true,
        backfillCompletedAt: true,
      },
    }),
    prisma.$queryRaw<Array<{ socialAccountId: string; status: string }>>`
      SELECT DISTINCT ON (r."socialAccountId") r."socialAccountId", r.status::text AS status
      FROM "AnalyticsSyncRun" r
      JOIN "SocialAccount" a ON a.id = r."socialAccountId"
      WHERE a."userId" = ${owner.id}
      ORDER BY r."socialAccountId", r."startedAt" DESC, r.id DESC
    `,
    prisma.$queryRaw<Array<{ socialAccountId: string; metricKeys: string[] }>>`
      SELECT x."socialAccountId", array_agg(DISTINCT x."metricKey")::text[] AS "metricKeys"
      FROM (
        SELECT m."socialAccountId", m."metricKey"
        FROM "MetricDailyAggregate" m
        WHERE m."socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${owner.id})
        UNION
        SELECT s."socialAccountId", s."metricKey"
        FROM "AccountMetricSnapshot" s
        WHERE s."socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${owner.id})
        UNION
        SELECT c."socialAccountId", cm."metricKey"
        FROM "ContentMetricSnapshot" cm
        JOIN "AnalyticsContent" c ON c.id = cm."contentId"
        WHERE c."socialAccountId" IN (SELECT id FROM "SocialAccount" WHERE "userId" = ${owner.id})
      ) x
      GROUP BY x."socialAccountId"
    `,
  ])

  const accounts: LoadedAccount[] = rawAccounts.map(account => ({
    ...account,
    platform: String(account.platform),
    accountType: String(account.accountType),
  }))
  const brandGroups = resolveBrandGroups({
    ownerId: owner.id,
    ownerEmail: owner.email,
    brands: brandRows,
    accounts: accounts.map(account => ({
      id: account.id,
      userId: account.userId,
      platform: account.platform,
      accountType: account.accountType,
      name: account.name,
      handle: account.handle,
      externalId: account.externalId,
      brandId: account.brandId,
    })),
    internalBrands: parseInternalBrands(env),
  })
  const accountBrandByAccount = new Map<string, BrandGroup>()
  for (const group of brandGroups) {
    for (const accountId of group.accountIds) accountBrandByAccount.set(accountId, group)
  }
  const brandById = new Map(brandRows.map(brand => [brand.id, brand]))
  const accountById = new Map(accounts.map(account => [account.id, account]))
  const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
  const runByAccount = new Map(latestRuns.map(run => [run.socialAccountId, run.status]))
  const metricByAccount = new Map(metricRows.map(row => [row.socialAccountId, row.metricKeys ?? []]))
  const inventoryByAccount = new Map<string, (typeof inventoryRows)[number]>()
  for (const record of inventoryRows) {
    if (record.postifyAccountId) inventoryByAccount.set(record.postifyAccountId, record)
  }
  const entries: AnalyticsPortfolioEntry[] = []

  function baseEntry(input: {
    id: string
    inventoryId: string | null
    account: LoadedAccount | null
    inventory: (typeof inventoryRows)[number] | null
  }): AnalyticsPortfolioEntry {
    const { account, inventory } = input
    const platform = account ? account.platform : String(inventory!.platform)
    const accountType = account ? account.accountType : String(inventory!.accountType)
    const providerKey = providerKeyForAccount({ platform, accountType })
    const capability = providerKey ? PROVIDER_CAPABILITIES[providerKey] : null
    const evaluation = account ? evaluateAccountCapability({ ...account }, env) : null
    let brandGroup: BrandGroup | null = null
    if (account) brandGroup = accountBrandByAccount.get(account.id) ?? null
    else if (inventory?.brandId) {
      const brand = brandById.get(inventory.brandId)
      if (brand) {
        brandGroup = {
          id: brand.id,
          key: brand.key,
          name: brand.name,
          source: 'explicit',
          ownerId: owner.id,
          accountIds: [],
        }
      }
    }
    const state = account ? stateByAccount.get(account.id) : null
    const metricKeys = account ? (metricByAccount.get(account.id) ?? []) : []
    const hasAnalyticsData = metricKeys.length > 0
    const expectedMetricKeys = providerKey ? (EXPECTED_METRIC_KEYS[providerKey] ?? []) : []
    const missingMetricKeys = expectedMetricKeys.filter(key => !metricKeys.includes(key))
    const connected = Boolean(account)
    const tokenExpired = Boolean(account?.tokenExpiry && account.tokenExpiry.getTime() <= now.getTime())
    const publishingStatus = !connected
      ? 'awaiting_connection'
      : !account!.isActive
        ? 'inactive'
        : tokenExpired ? 'reconnect_required' : 'connected'
    const publishingConnected = Boolean(connected && account!.isActive)
    const policyPaused = providerKey === 'FACEBOOK_PAGE' || providerKey === 'TWITTER'
    const unsupported = !providerKey || !capability
    const permissionStatuses = new Set([
      'missing_scope', 'missing_credentials', 'missing_configuration',
      'missing_identifier', 'token_expired', 'approval_required', 'collector_planned',
    ])
    const requiresPermissions = Boolean(
      connected && evaluation && !evaluation.available &&
      !policyPaused && !unsupported && permissionStatuses.has(evaluation.status),
    )
    const analyticsActive = Boolean(
      connected && evaluation?.available && (state?.lastSuccessAt || hasAnalyticsData),
    )
    const staleAfterHours = connected && providerKey
      ? staleThresholdHours(providerKey, state?.syncFrequencyMinutes, env)
      : null
    const lastSuccess = state?.lastSuccessAt ?? null
    const staleAnalytics = Boolean(
      connected && evaluation?.available && lastSuccess &&
      now.getTime() - lastSuccess.getTime() > (staleAfterHours ?? 24) * 3600_000,
    )
    const latestRunStatus = account ? runByAccount.get(account.id) ?? null : null
    const partialMetricCoverage = Boolean(
      connected && evaluation?.available && hasAnalyticsData &&
      (latestRunStatus === 'PARTIAL' || missingMetricKeys.length > 0),
    )
    let analyticsStatus: string
    if (inventory?.isArchived) analyticsStatus = 'archived'
    else if (!connected) analyticsStatus = unsupported ? 'unsupported' : 'awaiting_connection'
    else if (unsupported) analyticsStatus = 'unsupported'
    else if (policyPaused) analyticsStatus = 'policy_paused'
    else if (requiresPermissions) analyticsStatus = 'requires_permissions'
    else if (!state?.lastSuccessAt && !hasAnalyticsData) analyticsStatus = 'awaiting_first_sync'
    else if (staleAnalytics) analyticsStatus = 'stale'
    else if (partialMetricCoverage) analyticsStatus = 'partial_coverage'
    else if (!hasAnalyticsData) analyticsStatus = 'no_data'
    else analyticsStatus = 'analytics_active'

    const blockers: string[] = []
    if (inventory?.isArchived) blockers.push('Inventory record is archived.')
    if (!connected) blockers.push('Not connected to a publishing/API account yet.')
    if (evaluation && !evaluation.available && !policyPaused && !unsupported) blockers.push(evaluation.reason)
    if (policyPaused && capability) blockers.push(capability.collector.note)
    if (unsupported) blockers.push('No supported analytics provider for this platform/account type.')
    if (staleAnalytics) blockers.push(`No successful sync within ${staleAfterHours}h.`)
    if (partialMetricCoverage) blockers.push('Partial metric coverage for this provider.')

    return {
      id: input.id,
      inventoryId: input.inventoryId,
      postifyAccountId: account?.id ?? null,
      inventoryRecorded: Boolean(inventory),
      brandId: brandGroup?.id ?? null,
      brandKey: brandGroup?.key ?? null,
      brandName: brandGroup?.name ?? null,
      platform,
      accountType,
      displayName: inventory?.displayName ?? account?.name ?? 'Unnamed account',
      handle: inventory?.handle ?? account?.handle ?? null,
      profileUrl: inventory?.profileUrl ?? null,
      providerAccountId: inventory?.providerAccountId ?? account?.externalId ?? null,
      isActive: account ? account.isActive : !inventory?.isArchived,
      isArchived: Boolean(inventory?.isArchived),
      connected,
      publishingConnected,
      publishingStatus,
      analyticsStatus,
      analyticsActive,
      requiresPermissions,
      awaitingConnection: !connected,
      staleAnalytics,
      partialMetricCoverage,
      unsupported,
      policyPaused,
      hasAnalyticsData,
      metricKeys: metricKeys.slice().sort(),
      expectedMetricKeys,
      missingMetricKeys,
      lastSuccessAt: lastSuccess ? lastSuccess.toISOString() : null,
      lastAttemptAt: state?.lastAttemptAt ? state.lastAttemptAt.toISOString() : null,
      staleAfterHours,
      capabilityStatus: evaluation?.status ?? (policyPaused ? 'paused' : null),
      capabilityCode: evaluation?.code ?? (policyPaused ? (providerKey === 'FACEBOOK_PAGE' ? 'facebook_integration_paused' : 'x_paid_api_not_approved') : null),
      capabilityReason: evaluation?.reason ?? (policyPaused ? capability?.collector.note ?? null : null),
      missingScopes: evaluation?.missingScopes ?? [],
      blockers,
      backfillStatus: state?.backfillStatus && state.backfillStatus !== 'IDLE' ? state.backfillStatus : null,
      backfillCompletedAt: state?.backfillCompletedAt ? state.backfillCompletedAt.toISOString() : null,
      syncFrequencyMinutes: state?.syncFrequencyMinutes ?? null,
      syncEnabled: state?.enabled ?? null,
      notes: inventory?.notes ?? null,
      createdAt: (inventory?.createdAt ?? account?.createdAt ?? now).toISOString(),
      updatedAt: (inventory?.updatedAt ?? account?.updatedAt ?? now).toISOString(),
    }
  }

  for (const account of accounts) {
    const inventory = inventoryByAccount.get(account.id) ?? null
    // An archived inventory row still leaves the connected account in the
    // portfolio; it is simply marked as not registered while archived.
    const activeInventory = inventory && !inventory.isArchived ? inventory : null
    const entry = baseEntry({
      id: account.id,
      inventoryId: activeInventory?.id ?? null,
      account,
      inventory: activeInventory,
    })
    entries.push(entry)
  }
  for (const inventory of inventoryRows) {
    if (inventory.postifyAccountId) {
      if (!inventory.isArchived) continue
      // Archived linked inventory records remain visible only through the
      // explicit archived filter, separate from the active connected account.
      entries.push(baseEntry({
        id: `inventory:${inventory.id}`,
        inventoryId: inventory.id,
        account: accountById.get(inventory.postifyAccountId) ?? null,
        inventory,
      }))
      continue
    }
    if (inventory.isArchived) {
      entries.push(baseEntry({
        id: `inventory:${inventory.id}`,
        inventoryId: inventory.id,
        account: null,
        inventory,
      }))
      continue
    }
    entries.push(baseEntry({
      id: `inventory:${inventory.id}`,
      inventoryId: inventory.id,
      account: null,
      inventory,
    }))
  }
  entries.sort((a, b) =>
    a.platform.localeCompare(b.platform) ||
    a.displayName.localeCompare(b.displayName) ||
    a.id.localeCompare(b.id),
  )

  const summary = summarizeCoverage(entries)
  // Brand counts should reflect registered/effective brands, including brands
  // that only exist as groups (OpenClaw) and excluding the virtual default.
  summary.brandsTotal = brandGroups.filter(group => group.source !== 'default').length
  const brandOptions = brandGroups.map(group => ({
    id: group.id,
    key: group.key,
    name: group.name,
    accountCount: entries.filter(entry => !entry.isArchived && entry.brandId === group.id).length,
  }))
  const platformSet = new Set(entries.filter(entry => !entry.isArchived).map(entry => entry.platform))
  return {
    generatedAt: now.toISOString(),
    entries,
    summary,
    brands: brandOptions,
    assignableBrands: brandRows
      .filter(brand => brand.ownerId === owner.id && brand.isActive)
      .map(brand => ({ id: brand.id, key: brand.key, name: brand.name })),
    platforms: [...platformSet].sort(),
  }
}

export function filterPortfolioEntries(
  entries: AnalyticsPortfolioEntry[],
  filters: { brandId?: string | null; platform?: string | null; status?: PortfolioCoverageFilter; includeArchived?: boolean },
): AnalyticsPortfolioEntry[] {
  const brandFilter = filters.brandId?.trim() || null
  const platformFilter = filters.platform?.trim().toUpperCase() || null
  const status = filters.status ?? 'all'
  const includeArchived = filters.includeArchived === true || status === 'archived'
  return entries.filter(entry => {
    if (!includeArchived && entry.isArchived) return false
    if (brandFilter && entry.brandId !== brandFilter && entry.brandKey !== brandFilter) return false
    if (platformFilter && entry.platform.toUpperCase() !== platformFilter) return false
    if (status === 'all') return true
    if (status === 'inventory_incomplete') return entry.connected && !entry.inventoryRecorded
    return portfolioStatuses(entry).includes(status)
  })
}

const STATUS_LABELS: Array<{ key: PortfolioCoverageFilter; label: string }> = [
  { key: 'all', label: 'All accounts' },
  { key: 'analytics_active', label: 'Analytics active' },
  { key: 'partial_coverage', label: 'Partial coverage' },
  { key: 'stale', label: 'Stale analytics' },
  { key: 'requires_permissions', label: 'Requires permissions' },
  { key: 'awaiting_connection', label: 'Awaiting connection' },
  { key: 'unsupported', label: 'Unsupported' },
  { key: 'policy_paused', label: 'Paused / paid' },
  { key: 'inventory_incomplete', label: 'Not in inventory' },
  { key: 'archived', label: 'Archived' },
]

export async function buildPortfolioResponse(
  owner: { id: string; email?: string | null },
  params: {
    brandId?: string | null
    platform?: string | null
    status?: string | null
    page?: number
    pageSize?: number
    includeArchived?: boolean
  } = {},
  options: PortfolioLoadOptions = {},
): Promise<AnalyticsPortfolioResponse> {
  const loaded = await loadPortfolioForOwner(owner, options)
  const requestedStatus = (params.status ?? 'all') as PortfolioCoverageFilter
  const status = STATUS_LABELS.some(item => item.key === requestedStatus) ? requestedStatus : 'all'
  const page = Number.isFinite(params.page) && (params.page ?? 0) > 0 ? Math.floor(params.page as number) : 1
  const pageSize = Number.isFinite(params.pageSize) && (params.pageSize ?? 0) > 0
    ? Math.min(100, Math.floor(params.pageSize as number))
    : 25
  // Summary/status counts use brand+platform scope before status filtering.
  const scopedEntries = filterPortfolioEntries(loaded.entries, {
    brandId: params.brandId,
    platform: params.platform,
    status: 'all',
    includeArchived: false,
  })
  const summary = summarizeCoverage(scopedEntries)
  summary.brandsTotal = loaded.brands.filter(brand => {
    if (brand.id.startsWith('default:') || brand.key === 'default') return false
    if (params.brandId && brand.id !== params.brandId && brand.key !== params.brandId) return false
    if (params.platform && !scopedEntries.some(entry => entry.platform === params.platform?.toUpperCase() && entry.brandId === brand.id)) return false
    return true
  }).length
  const statusCounts = new Map<PortfolioCoverageFilter, number>()
  for (const item of STATUS_LABELS) {
    statusCounts.set(item.key, item.key === 'all'
      ? scopedEntries.length
      : item.key === 'inventory_incomplete'
        ? scopedEntries.filter(entry => entry.connected && !entry.inventoryRecorded).length
        : scopedEntries.filter(entry => portfolioStatuses(entry).includes(item.key)).length)
  }
  const filtered = filterPortfolioEntries(loaded.entries, {
    brandId: params.brandId,
    platform: params.platform,
    status,
    includeArchived: params.includeArchived === true,
  })
  const start = (page - 1) * pageSize
  const entries = filtered.slice(start, start + pageSize)
  const optionsBrands = params.brandId
    ? loaded.brands.filter(brand => brand.id === params.brandId || brand.key === params.brandId)
    : loaded.brands
  return {
    generatedAt: loaded.generatedAt,
    periodScopeNote: 'Coverage reflects the registered portfolio (connected SocialAccounts plus unlinked inventory records); date filters do not change portfolio membership.',
    summary,
    entries,
    pagination: { page, pageSize, total: filtered.length, hasMore: start + entries.length < filtered.length },
    filters: {
      brandId: params.brandId?.trim() || null,
      platform: params.platform?.trim().toUpperCase() || null,
      status,
      includeArchived: params.includeArchived === true,
    },
    options: {
      brands: optionsBrands,
      assignableBrands: loaded.assignableBrands,
      platforms: loaded.platforms,
      statuses: STATUS_LABELS.map(item => ({ key: item.key, label: item.label, count: statusCounts.get(item.key) ?? 0 })),
    },
  }
}
