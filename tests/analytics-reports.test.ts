import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertSafeTestDatabase, isTestRuntime } from '../lib/test-db-guard'
import {
  MemoryReportKvStore,
  composeAnalyticsReport,
  deriveReportAlerts,
  getReportDeliveryConfig,
  renderAnalyticsReportEmail,
  renderAnalyticsReportTelegram,
  resolveReportPeriod,
  runScheduledReports,
  type AnalyticsReport,
  type ReportPreset,
} from '../lib/analytics/reports'
import type { AnalyticsDashboardResponse } from '../lib/analytics/contracts'

const NOW = new Date('2026-12-30T07:00:00.000Z')

function fakeDashboard(): AnalyticsDashboardResponse {
  const period = {
    from: '2026-12-29',
    to: '2026-12-29',
    days: 1,
    previous: { from: '2026-12-28', to: '2026-12-28', days: 1 },
    timezone: 'UTC' as const,
  }
  const metric = {
    metricKey: 'IMPRESSIONS' as const,
    label: 'Impressions',
    unit: 'count' as const,
    periodPolicy: 'SUM' as const,
    description: 'Impressions',
    caveat: 'Provider reported',
    higherIsBetter: true,
    value: 120,
    previous: 100,
    delta: 20,
    deltaPct: 20,
    comparable: true,
    comparisonReason: null,
    coverage: { accountsWithData: 2, accountsTotal: 2, percent: 100 },
    previousCoverage: { accountsWithData: 2, accountsTotal: 2, percent: 100 },
  }
  const brand = {
    id: 'brand-a',
    label: 'Alpha <Brand>',
    subtitle: 'Brand',
    brandId: 'brand-a',
    accountCount: 2,
    metrics: {
      FOLLOWERS: { label: 'Followers', unit: 'count' as const, value: 1000, delta: 10, deltaPct: 1, comparable: true, comparisonReason: null, coverage: { accountsWithData: 2, accountsTotal: 2, percent: 100 } },
      IMPRESSIONS: { label: 'Impressions', unit: 'count' as const, value: 120, delta: 20, deltaPct: 20, comparable: true, comparisonReason: null, coverage: { accountsWithData: 2, accountsTotal: 2, percent: 100 } },
    },
    freshness: { accountsWithData: 2, accountsTotal: 2, lastSuccessAt: '2026-12-29T06:00:00.000Z', blockedAccounts: 0 },
  }
  const freshnessAccount = (id: string, name: string, state: 'ok' | 'stale' | 'error' | 'blocked' | 'never_synced') => ({
    accountId: id,
    accountName: name,
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    brandId: 'brand-a',
    brandName: 'Alpha <Brand>',
    capabilityStatus: state === 'blocked' ? 'missing_scope' : 'available',
    capabilityCode: state === 'blocked' ? 'missing_scope' : 'available',
    capabilityReason: 'fixture',
    missingScopes: [],
    collectorStatus: 'implemented',
    lastAttemptAt: '2026-12-29T06:00:00.000Z',
    lastSuccessAt: state === 'never_synced' ? null : '2026-12-29T06:00:00.000Z',
    lastErrorCode: state === 'error' ? 'provider_error' : null,
    lastErrorMessage: state === 'error' ? '<script>alert(1)</script>' : null,
    lastErrorAt: state === 'error' ? '2026-12-29T06:00:00.000Z' : null,
    latestRunStatus: state === 'error' ? 'FAILED' : 'SUCCESS',
    latestRunAt: '2026-12-29T06:00:00.000Z',
    latestRunErrorMessage: null,
    syncEnabled: true,
    staleAfterHours: 26,
    state,
  })
  return {
    dataOrigin: 'production',
    generatedAt: NOW.toISOString(),
    period,
    filters: { brandId: null, platform: null, accountId: null },
    pagination: {
      brands: { page: 1, pageSize: 20, total: 1, hasMore: false },
      freshness: { page: 1, pageSize: 20, total: 3, hasMore: false },
      topContent: { page: 1, pageSize: 5, total: null, hasMore: false },
      accounts: { page: 1, pageSize: 50, total: 0, hasMore: false },
    },
    options: { brands: [], platforms: [], accounts: [] },
    scope: { brandId: null, brandName: null, platform: null, accountId: null, accountName: null, accountCount: 3 },
    kpis: [metric],
    series: {},
    brands: [brand],
    platforms: [],
    accounts: [],
    changeDiagnostics: [],
    topContent: [],
    freshness: {
      summary: {
        accountsTotal: 3,
        accountsAvailable: 2,
        accountsBlocked: 1,
        accountsNeverSynced: 0,
        accountsStale: 1,
        accountsError: 1,
        accountsWithData: 2,
        lastSuccessAt: '2026-12-29T06:00:00.000Z',
        blockedReasons: [{ code: 'missing_scope', count: 1 }],
      },
      accounts: [
        freshnessAccount('a1', 'Healthy Account', 'ok'),
        freshnessAccount('a2', 'Stale Account', 'stale'),
        freshnessAccount('a3', 'Error <Account>', 'error'),
      ],
      truncated: false,
    },
    accountCoverage: {
      brandsTotal: 1,
      inventoryRecordsTotal: 3,
      registeredAccountsTotal: 3,
      connectedAccountsTotal: 3,
      publishingConnected: 3,
      analyticsActive: 2,
      requiresPermissions: 1,
      awaitingConnection: 0,
      staleAnalytics: 1,
      partialMetricCoverage: 0,
      unsupportedAccounts: 0,
      policyPausedAccounts: 0,
      connectedAccountsWithoutInventory: 1,
      inventoryIncomplete: true,
      notes: [],
    },
    capabilities: [],
    publishing: {
      summary: {
        totalPosts: 4,
        publishedInPeriod: 1,
        scheduledNow: 2,
        successTargets: 1,
        failedTargets: 0,
        totalDestinations: 1,
        successRate: 100,
      },
      platformStats: {},
      recentPosts: [],
      chartData: [],
    },
    summary: {
      totalPosts: 4,
      publishedInPeriod: 1,
      scheduledNow: 2,
      successTargets: 1,
      failedTargets: 0,
      totalDestinations: 1,
      successRate: 100,
    },
    platformStats: {},
    recentPosts: [],
    chartData: [],
  }
}

