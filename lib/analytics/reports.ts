import { createHash } from 'node:crypto'
import { prisma } from '../prisma'
import { getSharedRedis } from '../redis'
import { isSmtpConfigured, sendEmail } from '../email'
import { buildDashboardData, type DashboardFilters } from './dashboard'
import { addDaysIso, daysInclusive, todayUtc } from './dates'
import type {
  AnalyticsAccountCoverageSummary,
  AnalyticsChangeDiagnostic,
  AnalyticsComparisonRow,
  AnalyticsDashboardResponse,
  AnalyticsFreshnessAccount,
  AnalyticsFreshnessSummary,
  AnalyticsMetricSummary,
  AnalyticsPeriodInfo,
  AnalyticsPublishingSummary,
  AnalyticsScopeInfo,
  AnalyticsTopContentRow,
} from './contracts'

export const REPORT_PRESETS = ['daily', 'weekly', 'monthly'] as const
export type ReportPreset = typeof REPORT_PRESETS[number]

export function isReportPreset(value: unknown): value is ReportPreset {
  return typeof value === 'string' && (REPORT_PRESETS as readonly string[]).includes(value)
}

export interface ReportPeriod extends AnalyticsPeriodInfo {
  preset: ReportPreset
  periodKey: string
  label: string
}

export interface AnalyticsReportAlert {
  code:
    | 'analytics_sync_error'
    | 'analytics_data_stale'
    | 'analytics_never_synced'
    | 'analytics_permission_blocked'
    | 'inventory_incomplete'
  severity: 'warning' | 'critical'
  count: number
  message: string
  timeSensitive: boolean
  accounts: string[]
}

export interface AnalyticsReport {
  schemaVersion: 1
  preset: ReportPreset
  periodKey: string
  title: string
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  period: AnalyticsPeriodInfo
  scope: AnalyticsScopeInfo
  headline: AnalyticsMetricSummary[]
  brands: AnalyticsComparisonRow[]
  platforms: AnalyticsComparisonRow[]
  diagnostics: AnalyticsChangeDiagnostic[]
  topContent: AnalyticsTopContentRow[]
  freshness: {
    summary: AnalyticsFreshnessSummary
    attentionAccounts: AnalyticsFreshnessAccount[]
  }
  coverage: AnalyticsAccountCoverageSummary
  publishing: AnalyticsPublishingSummary['summary']
  alerts: AnalyticsReportAlert[]
  caveats: string[]
}

/**
 * Resolves complete UTC reporting windows ending yesterday so scheduled
 * reports never include a partial current day. Comparisons use the existing
 * dashboard previous-period semantics (equal number of days immediately before).
 */
export function resolveReportPeriod(preset: ReportPreset, now: Date = new Date()): ReportPeriod {
  const yesterday = addDaysIso(todayUtc(now), -1)
  if (preset === 'daily') {
    return {
      preset,
      periodKey: yesterday,
      label: `Daily — ${yesterday}`,
      from: yesterday,
      to: yesterday,
      days: 1,
      previous: { from: addDaysIso(yesterday, -1), to: addDaysIso(yesterday, -1), days: 1 },
      timezone: 'UTC',
    }
  }
  if (preset === 'weekly') {
    const from = addDaysIso(yesterday, -6)
    const previousTo = addDaysIso(from, -1)
    const previousFrom = addDaysIso(previousTo, -6)
    return {
      preset,
      periodKey: `${from}_${yesterday}`,
      label: `Weekly — ${from} to ${yesterday}`,
      from,
      to: yesterday,
      days: 7,
      previous: { from: previousFrom, to: previousTo, days: 7 },
      timezone: 'UTC',
    }
  }
  const currentMonthStart = `${yesterday.slice(0, 7)}-01`
  const previousTo = addDaysIso(currentMonthStart, -1)
  const previousFrom = `${previousTo.slice(0, 7)}-01`
  const from = `${yesterday.slice(0, 7)}-01`
  return {
    preset,
    periodKey: from.slice(0, 7),
    label: `Monthly — ${from.slice(0, 7)}`,
    from,
    to: yesterday,
    days: daysInclusive(from, yesterday),
    previous: { from: previousFrom, to: previousTo, days: daysInclusive(previousFrom, previousTo) },
    timezone: 'UTC',
  }
}

function uniqueNames(accounts: AnalyticsFreshnessAccount[], state: AnalyticsFreshnessAccount['state']): string[] {
  return Array.from(new Set(accounts.filter(account => account.state === state).map(account => account.accountName))).sort()
}

