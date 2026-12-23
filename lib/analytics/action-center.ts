import { prisma } from '../prisma'
import { platformConfiguration } from '../platform-config'
import { ALL_PROVIDER_KEYS, evaluateAccountCapability, PROVIDER_CAPABILITIES } from './providers'
import { providerKeyForAccount } from './providers'
import type { ProviderAnalyticsKey } from './types'

export type ProviderActionPublishingStatus =
  | 'connected'
  | 'ready_to_connect'
  | 'missing_application_credentials'
  | 'paused_policy'

export type ProviderActionAnalyticsStatus =
  | 'available'
  | 'partially_available'
  | 'needs_scope'
  | 'needs_approval'
  | 'needs_reconnect'
  | 'missing_application_configuration'
  | 'missing_identifier'
  | 'no_connected_accounts'
  | 'paused_policy'
  | 'paid_not_approved'

export interface ProviderActionItem {
  providerKey: ProviderAnalyticsKey
  platform: string
  label: string
  publishingStatus: ProviderActionPublishingStatus
  publishingConfigured: boolean
  publishingMissingEnv: string[]
  publishingConnectedAccounts: number
  analyticsStatus: ProviderActionAnalyticsStatus
  collectorStatus: string
  connectedAccounts: number
  accountsAvailable: number
  accountsMissingScope: number
  accountsNeedingReconnect: number
  accountsApprovalRequired: number
  missingScopes: string[]
  missingScopesByAccount: Array<{ accountId: string; accountName: string; missingScopes: string[]; status: string }>
  requiredScopes: string[]
  requiredScopeSets: string[][]
  requiredApproval: string | null
  reconnectRequired: boolean
  availableMetrics: {
    accountLevel: string[]
    postLevel: string[]
    audience: string[]
  }
  historicalLimitations: string
  retention: string
  costs: string
  additionalCostsApply: boolean
  blockers: string[]
  nextAction: string
  verification: string
  docs: string[]
}