function reportFor(preset: ReportPreset, withAlerts = true): AnalyticsReport {
  const period = resolveReportPeriod(preset, NOW)
  const report = composeAnalyticsReport({ preset, period, dashboard: fakeDashboard() })
  if (!withAlerts) return { ...report, alerts: [] }
  return report
}

test('report periods end yesterday and use equal-length preceding windows', () => {
  const daily = resolveReportPeriod('daily', NOW)
  assert.equal(daily.from, '2026-12-29')
  assert.equal(daily.to, '2026-12-29')
  assert.deepEqual(daily.previous, { from: '2026-12-28', to: '2026-12-28', days: 1 })
  assert.equal(daily.periodKey, '2026-12-29')

  const weekly = resolveReportPeriod('weekly', NOW)
  assert.equal(weekly.from, '2026-12-23')
  assert.equal(weekly.to, '2026-12-29')
  assert.equal(weekly.days, 7)
  assert.deepEqual(weekly.previous, { from: '2026-12-16', to: '2026-12-22', days: 7 })
  assert.equal(weekly.periodKey, '2026-12-23_2026-12-29')

  const monthly = resolveReportPeriod('monthly', NOW)
  assert.equal(monthly.from, '2026-12-01')
  assert.equal(monthly.to, '2026-12-29')
  assert.equal(monthly.days, 29)
  assert.deepEqual(monthly.previous, { from: '2026-11-02', to: '2026-11-30', days: 29 })
  assert.equal(monthly.periodKey, '2026-12')

  const firstDay = resolveReportPeriod('monthly', new Date('2026-01-01T07:00:00.000Z'))
  assert.equal(firstDay.from, '2025-12-01')
  assert.equal(firstDay.to, '2025-12-31')
  assert.deepEqual(firstDay.previous, { from: '2025-10-31', to: '2025-11-30', days: 31 })
  assert.equal(firstDay.periodKey, '2025-12')

  const february = resolveReportPeriod('monthly', new Date('2026-03-01T07:00:00.000Z'))
  assert.equal(february.from, '2026-02-01')
  assert.equal(february.to, '2026-02-28')
  assert.deepEqual(february.previous, { from: '2026-01-04', to: '2026-01-31', days: 28 })
})