export function deriveReportAlerts(input: {
  dataOrigin: 'production' | 'fixture'
  freshness: { summary: AnalyticsFreshnessSummary; accounts: AnalyticsFreshnessAccount[] }
  coverage: AnalyticsAccountCoverageSummary
}): AnalyticsReportAlert[] {
  if (input.dataOrigin === 'fixture') return []
  const { summary } = input.freshness
  const alerts: AnalyticsReportAlert[] = []
  if (summary.accountsError > 0) {
    const accounts = uniqueNames(input.freshness.accounts, 'error')
    alerts.push({
      code: 'analytics_sync_error',
      severity: 'critical',
      count: summary.accountsError,
      timeSensitive: true,
      accounts,
      message: `${summary.accountsError} analytics account${summary.accountsError === 1 ? '' : 's'} reporting sync errors${accounts.length ? `: ${accounts.slice(0, 5).join(', ')}` : ''}.`,
    })
  }
  if (summary.accountsStale > 0) {
    const accounts = uniqueNames(input.freshness.accounts, 'stale')
    alerts.push({
      code: 'analytics_data_stale',
      severity: 'warning',
      count: summary.accountsStale,
      timeSensitive: true,
      accounts,
      message: `${summary.accountsStale} analytics account${summary.accountsStale === 1 ? '' : 's'} have stale metrics beyond their freshness threshold${accounts.length ? `: ${accounts.slice(0, 5).join(', ')}` : ''}.`,
    })
  }
  if (summary.accountsNeverSynced > 0) {
    alerts.push({
      code: 'analytics_never_synced',
      severity: 'warning',
      count: summary.accountsNeverSynced,
      timeSensitive: false,
      accounts: uniqueNames(input.freshness.accounts, 'never_synced'),
      message: `${summary.accountsNeverSynced} analytics account${summary.accountsNeverSynced === 1 ? ' has' : 's have'} never synced.`,
    })
  }
  if (summary.accountsBlocked > 0) {
    alerts.push({
      code: 'analytics_permission_blocked',
      severity: 'warning',
      count: summary.accountsBlocked,
      timeSensitive: false,
      accounts: [],
      message: `${summary.accountsBlocked} analytics account${summary.accountsBlocked === 1 ? ' is' : 's are'} blocked by provider permissions, policy, or configuration.`,
    })
  }
  if (input.coverage.inventoryIncomplete) {
    alerts.push({
      code: 'inventory_incomplete',
      severity: 'warning',
      count: input.coverage.connectedAccountsWithoutInventory,
      timeSensitive: false,
      accounts: [],
      message: `${input.coverage.connectedAccountsWithoutInventory} connected account${input.coverage.connectedAccountsWithoutInventory === 1 ? ' is' : 's are'} not yet registered in the account inventory.`,
    })
  }
  return alerts
}

export function composeAnalyticsReport(input: {
  preset: ReportPreset
  period: ReportPeriod
  dashboard: AnalyticsDashboardResponse
}): AnalyticsReport {
  const { preset, period, dashboard } = input
  const periodInfo: AnalyticsPeriodInfo = {
    ...dashboard.period,
    from: period.from,
    to: period.to,
    days: period.days,
    previous: period.previous,
  }
  const attentionAccounts = dashboard.freshness.accounts
    .filter(account => ['error', 'stale', 'never_synced'].includes(account.state))
    .slice(0, 20)
  const freshness = {
    summary: dashboard.freshness.summary,
    attentionAccounts,
  }
  const scopeLabel = dashboard.scope.brandName ? `${dashboard.scope.brandName} · ` : 'All brands · '
  const alerts = deriveReportAlerts({
    dataOrigin: dashboard.dataOrigin,
    freshness: { summary: dashboard.freshness.summary, accounts: dashboard.freshness.accounts },
    coverage: dashboard.accountCoverage,
  })
  return {
    schemaVersion: 1,
    preset,
    periodKey: period.periodKey,
    title: `${scopeLabel}${period.label}`,
    generatedAt: dashboard.generatedAt,
    dataOrigin: dashboard.dataOrigin,
    period: periodInfo,
    scope: dashboard.scope,
    headline: dashboard.kpis,
    brands: dashboard.brands,
    platforms: dashboard.platforms,
    diagnostics: dashboard.changeDiagnostics,
    topContent: dashboard.topContent,
    freshness,
    coverage: dashboard.accountCoverage,
    publishing: dashboard.publishing.summary,
    alerts,
    caveats: [
      'Metrics are descriptive reporting figures, not causal analysis.',
      'Follower snapshots are summed across accounts and not deduplicated across platforms.',
      'Missing provider data is returned as null and excluded from comparisons; periods with mismatched coverage are marked non-comparable.',
      'Comparisons use the immediately preceding window of equal length in UTC.',
      ...(dashboard.dataOrigin === 'fixture' ? ['This report contains fixture data and is not production performance.'] : []),
    ],
  }
}