export async function buildProviderActionCenter(
  owner: { id: string; email?: string | null },
  env: Record<string, string | undefined> = process.env,
): Promise<{ generatedAt: string; providers: ProviderActionItem[]; note: string }> {
  const [accounts, platformConfig] = await Promise.all([
    prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, pageId: true, accessToken: true, refreshToken: true,
        pageToken: true, tokenExpiry: true, scopes: true, isActive: true, brandId: true,
      },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    }),
    Promise.resolve(platformConfiguration()),
  ])
  const configByPlatform: Record<string, { configured: boolean; missing: string[] }> = platformConfig as Record<string, { configured: boolean; missing: string[] }>

  const providers: ProviderActionItem[] = ALL_PROVIDER_KEYS.map(providerKey => {
    const capability = PROVIDER_CAPABILITIES[providerKey]
    const platform = capability.platform
    const providerAccounts = accounts.filter(account => providerKeyForAccount({
      platform: String(account.platform),
      accountType: String(account.accountType),
    }) === providerKey)
    const evaluations = providerAccounts.map(account => ({
      account,
      evaluation: evaluateAccountCapability({
        ...account,
        platform: String(account.platform),
        accountType: String(account.accountType),
      }, env),
    }))
    const config = configByPlatform[platform] ?? { configured: true, missing: [] }
    const pausedPolicy = providerKey === 'FACEBOOK_PAGE'
    const paidPolicy = providerKey === 'TWITTER'
    const publishingStatus: ProviderActionPublishingStatus = pausedPolicy
      ? 'paused_policy'
      : providerAccounts.some(account => account.isActive)
        ? 'connected'
        : config.configured ? 'ready_to_connect' : 'missing_application_credentials'
    const missingScopesByAccount = evaluations
      .filter(item => item.evaluation.missingScopes.length > 0)
      .map(item => ({
        accountId: item.account.id,
        accountName: item.account.name,
        missingScopes: item.evaluation.missingScopes,
        status: item.evaluation.status,
      }))
    const accountsMissingScope = missingScopesByAccount.length
    const accountsNeedingReconnect = evaluations.filter(item =>
      ['token_expired', 'missing_credentials'].includes(item.evaluation.status),
    ).length
    const accountsApprovalRequired = evaluations.filter(item =>
      ['approval_required', 'collector_planned', 'missing_configuration'].includes(item.evaluation.status),
    ).length
    const accountsAvailable = evaluations.filter(item => item.evaluation.available).length
    const missingScopes = Array.from(new Set([
      ...capability.missingScopes,
      ...missingScopesByAccount.flatMap(item => item.missingScopes),
    ]))
    const requiredScopeSets = capability.requiredScopeSets ?? [capability.requiredScopes]
    const reconnectRequired = accountsMissingScope > 0 || accountsNeedingReconnect > 0

    let analyticsStatus: ProviderActionAnalyticsStatus
    if (pausedPolicy) analyticsStatus = 'paused_policy'
    else if (paidPolicy) analyticsStatus = 'paid_not_approved'
    else if (providerAccounts.length === 0) analyticsStatus = 'no_connected_accounts'
    else if (accountsAvailable === providerAccounts.length && accountsAvailable > 0) analyticsStatus = 'available'
    else if (accountsAvailable > 0) analyticsStatus = 'partially_available'
    else if (accountsMissingScope > 0) analyticsStatus = 'needs_scope'
    else if (accountsNeedingReconnect > 0) analyticsStatus = 'needs_reconnect'
    else if (accountsApprovalRequired > 0) analyticsStatus = 'needs_approval'
    else if (evaluations.some(item => item.evaluation.status === 'missing_identifier')) analyticsStatus = 'missing_identifier'
    else if (!config.configured) analyticsStatus = 'missing_application_configuration'
    else analyticsStatus = 'needs_approval'

    const blockers = Array.from(new Set([
      ...capability.blockers,
      ...(pausedPolicy ? ['Facebook integration is paused by project policy.'] : []),
      ...(paidPolicy ? ['Paid X API reads are not approved.'] : []),
      ...(missingScopes.length > 0 ? [`Missing analytics scope(s): ${missingScopes.join(', ')}`] : []),
      ...evaluations
        .filter(item => !item.evaluation.available && !pausedPolicy && !paidPolicy)
        .map(item => `${item.account.name}: ${item.evaluation.reason}`),
    ]))
    const costString = capability.costs
    const additionalCostsApply = /paid|\$/i.test(costString) && !/no api fee/i.test(costString)

    const scopeAction = (): string => {
      if (missingScopes.length > 0) {
        return `Add/request ${missingScopes.join(' + ')}, complete provider approval if required, then reconnect the affected account(s).`
      }
      if (accountsNeedingReconnect > 0) return `Reconnect ${accountsNeedingReconnect} expired/disconnected account(s) in Accounts.`
      if (!config.configured) return `Configure ${config.missing.join(', ')} in Coolify (names only), enable the provider API, then connect an account.`
      if (providerAccounts.length === 0) return 'Connect an account in Accounts; no analytics calls are made until the required scopes/credentials exist.'
      if (accountsAvailable > 0 && accountsAvailable === providerAccounts.length) {
        return capability.additionalApproval
          ? `Collector is ready. Run Sync now or backfill; provider approval may still limit historical or non-test account coverage: ${capability.additionalApproval}`
          : 'Collector is ready. Run Sync now or start a historical backfill; verify results in Analytics.'
      }
      return capability.additionalApproval ?? 'Review per-account blockers in Analytics freshness and retry eligible syncs.'
    }

    let nextAction: string
    if (pausedPolicy) nextAction = 'Keep Facebook paused; do not request analytics permissions or reconnect Facebook accounts.'
    else if (paidPolicy) nextAction = 'Leave X analytics disabled unless the owner explicitly approves paid X API credits; no calls are made.'
    else nextAction = scopeAction()

    return {
      providerKey,
      platform,
      label: capability.label,
      publishingStatus,
      publishingConfigured: config.configured,
      publishingMissingEnv: config.missing,
      publishingConnectedAccounts: providerAccounts.filter(account => account.isActive).length,
      analyticsStatus,
      collectorStatus: capability.collector.status,
      connectedAccounts: providerAccounts.length,
      accountsAvailable,
      accountsMissingScope,
      accountsNeedingReconnect,
      accountsApprovalRequired,
      missingScopes,
      missingScopesByAccount,
      requiredScopes: capability.requiredScopes,
      requiredScopeSets,
      requiredApproval: capability.additionalApproval,
      reconnectRequired,
      availableMetrics: {
        accountLevel: capability.capabilities.accountLevel,
        postLevel: capability.capabilities.postLevel,
        audience: capability.capabilities.audience,
      },
      historicalLimitations: capability.capabilities.historical,
      retention: capability.retention,
      costs: costString,
      additionalCostsApply,
      blockers,
      nextAction,
      verification: capability.verification,
      docs: capability.docs,
    }
  })

  return {
    generatedAt: new Date().toISOString(),
    note: 'No provider secrets are returned or requested. Existing connected accounts and app configuration presence are inspected server-side only; exact next actions avoid unnecessary re-registration or duplicate OAuth connections.',
    providers,
  }
}