test('report composition includes comparisons, content, freshness, coverage and aggregated alerts', () => {
  const report = reportFor('daily')
  assert.equal(report.brands.length, 1)
  assert.equal(report.headline[0].deltaPct, 20)
  assert.equal(report.freshness.summary.accountsError, 1)
  assert.equal(report.freshness.summary.accountsStale, 1)
  assert.equal(report.freshness.attentionAccounts.length, 2)
  assert.equal(report.coverage.inventoryIncomplete, true)
  const codes = report.alerts.map(alert => alert.code)
  assert.ok(codes.includes('analytics_sync_error'))
  assert.ok(codes.includes('analytics_data_stale'))
  assert.ok(codes.includes('analytics_permission_blocked'))
  assert.ok(codes.includes('inventory_incomplete'))
  assert.deepEqual(report.alerts.filter(alert => alert.timeSensitive).map(alert => alert.code).sort(), ['analytics_data_stale', 'analytics_sync_error'])
  assert.ok(report.caveats.some(caveat => caveat.includes('Follower snapshots')))
})

test('fixture reports do not emit production alerts', () => {
  const dashboard = { ...fakeDashboard(), dataOrigin: 'fixture' as const }
  const alerts = deriveReportAlerts({
    dataOrigin: dashboard.dataOrigin,
    freshness: { summary: dashboard.freshness.summary, accounts: dashboard.freshness.accounts },
    coverage: dashboard.accountCoverage,
  })
  assert.deepEqual(alerts, [])
})

test('report email and Telegram formats escape untrusted text and include comparison sections', () => {
  const report = reportFor('daily')
  const { subject, html } = renderAnalyticsReportEmail(report, 'https://postify.example.com')
  assert.match(subject, /Daily executive briefing/)
  assert.ok(html.includes('Alpha &lt;Brand&gt;'))
  assert.ok(html.includes('Error &lt;Account&gt;'))
  assert.ok(!html.includes('<script>alert(1)</script>'))
  assert.ok(html.includes('Brand comparison'))
  assert.ok(html.includes('Top content'))
  assert.ok(html.includes('Freshness &amp; coverage'))
  assert.ok(html.includes('https://postify.example.com/analytics'))

  const timeSensitive = report.alerts.filter(alert => alert.timeSensitive)
  const text = renderAnalyticsReportTelegram(report, timeSensitive, 'https://postify.example.com')
  assert.ok(text.includes('[CRITICAL] 1 analytics account reporting sync errors'))
  assert.ok(text.includes('[WARN] 1 analytics account have stale metrics'))
  assert.ok(text.includes('Open: https://postify.example.com/analytics'))
  assert.ok(text.length <= 3900)
})

test('delivery config requires explicit recipients and ops Telegram credentials', () => {
  const empty = getReportDeliveryConfig({})
  assert.equal(empty.reportEnabled, true)
  assert.deepEqual(empty.emailRecipients, [])
  assert.equal(empty.smtpConfigured, false)
  assert.equal(empty.telegramConfigured, false)
  assert.equal(empty.dailyCron, '0 7 * * *')

  const configured = getReportDeliveryConfig({
    ANALYTICS_REPORT_EMAIL_TO: 'Owner@Example.com, invalid, ops@example.com, owner@example.com',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'user',
    SMTP_PASS: 'pass',
    ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN: 'token',
    ANALYTICS_ALERT_TELEGRAM_CHAT_ID: '-100123',
    ANALYTICS_REPORT_DAILY_CRON: '0 8 * * *',
  })
  assert.deepEqual(configured.emailRecipients, ['owner@example.com', 'ops@example.com'])
  assert.equal(configured.smtpConfigured, true)
  assert.equal(configured.telegramConfigured, true)
  assert.equal(configured.dailyCron, '0 8 * * *')
})