export interface BuildReportInput {
  owner: { id: string; email?: string | null; name?: string | null }
  preset: ReportPreset
  now?: Date
  env?: Record<string, string | undefined>
  brandId?: string
  allowedAccountIds?: string[]
}

export async function buildAnalyticsReport(input: BuildReportInput): Promise<AnalyticsReport> {
  const now = input.now ?? new Date()
  const env = input.env ?? process.env
  const period = resolveReportPeriod(input.preset, now)
  const filters: DashboardFilters = {
    from: period.from,
    to: period.to,
    brandsPageSize: '100',
    freshnessPageSize: '100',
    contentPageSize: '5',
    ...(input.brandId ? { brandId: input.brandId } : {}),
  }
  const dashboard = await buildDashboardData({
    owner: input.owner,
    filters,
    now,
    env,
    ...(input.allowedAccountIds ? { allowedAccountIds: input.allowedAccountIds, restrictOptionsToScope: true } : {}),
  })
  return composeAnalyticsReport({ preset: input.preset, period, dashboard })
}

// ─── Delivery configuration ──────────────────────────────────────────────────

export interface ReportDeliveryConfig {
  reportEnabled: boolean
  alertsEnabled: boolean
  smtpConfigured: boolean
  emailRecipients: string[]
  telegramConfigured: boolean
  dailyCron: string
  weeklyCron: string
  monthlyCron: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function getReportDeliveryConfig(env: Record<string, string | undefined> = process.env): ReportDeliveryConfig {
  const recipients = Array.from(new Set(
    (env.ANALYTICS_REPORT_EMAIL_TO ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(value => EMAIL_PATTERN.test(value))
      .map(value => value.toLowerCase()),
  ))
  return {
    reportEnabled: env.ANALYTICS_REPORT_ENABLED !== 'false',
    alertsEnabled: env.ANALYTICS_ALERTS_ENABLED !== 'false',
    smtpConfigured: isSmtpConfigured(env),
    emailRecipients: recipients,
    telegramConfigured: Boolean(
      env.ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN?.trim() &&
      env.ANALYTICS_ALERT_TELEGRAM_CHAT_ID?.trim(),
    ),
    dailyCron: env.ANALYTICS_REPORT_DAILY_CRON?.trim() || '0 7 * * *',
    weeklyCron: env.ANALYTICS_REPORT_WEEKLY_CRON?.trim() || '0 7 * * 1',
    monthlyCron: env.ANALYTICS_REPORT_MONTHLY_CRON?.trim() || '0 7 1 * *',
  }
}

export function publicDeliveryConfig(config: ReportDeliveryConfig) {
  return {
    reportEnabled: config.reportEnabled,
    alertsEnabled: config.alertsEnabled,
    emailConfigured: config.smtpConfigured && config.emailRecipients.length > 0,
    emailRecipientCount: config.emailRecipients.length,
    telegramConfigured: config.telegramConfigured,
    dailyCron: config.dailyCron,
    weeklyCron: config.weeklyCron,
    monthlyCron: config.monthlyCron,
  }
}

// ─── Formats ─────────────────────────────────────────────────────────────────

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
}

export function formatMetricValue(value: number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (unit === 'percent' || unit === 'percentage') return `${formatNumber(value)}%`
  if (unit === 'ratio') return formatNumber(value)
  if (unit === 'seconds') {
    if (Math.abs(value) >= 3600) return `${formatNumber(value / 3600)}h`
    if (Math.abs(value) >= 60) return `${formatNumber(value / 60)}m`
    return `${formatNumber(value)}s`
  }
  return formatNumber(value)
}

function formatDelta(metric: Pick<AnalyticsMetricSummary, 'delta' | 'deltaPct' | 'comparable' | 'comparisonReason'>): string {
  if (!metric.comparable) return metric.comparisonReason ? 'Not comparable' : '—'
  if (metric.delta === null) return '—'
  const sign = metric.delta > 0 ? '+' : ''
  const pct = metric.deltaPct === null ? '' : ` (${metric.deltaPct > 0 ? '+' : ''}${formatNumber(metric.deltaPct)}%)`
  return `${sign}${formatNumber(metric.delta)}${pct}`
}

const BRAND_METRIC_KEYS = ['FOLLOWERS', 'IMPRESSIONS', 'ENGAGEMENTS', 'ENGAGEMENT_RATE', 'PUBLISHING_ACTIVITY'] as const

function brandMetricCell(brand: AnalyticsComparisonRow, key: string): { value: string; delta: string } {
  const metric = brand.metrics[key]
  if (!metric) return { value: '—', delta: '—' }
  return {
    value: formatMetricValue(metric.value, metric.unit),
    delta: metric.comparable
      ? `${metric.delta === null ? '—' : `${metric.delta > 0 ? '+' : ''}${formatNumber(metric.delta)}`}${metric.deltaPct === null ? '' : ` (${metric.deltaPct > 0 ? '+' : ''}${formatNumber(metric.deltaPct)}%)`}`
      : '—',
  }
}

export function renderAnalyticsReportEmail(report: AnalyticsReport, appUrl = process.env.NEXT_PUBLIC_APP_URL || ''): { subject: string; html: string } {
  const subject = `[Postify] ${report.preset[0].toUpperCase()}${report.preset.slice(1)} executive briefing — ${report.period.from}${report.period.from === report.period.to ? '' : ` to ${report.period.to}`}`
  const kpiRows = report.headline.map(metric => `
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #eee">${escapeHtml(metric.label)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(formatMetricValue(metric.value, metric.unit))}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(formatMetricValue(metric.previous, metric.unit))}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(formatDelta(metric))}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${metric.coverage.accountsWithData}/${metric.coverage.accountsTotal}</td>
    </tr>`).join('')
  const brandRows = report.brands.map(brand => `
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #eee">${escapeHtml(brand.label)}<div style="font-size:11px;color:#777">${brand.accountCount} account${brand.accountCount === 1 ? '' : 's'} · ${brand.freshness.accountsWithData}/${brand.freshness.accountsTotal} with data</div></td>
      ${BRAND_METRIC_KEYS.map(key => {
        const cell = brandMetricCell(brand, key)
        return `<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(cell.value)}<div style="font-size:11px;color:#777">${escapeHtml(cell.delta)}</div></td>`
      }).join('')}
    </tr>`).join('')
  const alertsHtml = report.alerts.length > 0
    ? `<div style="margin:16px 0;padding:12px;border:1px solid #f0c36d;background:#fff8e6;border-radius:8px">
        <strong>Attention needed</strong>
        <ul style="margin:8px 0 0;padding-left:20px">${report.alerts.map(alert => `<li>${escapeHtml(alert.message)}</li>`).join('')}</ul>
      </div>`
    : '<p style="color:#2e7d32">No analytics alerts for this period.</p>'
  const contentHtml = report.topContent.length > 0
    ? `<ol style="padding-left:20px">${report.topContent.slice(0, 5).map(item => {
        const metrics = Object.entries(item.metrics)
          .filter(([, value]) => typeof value === 'number')
          .map(([key, value]) => `${escapeHtml(key.replaceAll('_', ' ').toLowerCase())}: ${escapeHtml(formatNumber(value as number))}`)
          .join(' · ')
        return `<li style="margin-bottom:8px"><strong>${escapeHtml(item.accountName)}</strong> (${escapeHtml(item.platform)}) — ${escapeHtml(item.caption || item.providerContentId || 'Untitled')}<br><span style="color:#666;font-size:12px">${escapeHtml(item.publishedAt || 'date unknown')}${metrics ? ` · ${metrics}` : ''}</span></li>`
      }).join('')}</ol>`
    : '<p style="color:#777">No content performance rows available for this period.</p>'
  const diagnosticsHtml = report.diagnostics.slice(0, 6).map(item => {
    const decliners = item.topDecliners.slice(0, 3).map(acc => `${acc.accountName} (${acc.delta === null ? '—' : (acc.delta > 0 ? '+' : '') + formatNumber(acc.delta)})`).join(', ')
    const growers = item.topGrowers.slice(0, 3).map(acc => `${acc.accountName} (${acc.delta === null ? '—' : (acc.delta > 0 ? '+' : '') + formatNumber(acc.delta)})`).join(', ')
    return `<tr>
      <td style="padding:6px 8px;border-bottom:1px solid #eee">${escapeHtml(item.label)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(formatMetricValue(item.current))}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(formatMetricValue(item.previous))}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${item.comparable ? `${item.delta === null ? '—' : `${item.delta > 0 ? '+' : ''}${formatNumber(item.delta)}`}${item.deltaPct === null ? '' : ` (${item.deltaPct > 0 ? '+' : ''}${formatNumber(item.deltaPct)}%)`}` : 'Not comparable'}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:12px">${escapeHtml([decliners ? `Down: ${decliners}` : '', growers ? `Up: ${growers}` : ''].filter(Boolean).join(' · '))}</td>
    </tr>`
  }).join('')
  const freshness = report.freshness.summary
  const coverage = report.coverage
  const link = appUrl ? `<p style="margin-top:18px"><a href="${escapeHtml(appUrl.replace(/\/$/, ''))}/analytics" style="color:#6b5cff">Open analytics dashboard</a></p>` : ''
  const fixtureBanner = report.dataOrigin === 'fixture'
    ? '<p style="padding:10px;background:#fdecea;color:#9c2b23;border-radius:8px"><strong>Fixture data:</strong> this report was generated from test fixtures, not production performance.</p>'
    : ''
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1f2130">
<div style="max-width:820px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
  <div style="font-size:20px;font-weight:700;color:#6b5cff;margin-bottom:4px">Postify executive briefing</div>
  <div style="font-size:13px;color:#666;margin-bottom:18px">${escapeHtml(report.title)} · generated ${escapeHtml(report.generatedAt)} · UTC</div>
  ${fixtureBanner}
  ${alertsHtml}
  <h3 style="margin:20px 0 8px">Headline metrics (${escapeHtml(report.period.from)} to ${escapeHtml(report.period.to)} vs ${escapeHtml(report.period.previous.from)} to ${escapeHtml(report.period.previous.to)})</h3>
  <table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="text-align:left;color:#666"><th style="padding:6px 8px">Metric</th><th style="padding:6px 8px;text-align:right">Current</th><th style="padding:6px 8px;text-align:right">Previous</th><th style="padding:6px 8px;text-align:right">Change</th><th style="padding:6px 8px;text-align:right">Coverage</th></tr></thead>
    <tbody>${kpiRows || '<tr><td colspan="5" style="padding:8px;color:#777">No metric definitions available.</td></tr>'}</tbody>
  </table>
  <h3 style="margin:22px 0 8px">Brand comparison</h3>
  <table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="text-align:left;color:#666"><th style="padding:6px 8px">Brand</th>${BRAND_METRIC_KEYS.map(key => `<th style="padding:6px 8px;text-align:right">${escapeHtml(key.replaceAll('_', ' ').toLowerCase())}</th>`).join('')}</tr></thead>
    <tbody>${brandRows || '<tr><td colspan="6" style="padding:8px;color:#777">No brand rows available.</td></tr>'}</tbody>
  </table>
  <h3 style="margin:22px 0 8px">Performance changes</h3>
  <table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="text-align:left;color:#666"><th style="padding:6px 8px">Metric</th><th style="padding:6px 8px;text-align:right">Current</th><th style="padding:6px 8px;text-align:right">Previous</th><th style="padding:6px 8px;text-align:right">Change</th><th style="padding:6px 8px">Account drivers</th></tr></thead>
    <tbody>${diagnosticsHtml || '<tr><td colspan="5" style="padding:8px;color:#777">No comparison data available.</td></tr>'}</tbody>
  </table>
  <h3 style="margin:22px 0 8px">Top content</h3>
  ${contentHtml}
  <h3 style="margin:22px 0 8px">Freshness &amp; coverage</h3>
  <p style="font-size:13px;line-height:1.6">
    Accounts: ${coverage.registeredAccountsTotal} registered / ${coverage.connectedAccountsTotal} connected · ${coverage.analyticsActive} analytics active · ${freshness.accountsWithData} with data · ${freshness.accountsStale} stale · ${freshness.accountsError} error · ${coverage.requiresPermissions} permission-blocked · ${coverage.policyPausedAccounts} policy-paused<br>
    Last successful sync: ${escapeHtml(freshness.lastSuccessAt || 'never')} · Publishing in period: ${report.publishing.publishedInPeriod} · Scheduled now: ${report.publishing.scheduledNow}
  </p>
  ${report.caveats.length ? `<ul style="font-size:12px;color:#666;padding-left:18px">${report.caveats.map(caveat => `<li>${escapeHtml(caveat)}</li>`).join('')}</ul>` : ''}
  ${link}
</div>
</body></html>`
  return { subject, html }
}

export function renderAnalyticsReportTelegram(report: AnalyticsReport, alerts: AnalyticsReportAlert[], appUrl = process.env.NEXT_PUBLIC_APP_URL || ''): string {
  const lines = [
    `Postify analytics alert — ${report.title}`,
    ...alerts.map(alert => `[${alert.severity === 'critical' ? 'CRITICAL' : 'WARN'}] ${alert.message}`),
    ...(appUrl ? [`Open: ${appUrl.replace(/\/$/, '')}/analytics`] : []),
  ]
  return lines.join('\n').slice(0, 3900)
}

// ─── KV store abstraction (Redis in production) ──────────────────────────────

export interface ReportKvStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSeconds: number): Promise<void>
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>
  del(key: string): Promise<void>
}

export async function getReportKvStore(): Promise<ReportKvStore | null> {
  const redis = await getSharedRedis()
  if (!redis) return null
  return {
    async get(key) { return redis.get(key) },
    async set(key, value, ttlSeconds) { await redis.set(key, value, 'EX', ttlSeconds) },
    async setNx(key, value, ttlSeconds) {
      const result = await redis.set(key, value, 'EX', ttlSeconds, 'NX')
      return result === 'OK'
    },
    async del(key) { await redis.del(key) },
  }
}

export class MemoryReportKvStore implements ReportKvStore {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>()
  now: () => number = () => Date.now()

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return null
    }
    return entry.value
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 })
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const existing = await this.get(key)
    if (existing !== null) return false
    await this.set(key, value, ttlSeconds)
    return true
  }

  async del(key: string): Promise<void> {
    this.entries.delete(key)
  }
}

const REPORT_STORE_PREFIX = 'postify:analytics:reports'
const REPORT_TTL_SECONDS = 60 * 24 * 60 * 60
const DELIVERY_TTL_SECONDS = 45 * 24 * 60 * 60
const EMAIL_LOCK_TTL_SECONDS = 10 * 60
const TELEGRAM_LOCK_TTL_SECONDS = 10 * 60
const TELEGRAM_STATE_TTL_SECONDS = 30 * 24 * 60 * 60
const TELEGRAM_CRITICAL_COOLDOWN_MS = 24 * 60 * 60 * 1000
const TELEGRAM_WARNING_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000

function reportKey(ownerId: string, preset: ReportPreset, periodKey: string): string {
  return `${REPORT_STORE_PREFIX}:${ownerId}:${preset}:${periodKey}`
}

function deliveryKey(ownerId: string, preset: ReportPreset, periodKey: string): string {
  return `${REPORT_STORE_PREFIX}:delivery:${ownerId}:${preset}:${periodKey}`
}

function emailSentKey(ownerId: string, periodKey: string): string {
  return `${REPORT_STORE_PREFIX}:email-sent:${ownerId}:${periodKey}`
}

function emailLockKey(ownerId: string, periodKey: string): string {
  return `${REPORT_STORE_PREFIX}:email-lock:${ownerId}:${periodKey}`
}

function telegramStateKey(ownerId: string): string {
  return `${REPORT_STORE_PREFIX}:telegram-state:${ownerId}`
}

function telegramLockKey(ownerId: string): string {
  return `${REPORT_STORE_PREFIX}:telegram-lock:${ownerId}`
}

// ─── Delivery ────────────────────────────────────────────────────────────────

export type DeliveryChannelStatus =
  | 'sent'
  | 'skipped_duplicate'
  | 'skipped_unconfigured'
  | 'skipped_not_applicable'
  | 'skipped_store_unavailable'
  | 'failed'

export interface ReportDeliveryRecord {
  ownerId: string
  ownerLabel: string
  preset: ReportPreset
  periodKey: string
  generatedAt: string
  completedAt: string
  reportStored: boolean
  email: { status: DeliveryChannelStatus; recipients: number; error?: string }
  telegram: { status: DeliveryChannelStatus; alerts: string[]; error?: string }
}

export interface ReportOwner {
  id: string
  email?: string | null
  name?: string | null
}

export interface SendReportEmailInput {
  to: string[]
  subject: string
  html: string
}

export interface SendTelegramOpsInput {
  token: string
  chatId: string
  text: string
  env: Record<string, string | undefined>
}

export async function sendTelegramOpsMessage(input: SendTelegramOpsInput): Promise<void> {
  const origin = (input.env.TELEGRAM_API_ORIGIN?.trim() || 'https://api.telegram.org').replace(/\/$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(`${origin}/bot${input.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: input.chatId,
        text: input.text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`telegram_http_${response.status}`)
    }
  } finally {
    clearTimeout(timer)
  }
}

async function defaultSendReportEmail(input: SendReportEmailInput): Promise<void> {
  await sendEmail({ to: input.to.join(', '), subject: input.subject, html: input.html })
}

async function listReportOwners(env: Record<string, string | undefined>): Promise<ReportOwner[]> {
  const maxOwners = Math.max(1, Number(env.ANALYTICS_REPORT_MAX_OWNERS) || 25)
  const rows = await prisma.socialAccount.findMany({
    where: { isActive: true },
    select: { userId: true },
    distinct: ['userId'],
    take: maxOwners,
  })
  if (rows.length === 0) return []
  return prisma.user.findMany({
    where: { id: { in: rows.map(row => row.userId) } },
    select: { id: true, email: true, name: true },
    orderBy: { id: 'asc' },
  })
}

function sanitizedError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200)
  return 'unknown_error'
}

function hashFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export interface RunScheduledReportsInput {
  preset: ReportPreset
  now?: Date
  env?: Record<string, string | undefined>
  owners?: ReportOwner[]
  buildReport?: (input: BuildReportInput) => Promise<AnalyticsReport>
  store?: ReportKvStore | null
  sendReportEmail?: (input: SendReportEmailInput) => Promise<void>
  sendTelegram?: (input: SendTelegramOpsInput) => Promise<void>
}