test('daily briefing sends one consolidated email and blocks duplicate delivery for the same period', async () => {
  const store = new MemoryReportKvStore()
  const emails: Array<{ to: string[]; subject: string; html: string }> = []
  const env = {
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'user',
    SMTP_PASS: 'pass',
    ANALYTICS_REPORT_EMAIL_TO: 'owner@example.com, ops@example.com',
    NEXT_PUBLIC_APP_URL: 'https://postify.example.com',
  }
  const deps = {
    owners: [{ id: 'owner-1', email: 'owner@example.com', name: 'Owner' }],
    env,
    now: NOW,
    store,
    buildReport: async () => reportFor('daily', false),
    sendReportEmail: async (input: { to: string[]; subject: string; html: string }) => { emails.push(input) },
    sendTelegram: async () => { throw new Error('Telegram must not be called without config') },
  }
  const first = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(first.records.length, 1)
  assert.equal(first.records[0].reportStored, true)
  assert.equal(first.records[0].email.status, 'sent')
  assert.equal(first.records[0].email.recipients, 2)
  assert.equal(first.records[0].telegram.status, 'skipped_not_applicable')
  assert.equal(emails.length, 1)
  assert.deepEqual(emails[0].to, ['owner@example.com', 'ops@example.com'])
  assert.equal(new Set(emails.map(email => email.subject)).size, 1)

  const second = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(second.records[0].email.status, 'skipped_duplicate')
  assert.equal(emails.length, 1, 'rerun must not send a duplicate daily briefing')

  const weekly = await runScheduledReports({ preset: 'weekly', ...deps })
  assert.equal(weekly.records[0].email.status, 'skipped_not_applicable')
  assert.equal(emails.length, 1)
})

test('failed email delivery releases its claim so a retry can succeed', async () => {
  const store = new MemoryReportKvStore()
  let calls = 0
  const deps = {
    owners: [{ id: 'owner-1' }],
    env: { SMTP_HOST: 'smtp', SMTP_USER: 'user', SMTP_PASS: 'pass', ANALYTICS_REPORT_EMAIL_TO: 'owner@example.com' },
    now: NOW,
    store,
    buildReport: async () => reportFor('daily', false),
    sendReportEmail: async () => {
      calls++
      if (calls === 1) throw new Error('smtp_timeout')
    },
    sendTelegram: async () => {},
  }
  const first = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(first.records[0].email.status, 'failed')
  assert.equal(first.records[0].email.error, 'smtp_timeout')
  const second = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(second.records[0].email.status, 'sent')
  assert.equal(calls, 2)
})

test('time-sensitive alerts are aggregated into one Telegram message and deduplicated', async () => {
  const store = new MemoryReportKvStore()
  const messages: Array<{ token: string; chatId: string; text: string }> = []
  const deps = {
    owners: [{ id: 'owner-1' }],
    env: {
      SMTP_HOST: 'smtp',
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
      ANALYTICS_REPORT_EMAIL_TO: 'owner@example.com',
      ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN: 'bot-token',
      ANALYTICS_ALERT_TELEGRAM_CHAT_ID: 'chat-1',
    },
    now: NOW,
    store,
    buildReport: async () => reportFor('daily'),
    sendReportEmail: async () => {},
    sendTelegram: async (input: { token: string; chatId: string; text: string }) => { messages.push(input) },
  }
  const first = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(first.records[0].telegram.status, 'sent')
  assert.deepEqual(first.records[0].telegram.alerts.sort(), ['analytics_data_stale', 'analytics_sync_error'])
  assert.equal(messages.length, 1)
  assert.ok(messages[0].text.includes('CRITICAL'))
  assert.ok(messages[0].text.includes('WARN'))
  assert.equal(messages[0].chatId, 'chat-1')

  const repeat = await runScheduledReports({ preset: 'daily', ...deps })
  assert.equal(repeat.records[0].telegram.status, 'skipped_duplicate')
  assert.equal(messages.length, 1, 'unchanged alert fingerprint is suppressed')

  const later = await runScheduledReports({ preset: 'daily', ...deps, now: new Date(NOW.getTime() + 25 * 3600_000) })
  assert.equal(later.records[0].telegram.status, 'sent')
  assert.equal(messages.length, 2, 'critical alerts may remind after the 24h cooldown')

  const noTelegramEnv = { ...deps.env }
  delete (noTelegramEnv as Record<string, string>).ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN
  const unconfigured = await runScheduledReports({ preset: 'daily', ...deps, env: noTelegramEnv })
  assert.equal(unconfigured.records[0].telegram.status, 'skipped_unconfigured')
})

test('delivery fails closed without a dedupe store to prevent accidental duplicate sends', async () => {
  let sent = 0
  const result = await runScheduledReports({
    preset: 'daily',
    owners: [{ id: 'owner-1' }],
    env: {
      SMTP_HOST: 'smtp',
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
      ANALYTICS_REPORT_EMAIL_TO: 'owner@example.com',
      ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN: 'token',
      ANALYTICS_ALERT_TELEGRAM_CHAT_ID: 'chat',
    },
    now: NOW,
    store: null,
    buildReport: async () => reportFor('daily'),
    sendReportEmail: async () => { sent++ },
    sendTelegram: async () => { sent++ },
  })
  assert.equal(result.records[0].reportStored, false)
  assert.equal(result.records[0].email.status, 'skipped_store_unavailable')
  assert.equal(result.records[0].telegram.status, 'skipped_store_unavailable')
  assert.equal(sent, 0)
})