export interface RunScheduledReportsResult {
  preset: ReportPreset
  period: ReportPeriod
  records: ReportDeliveryRecord[]
}

export async function runScheduledReports(input: RunScheduledReportsInput): Promise<RunScheduledReportsResult> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const config = getReportDeliveryConfig(env)
  const period = resolveReportPeriod(input.preset, now)
  const owners = input.owners ?? await listReportOwners(env)
  const buildReport = input.buildReport ?? buildAnalyticsReport
  const sendReportEmail = input.sendReportEmail ?? defaultSendReportEmail
  const sendTelegram = input.sendTelegram ?? sendTelegramOpsMessage
  const store = input.store === undefined ? await getReportKvStore() : input.store
  const records: ReportDeliveryRecord[] = []
  const appUrl = env.NEXT_PUBLIC_APP_URL?.trim() || ''
  const telegramToken = env.ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN?.trim() || ''
  const telegramChatId = env.ANALYTICS_ALERT_TELEGRAM_CHAT_ID?.trim() || ''

  for (const owner of owners) {
    const record: ReportDeliveryRecord = {
      ownerId: owner.id,
      ownerLabel: owner.name?.trim() || 'Postify owner',
      preset: input.preset,
      periodKey: period.periodKey,
      generatedAt: now.toISOString(),
      completedAt: now.toISOString(),
      reportStored: false,
      email: { status: 'skipped_unconfigured', recipients: config.emailRecipients.length },
      telegram: { status: 'skipped_unconfigured', alerts: [] },
    }

    let report: AnalyticsReport
    try {
      report = await buildReport({ owner, preset: input.preset, now, env })
      record.generatedAt = report.generatedAt
    } catch (error) {
      record.email = { status: 'failed', recipients: config.emailRecipients.length, error: `report_generation_failed: ${sanitizedError(error)}` }
      record.telegram = { status: 'failed', alerts: [], error: `report_generation_failed: ${sanitizedError(error)}` }
      records.push(record)
      continue
    }

    if (store) {
      try {
        await store.set(reportKey(owner.id, input.preset, period.periodKey), JSON.stringify(report), REPORT_TTL_SECONDS)
        record.reportStored = true
      } catch {
        record.reportStored = false
      }
    }

    // ── Routine email: one consolidated daily briefing only ────────────────
    if (input.preset !== 'daily') {
      record.email = { status: 'skipped_not_applicable', recipients: config.emailRecipients.length }
    } else if (!config.reportEnabled || !config.smtpConfigured || config.emailRecipients.length === 0) {
      record.email = { status: 'skipped_unconfigured', recipients: config.emailRecipients.length }
    } else if (!store) {
      record.email = { status: 'skipped_store_unavailable', recipients: config.emailRecipients.length }
    } else {
      const sentKey = emailSentKey(owner.id, period.periodKey)
      const lockKey = emailLockKey(owner.id, period.periodKey)
      let alreadySent = false
      try {
        alreadySent = (await store.get(sentKey)) !== null
      } catch {
        record.email = { status: 'skipped_store_unavailable', recipients: config.emailRecipients.length }
      }
      if (alreadySent) {
        record.email = { status: 'skipped_duplicate', recipients: config.emailRecipients.length }
      } else if (record.email.status === 'skipped_unconfigured' && store) {
        let locked = false
        try {
          locked = await store.setNx(lockKey, now.toISOString(), EMAIL_LOCK_TTL_SECONDS)
        } catch {
          record.email = { status: 'skipped_store_unavailable', recipients: config.emailRecipients.length }
        }
        if (locked) {
          try {
            const { subject, html } = renderAnalyticsReportEmail(report, appUrl)
            await sendReportEmail({ to: config.emailRecipients, subject, html })
            record.email = { status: 'sent', recipients: config.emailRecipients.length }
            try {
              await store.set(sentKey, now.toISOString(), REPORT_TTL_SECONDS)
            } catch {
              // The message was sent; keep the sent status and release the lock.
            }
          } catch (error) {
            record.email = { status: 'failed', recipients: config.emailRecipients.length, error: sanitizedError(error) }
          } finally {
            try { await store.del(lockKey) } catch { /* best effort */ }
          }
        } else if (record.email.status === 'skipped_unconfigured') {
          record.email = { status: 'skipped_duplicate', recipients: config.emailRecipients.length }
        }
      }
    }

    // ── Time-sensitive alerts: one aggregated Telegram message ─────────────
    const timeSensitiveAlerts = report.alerts.filter(alert => alert.timeSensitive)
    if (input.preset !== 'daily' || timeSensitiveAlerts.length === 0) {
      record.telegram = { status: 'skipped_not_applicable', alerts: timeSensitiveAlerts.map(alert => alert.code) }
    } else if (!config.reportEnabled || !config.alertsEnabled || !config.telegramConfigured || !telegramToken || !telegramChatId) {
      record.telegram = { status: 'skipped_unconfigured', alerts: timeSensitiveAlerts.map(alert => alert.code) }
    } else if (!store) {
      record.telegram = { status: 'skipped_store_unavailable', alerts: timeSensitiveAlerts.map(alert => alert.code) }
    } else {
      const stateKey = telegramStateKey(owner.id)
      const lockKey = telegramLockKey(owner.id)
      const fingerprint = hashFingerprint(timeSensitiveAlerts.map(alert => ({
        code: alert.code,
        severity: alert.severity,
        count: alert.count,
        accounts: alert.accounts.slice(0, 10),
      })))
      const critical = timeSensitiveAlerts.some(alert => alert.severity === 'critical')
      const cooldownMs = critical ? TELEGRAM_CRITICAL_COOLDOWN_MS : TELEGRAM_WARNING_COOLDOWN_MS
      let suppress = false
      try {
        const raw = await store.get(stateKey)
        if (raw) {
          const state = JSON.parse(raw) as { fingerprint?: string; lastSentAt?: string }
          const lastSent = state.lastSentAt ? Date.parse(state.lastSentAt) : NaN
          if (state.fingerprint === fingerprint && Number.isFinite(lastSent) && now.getTime() - lastSent < cooldownMs) {
            suppress = true
          }
        }
      } catch {
        record.telegram = { status: 'skipped_store_unavailable', alerts: timeSensitiveAlerts.map(alert => alert.code) }
        suppress = true
      }
      if (suppress && record.telegram.status === 'skipped_unconfigured') {
        record.telegram = { status: 'skipped_duplicate', alerts: timeSensitiveAlerts.map(alert => alert.code) }
      } else if (!suppress && record.telegram.status === 'skipped_unconfigured') {
        let locked = false
        try {
          locked = await store.setNx(lockKey, now.toISOString(), TELEGRAM_LOCK_TTL_SECONDS)
        } catch {
          record.telegram = { status: 'skipped_store_unavailable', alerts: timeSensitiveAlerts.map(alert => alert.code) }
        }
        if (locked) {
          try {
            const text = renderAnalyticsReportTelegram(report, timeSensitiveAlerts, appUrl)
            await sendTelegram({ token: telegramToken, chatId: telegramChatId, text, env })
            record.telegram = { status: 'sent', alerts: timeSensitiveAlerts.map(alert => alert.code) }
            try {
              await store.set(stateKey, JSON.stringify({ fingerprint, lastSentAt: now.toISOString() }), TELEGRAM_STATE_TTL_SECONDS)
            } catch {
              // Alert was sent; state write is best effort.
            }
          } catch (error) {
            record.telegram = { status: 'failed', alerts: timeSensitiveAlerts.map(alert => alert.code), error: sanitizedError(error) }
          } finally {
            try { await store.del(lockKey) } catch { /* best effort */ }
          }
        } else if (record.telegram.status === 'skipped_unconfigured') {
          record.telegram = { status: 'skipped_duplicate', alerts: timeSensitiveAlerts.map(alert => alert.code) }
        }
      }
    }

    record.completedAt = new Date().toISOString()
    if (store) {
      try {
        await store.set(deliveryKey(owner.id, input.preset, period.periodKey), JSON.stringify(record), DELIVERY_TTL_SECONDS)
      } catch {
        // Delivery status is diagnostic only.
      }
    }
    records.push(record)
  }

  return { preset: input.preset, period, records }
}

export async function getLatestReportDelivery(
  ownerId: string,
  preset: ReportPreset,
  now: Date = new Date(),
  store?: ReportKvStore | null,
): Promise<ReportDeliveryRecord | null> {
  const resolvedStore = store === undefined ? await getReportKvStore() : store
  if (!resolvedStore) return null
  const period = resolveReportPeriod(preset, now)
  try {
    const raw = await resolvedStore.get(deliveryKey(ownerId, preset, period.periodKey))
    if (!raw) return null
    return JSON.parse(raw) as ReportDeliveryRecord
  } catch {
    return null
  }
}