test('daily, weekly and monthly report schedules register deterministic repeatable jobs', async () => {
  const { registerReportSchedules, ANALYTICS_REPORT_JOB } = await import('../lib/analytics/queue')
  const keys = [
    'ANALYTICS_REPORT_ENABLED',
    'ANALYTICS_REPORT_DAILY_CRON',
    'ANALYTICS_REPORT_WEEKLY_CRON',
    'ANALYTICS_REPORT_MONTHLY_CRON',
  ] as const
  const previous = new Map(keys.map(key => [key, process.env[key]]))
  const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = []
  const fakeQueue = {
    add: async (name: string, data: unknown, opts: Record<string, unknown>) => {
      added.push({ name, data, opts })
      return { id: 'fake-job' }
    },
  }
  try {
    process.env.ANALYTICS_REPORT_ENABLED = 'true'
    process.env.ANALYTICS_REPORT_DAILY_CRON = '15 6 * * *'
    process.env.ANALYTICS_REPORT_WEEKLY_CRON = '30 6 * * 1'
    process.env.ANALYTICS_REPORT_MONTHLY_CRON = '45 6 1 * *'
    await registerReportSchedules(fakeQueue as unknown as import('bull').Queue)
    assert.deepEqual(added.map(item => item.name), [ANALYTICS_REPORT_JOB, ANALYTICS_REPORT_JOB, ANALYTICS_REPORT_JOB])
    assert.deepEqual(added.map(item => item.data), [{ preset: 'daily' }, { preset: 'weekly' }, { preset: 'monthly' }])
    assert.deepEqual(added.map(item => (item.opts.repeat as { cron: string }).cron), ['15 6 * * *', '30 6 * * 1', '45 6 1 * *'])
    assert.deepEqual(added.map(item => item.opts.jobId), [
      'postify-analytics-report-daily',
      'postify-analytics-report-weekly',
      'postify-analytics-report-monthly',
    ])

    added.length = 0
    process.env.ANALYTICS_REPORT_ENABLED = 'false'
    await registerReportSchedules(fakeQueue as unknown as import('bull').Queue)
    assert.equal(added.length, 0, 'ANALYTICS_REPORT_ENABLED=false disables all report schedules')
  } finally {
    for (const key of keys) {
      const value = previous.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('test database guard blocks remote databases during test runs only', () => {
  assert.equal(isTestRuntime({ NODE_TEST_CONTEXT: 'child-v8' }, []), true)
  assert.equal(isTestRuntime({}, ['node', '--test']), true)
  assert.equal(isTestRuntime({}, ['next', 'build']), false)
  assert.doesNotThrow(() => assertSafeTestDatabase({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/postify_test' }, []))
  assert.doesNotThrow(() => assertSafeTestDatabase({ TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/test' }, []))
  assert.throws(
    () => assertSafeTestDatabase({ TEST_DATABASE_URL: 'postgresql://u:p@prod.db.internal:5432/postify', NODE_TEST_CONTEXT: 'child-v8' }, []),
    /Refusing to run tests against non-local TEST_DATABASE_URL host/,
  )
  assert.throws(
    () => assertSafeTestDatabase({ DATABASE_URL: 'postgresql://u:p@10.0.0.5:5432/postify', NODE_TEST_CONTEXT: 'child-v8' }, []),
    /non-local DATABASE_URL/,
  )
  assert.throws(
    () => assertSafeTestDatabase({ DATABASE_URL: 'postgresql://u:p@prod.db.internal/postify', TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1/test', NODE_TEST_CONTEXT: 'child-v8' }, []),
    /Refusing to run tests/,
  )
  assert.doesNotThrow(() => assertSafeTestDatabase(
    { DATABASE_URL: 'postgresql://u:p@prod.db.internal:5432/postify', NODE_TEST_CONTEXT: 'child-v8', POSTIFY_ALLOW_REMOTE_TEST_DB: '1' },
    [],
  ))
  assert.doesNotThrow(() => assertSafeTestDatabase({ DATABASE_URL: 'postgresql://u:p@prod.db.internal:5432/postify' }, ['next', 'build']))
})
