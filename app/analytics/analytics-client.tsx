'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { PLATFORMS } from '@/lib/platforms'
import { addDaysIso, todayUtc } from '@/lib/analytics/dates'
import { formatDayLabel } from '@/lib/day-label'
import type {
  AnalyticsAccountOption,
  AnalyticsComparisonRow,
  AnalyticsDashboardResponse,
  AnalyticsFreshnessAccount,
  AnalyticsMetricSeries,
  AnalyticsMetricSummary,
  AnalyticsPaginationInfo,
  AnalyticsTopContentRow,
} from '@/lib/analytics/contracts'
import styles from './analytics.module.css'
import { AccountPortfolioPanel, ProviderActionCenterPanel, SyncBackfillPanel } from './panels'
import BrandManager from './brand-manager'
import ContentWorkspace from './content-workspace'
import TrafficWorkspace from './traffic-workspace'
import BrandSuggestionsPanel from './brand-suggestions'
import { Ga4WebsiteSettingsPanel, UtmSettingsPanel } from './ga4-settings'

const IntelligenceWorkspace = dynamic(() => import('./intelligence-workspace'), {
  ssr: false,
  loading: () => (
    <div className={styles.card}>
      <div className={styles.empty}>Loading intelligence workspace…</div>
    </div>
  ),
})

const PRIMARY_KPIS: Array<AnalyticsMetricSummary['metricKey']> = [
  'FOLLOWERS',
  'NET_FOLLOWER_GROWTH',
  'IMPRESSIONS',
  'REACH',
  'ENGAGEMENTS',
  'ENGAGEMENT_RATE',
  'PUBLISHING_ACTIVITY',
  'WEBSITE_CLICKS',
]

const ENGAGEMENT_KEYS: Array<AnalyticsMetricSummary['metricKey']> = [
  'LIKES',
  'COMMENTS',
  'SHARES',
  'SAVES',
  'LINK_CLICKS',
  'VIDEO_VIEWS',
  'CONTENT_VIEWS',
  'PIN_CLICKS',
  'WATCH_TIME_SECONDS',
  'PROFILE_VIEWS',
  'WEBSITE_CLICKS',
  'WEBSITE_CONVERSIONS',
  'FOLLOWER_GAINS',
  'FOLLOWER_LOSSES',
]

function formatCount(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`
  if (abs >= 10_000) return `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`
  return Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toLocaleString('en-US', { maximumFractionDigits: 1 })
}

function formatSeconds(value: number): string {
  if (value < 60) return `${Math.round(value)}s`
  if (value < 3600) return `${Math.round(value / 60)}m`
  return `${(value / 3600).toFixed(1)}h`
}

function formatValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (unit === 'ratio') return `${(value * 100).toFixed(2)}%`
  if (unit === 'seconds') return formatSeconds(value)
  return formatCount(value)
}

function formatExactValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  if (unit === 'ratio') return `${(value * 100).toFixed(4)}%`
  if (unit === 'seconds') return `${value.toFixed(0)} seconds`
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }) + ' UTC'
}

function formatDeltaText(delta: number, deltaPct: number | null, unit: string): string {
  const sign = delta > 0 ? '+' : ''
  if (unit === 'ratio') return `${sign}${(delta * 100).toFixed(2)} pp`
  const base = `${sign}${formatCount(delta)}`
  return deltaPct === null ? base : `${base} (${sign}${(deltaPct * 100).toFixed(1)}%)`
}

function platformMeta(platform: string): { icon: string; color: string; name: string } {
  const meta = PLATFORMS[platform as keyof typeof PLATFORMS]
  return meta ? { icon: meta.icon, color: meta.color, name: meta.name } : { icon: '?', color: '#7c6eff', name: platform }
}

function freshnessBadgeClass(state: string): string {
  switch (state) {
    case 'ok': return `${styles.badge} ${styles.badgeGood}`
    case 'stale':
    case 'never_synced': return `${styles.badge} ${styles.badgeWarn}`
    case 'error':
    case 'blocked': return `${styles.badge} ${styles.badgeBad}`
    default: return `${styles.badge} ${styles.badgeMuted}`
  }
}

function KpiCard({ metric }: { metric: AnalyticsMetricSummary }) {
  const hasData = metric.value !== null
  const showDelta = metric.comparable && metric.delta !== null
  const positive = showDelta && (metric.delta as number) > 0
  const deltaClass = !showDelta || metric.delta === 0
    ? styles.deltaNeutral
    : (positive === metric.higherIsBetter ? styles.deltaGood : styles.deltaBad)
  const coverage = metric.coverage
  const coveragePct = coverage.percent ?? 0
  const title = `${metric.description}\n${metric.caveat}\n${formatExactValue(metric.value, metric.unit)}`
  return (
    <div className={styles.kpiCard} title={title}>
      <div className={styles.kpiLabel}>{metric.label}</div>
      <div className={styles.kpiValue}>{formatValue(metric.value, metric.unit)}</div>
      {metric.metricKey === 'REACH' ? (
        <div className={styles.kpiMeta}>Daily reach only · not summed as unique people</div>
      ) : metric.metricKey === 'FOLLOWERS' ? (
        <div className={styles.kpiMeta}>Sum across accounts · not deduplicated people</div>
      ) : !hasData ? (
        <div className={styles.kpiMeta}>No provider data reported</div>
      ) : null}
      {showDelta ? (
        <div className={styles.kpiDeltaRow}>
          <span className={deltaClass}>{formatDeltaText(metric.delta as number, metric.deltaPct, metric.unit)}</span>
          <span className={styles.deltaNeutral}>vs prior period</span>
        </div>
      ) : metric.metricKey !== 'REACH' ? (
        <div className={styles.kpiMeta}>
          {metric.comparisonReason === 'coverage_mismatch'
            ? 'No comparable prior coverage'
            : metric.comparisonReason === 'missing_period_data'
              ? 'No comparable prior period'
              : 'Comparison unavailable'}
        </div>
      ) : null}
      <div className={styles.kpiMeta}>
        {coverage.accountsTotal > 0
          ? `${coveragePct}% coverage · ${coverage.accountsWithData}/${coverage.accountsTotal} accounts`
          : 'No accounts in scope'}
      </div>
      {coverage.accountsTotal > 0 && (
        <div className={styles.coverageBar}>
          <div className={styles.coverageFill} style={{ width: `${coveragePct}%` }} />
        </div>
      )}
    </div>
  )
}

function TrendChart({ series }: { series: AnalyticsMetricSeries | undefined }) {
  if (!series || series.points.length === 0) {
    return (
      <div className={styles.empty}>
        {series ? `No ${series.label.toLowerCase()} time series collected yet.` : 'No time series available.'}
      </div>
    )
  }
  const points = series.points
  const values = points.map(point => point.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || Math.max(Math.abs(max), 1)
  const low = min - span * 0.08
  const high = max + span * 0.08
  const width = 600
  const height = 150
  const padLeft = 8
  const padRight = 8
  const padTop = 10
  const padBottom = 20
  const plotWidth = width - padLeft - padRight
  const plotHeight = height - padTop - padBottom
  const coords = points.map((point, index) => {
    const x = points.length === 1 ? padLeft + plotWidth / 2 : padLeft + (index / (points.length - 1)) * plotWidth
    const y = padTop + plotHeight - ((point.value - low) / (high - low || 1)) * plotHeight
    return { ...point, x, y }
  })
  const path = coords.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ')
  const areaPath = `${path} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotHeight).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotHeight).toFixed(1)} Z`
  const first = points[0]
  const last = points[points.length - 1]
  return (
    <div className={styles.chartWrap}>
      <svg className={styles.chartSvg} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${series.label} trend`}>
        <title>{`${series.label}: ${formatValue(last.value, series.unit)} latest (${last.date})`}</title>
        <line x1={padLeft} y1={padTop + plotHeight} x2={width - padRight} y2={padTop + plotHeight} stroke="#ededf2" strokeWidth="1" />
        <path d={areaPath} className={styles.chartArea} />
        <path d={path} className={styles.chartLine} />
        <circle cx={coords[coords.length - 1].x} cy={coords[coords.length - 1].y} r="3.2" className={styles.chartDot} />
        <text x={padLeft} y={height - 3} className={styles.chartAxisLabel}>{formatDayLabel(first.date)}</text>
        <text x={width - padRight} y={height - 3} textAnchor="end" className={styles.chartAxisLabel}>{formatDayLabel(last.date)}</text>
        <text x={width - padRight} y={11} textAnchor="end" className={styles.chartAxisLabel}>{formatValue(max, series.unit)}</text>
        <text x={width - padRight} y={padTop + plotHeight - 3} textAnchor="end" className={styles.chartAxisLabel}>{formatValue(min, series.unit)}</text>
      </svg>
      {series.caveat && <p className={styles.footnote}>{series.caveat}</p>}
    </div>
  )
}

function ComparisonTable({
  rows,
  kind,
  onSelectBrand,
  onSelectPlatform,
  onSelectAccount,
}: {
  rows: AnalyticsComparisonRow[]
  kind: 'brand' | 'platform' | 'account'
  onSelectBrand?: (id: string) => void
  onSelectPlatform?: (platform: string) => void
  onSelectAccount?: (id: string) => void
}) {
  if (rows.length === 0) {
    return <div className={styles.empty}>No {kind === 'brand' ? 'brands' : kind === 'account' ? 'accounts' : 'platforms'} in the selected scope.</div>
  }
  const keys = ['FOLLOWERS', 'NET_FOLLOWER_GROWTH', 'IMPRESSIONS', 'ENGAGEMENTS', 'ENGAGEMENT_RATE', 'PUBLISHING_ACTIVITY'] as const
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>{kind === 'brand' ? 'Brand' : kind === 'account' ? 'Account' : 'Platform'}</th>
            <th className={styles.num}>{kind === 'account' ? 'Scope' : 'Accounts'}</th>
            <th className={styles.num}>Followers</th>
            <th className={styles.num}>Net growth</th>
            <th className={styles.num}>Impressions</th>
            <th className={styles.num}>Engagements</th>
            <th className={styles.num}>Eng. rate</th>
            <th className={styles.num}>Publishing</th>
            <th>Freshness</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const meta = platformMeta(row.platform ?? row.id)
            const freshnessText = row.freshness.lastSuccessAt
              ? formatDateTime(row.freshness.lastSuccessAt)
              : 'Never synced'
            return (
              <tr key={row.id}>
                <td>
                  {kind === 'platform' ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <span className={styles.platformMark} style={{ background: `${meta.color}22`, color: meta.color }}>{meta.icon}</span>
                      <button className={styles.rowLink} onClick={() => onSelectPlatform?.(row.platform ?? row.id)}>{meta.name}</button>
                    </span>
                  ) : kind === 'account' ? (
                    <>
                      <button className={styles.rowLink} onClick={() => onSelectAccount?.(row.accountId ?? row.id)}>{row.label}</button>
                      {row.subtitle && <span className={styles.subtle}>{row.subtitle}</span>}
                    </>
                  ) : (
                    <>
                      <button className={styles.rowLink} onClick={() => onSelectBrand?.(row.id)}>{row.label}</button>
                      {row.subtitle && <span className={styles.subtle}>{row.subtitle}{row.id.startsWith('default:') ? ' · useful filter, not a business' : ''}</span>}
                    </>
                  )}
                </td>
                <td className={styles.num}>{row.accountCount}</td>
                {keys.map(key => {
                  const metric = row.metrics[key]
                  return (
                    <td key={key} className={styles.num} title={metric ? `${metric.label}: ${formatExactValue(metric.value, metric.unit)}` : undefined}>
                      {formatValue(metric?.value, metric?.unit ?? 'count')}
                      {metric && metric.coverage.accountsTotal > 0 && metric.value !== null && (
                        <span className={styles.subtle}>{metric.coverage.accountsWithData}/{metric.coverage.accountsTotal} acct</span>
                      )}
                    </td>
                  )
                })}
                <td>
                  {freshnessText}
                  {row.freshness.blockedAccounts > 0 && (
                    <span className={styles.subtle}>{row.freshness.blockedAccounts} blocked</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TopContentTable({ rows, onSelectAccount, compact = false }: { rows: AnalyticsTopContentRow[]; onSelectAccount?: (id: string) => void; compact?: boolean }) {
  if (rows.length === 0) {
    return (
      <div className={styles.empty}>
        <div className={styles.emptyTitle}>No content metrics collected yet</div>
        Sync a supported provider (LinkedIn Company Page, Bluesky, Tumblr) to populate content performance.
      </div>
    )
  }
  const columns: Array<{ key: keyof AnalyticsTopContentRow['metrics']; label: string }> = [
    { key: 'ENGAGEMENTS', label: 'Engagements' },
    { key: 'IMPRESSIONS', label: 'Impressions' },
    { key: 'LIKES', label: 'Likes' },
    { key: 'COMMENTS', label: 'Comments' },
    { key: 'SHARES', label: 'Shares' },
    { key: 'SAVES', label: 'Saves' },
  ]
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Content</th>
            <th>Platform / account</th>
            <th>Published</th>
            <th>Source</th>
            {columns.map(column => <th key={column.key} className={styles.num}>{column.label}</th>)}
            <th>Snapshot</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id}>
              <td style={{ maxWidth: 280 }}>
                {row.providerUrl ? (
                  <a href={row.providerUrl} target="_blank" rel="noopener noreferrer" className={styles.rowLink} title={row.caption?.trim() || row.providerContentId}>
                    {compact ? ((row.caption?.trim().slice(0, 140) || row.providerContentId) + ((row.caption?.trim().length ?? 0) > 140 ? '…' : '')) : (row.caption?.trim() || row.providerContentId)}
                  </a>
                ) : (
                  <span title={row.caption?.trim() || row.providerContentId}>{compact ? ((row.caption?.trim().slice(0, 140) || row.providerContentId) + ((row.caption?.trim().length ?? 0) > 140 ? '…' : '')) : (row.caption?.trim() || row.providerContentId)}</span>
                )}
                {row.mediaType && <span className={styles.subtle}>{row.mediaType}</span>}
              </td>
              <td>
                {platformMeta(row.platform).name}
                <span className={styles.subtle}>
                  {onSelectAccount ? (
                    <button className={styles.rowLink} onClick={() => onSelectAccount(row.accountId)}>{row.accountName}</button>
                  ) : row.accountName}
                  {row.brandName ? ` · ${row.brandName}` : ''}
                </span>
              </td>
              <td>{row.publishedAt ? formatDateTime(row.publishedAt) : '—'}</td>
              <td>
                <span className={`${styles.badge} ${row.source === 'POSTIFY' ? styles.badgeAccent : styles.badgeMuted}`}>
                  {row.source === 'POSTIFY' ? 'Postify' : 'Historical'}
                </span>
              </td>
              {columns.map(column => (
                <td key={column.key} className={styles.num}>
                  {formatValue(row.metrics[column.key], 'count')}
                </td>
              ))}
              <td>{row.lastSnapshotDate ? formatDayLabel(row.lastSnapshotDate) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Pager({
  info,
  onPage,
}: {
  info: AnalyticsPaginationInfo
  onPage: (page: number) => void
}) {
  if (info.page <= 1 && !info.hasMore) return null
  const totalText = info.total !== null
    ? `of ${info.total}`
    : (info.hasMore ? 'more available' : '')
  return (
    <div className={styles.pager}>
      <span className={styles.cardHint}>
        Page {info.page} {totalText} · {info.pageSize} per page
      </span>
      <div className={styles.pagerActions}>
        <button className={styles.button} onClick={() => onPage(info.page - 1)} disabled={info.page <= 1}>
          Previous
        </button>
        <button className={styles.button} onClick={() => onPage(info.page + 1)} disabled={!info.hasMore}>
          Next
        </button>
      </div>
    </div>
  )
}

function FreshnessPanel({
  data,
  onPage,
}: {
  data: AnalyticsDashboardResponse
  onPage: (page: number) => void
}) {
  const summary = data.freshness.summary
  const providerBadge = (status: string): string => {
    if (status === 'implemented') return `${styles.badge} ${styles.badgeGood}`
    if (status === 'planned') return `${styles.badge} ${styles.badgeWarn}`
    if (status === 'paused' || status === 'paid_not_approved' || status === 'blocked') return `${styles.badge} ${styles.badgeBad}`
    return `${styles.badge} ${styles.badgeMuted}`
  }
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Data freshness &amp; coverage</h2>
        <span className={styles.cardHint}>UTC sync receipts · missing data is never shown as zero</span>
      </div>
      <div className={styles.freshnessChips}>
        <span className={`${styles.chip} ${summary.accountsAvailable > 0 ? styles.chipGood : styles.chipBad}`}>
          {summary.accountsAvailable}/{summary.accountsTotal} available collectors
        </span>
        <span className={styles.chip}>{summary.accountsWithData} with data</span>
        <span className={`${styles.chip} ${summary.accountsBlocked > 0 ? styles.chipWarn : ''}`}>{summary.accountsBlocked} blocked</span>
        <span className={styles.chip}>{summary.accountsNeverSynced} never synced</span>
        <span className={`${styles.chip} ${summary.accountsStale > 0 ? styles.chipWarn : ''}`}>{summary.accountsStale} stale</span>
        <span className={`${styles.chip} ${summary.accountsError > 0 ? styles.chipBad : ''}`}>{summary.accountsError} error</span>
        <span className={styles.chip}>Last success: {formatDateTime(summary.lastSuccessAt)}</span>
      </div>
      {summary.blockedReasons.length > 0 && (
        <div className={styles.freshnessChips}>
          {summary.blockedReasons.map(reason => (
            <span key={reason.code} className={styles.chip} title={reason.code}>
              {reason.code.replace(/^missing_scope:/, 'Missing scope: ').replace(/_/g, ' ')} · {reason.count}
            </span>
          ))}
        </div>
      )}
      {data.freshness.accounts.length === 0 ? (
        <div className={styles.empty}>No social accounts in the selected scope.</div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Account</th>
                <th>Platform</th>
                <th>Capability</th>
                <th>Last success</th>
                <th>Latest attempt</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {data.freshness.accounts.map((account: AnalyticsFreshnessAccount) => (
                <tr key={account.accountId}>
                  <td>
                    {account.accountName}
                    {account.brandName && <span className={styles.subtle}>{account.brandName}</span>}
                  </td>
                  <td>{platformMeta(account.platform).name}<span className={styles.subtle}>{account.accountType}</span></td>
                  <td style={{ maxWidth: 260 }}>
                    <span className={styles.badge}>{account.capabilityStatus.replace(/_/g, ' ')}</span>
                    <span className={styles.subtle}>
                      {account.missingScopes.length > 0
                        ? `Missing: ${account.missingScopes.join(', ')}`
                        : account.capabilityReason}
                    </span>
                  </td>
                  <td>{formatDateTime(account.lastSuccessAt)}</td>
                  <td>
                    {formatDateTime(account.lastAttemptAt)}
                    {account.latestRunStatus && <span className={styles.subtle}>Run: {account.latestRunStatus}</span>}
                  </td>
                  <td>
                    <span className={freshnessBadgeClass(account.state)}>{account.state.replace(/_/g, ' ')}</span>
                    <span className={styles.subtle}>Stale after {account.staleAfterHours}h</span>
                    {account.lastErrorCode && <span className={styles.subtle}>{account.lastErrorCode}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.freshness.truncated && <p className={styles.footnote}>Showing {data.freshness.accounts.length} accounts on this page.</p>}
        </div>
      )}
      <Pager info={data.pagination.freshness} onPage={onPage} />
      <details className={styles.details}>
        <summary>Provider capability &amp; blockers ({data.capabilities.length} providers)</summary>
        <div className={styles.providerList}>
          {data.capabilities.map(provider => (
            <div key={provider.providerKey} className={styles.providerItem}>
              <div className={styles.providerName}>
                <span>{provider.label}</span>
                <span className={providerBadge(provider.collectorStatus)}>{provider.collectorStatus.replace(/_/g, ' ')}</span>
              </div>
              <div className={styles.providerMeta}>
                {provider.missingScopes.length > 0 && <div>Missing scopes: {provider.missingScopes.join(', ')}</div>}
                {provider.blockers.length > 0 && <div>{provider.blockers.join(' · ')}</div>}
                {!provider.missingScopes.length && !provider.blockers.length && <div>Ready with current scopes.</div>}
                <div>{provider.costs}</div>
              </div>
            </div>
          ))}
        </div>
      </details>
    </div>
  )
}

function PublishingSection({ data }: { data: AnalyticsDashboardResponse }) {
  const publishing = data.publishing
  const maxCount = Math.max(...publishing.chartData.map(item => item.count), 1)
  const platformRows = Object.entries(publishing.platformStats)
    .map(([platform, accounts]) => ({
      platform,
      total: accounts.reduce((sum, account) => sum + account.count, 0),
      accounts,
    }))
    .sort((a, b) => b.total - a.total)
  const totalAcross = platformRows.reduce((sum, row) => sum + row.total, 0)
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Publishing activity · Postify history</h2>
        <span className={styles.cardHint}>Successful destination publishes in the selected period</span>
      </div>
      <div className={styles.publishGrid}>
        {[
          { label: 'Total posts', value: publishing.summary.totalPosts },
          { label: 'Published in period', value: publishing.summary.publishedInPeriod },
          { label: 'Destinations reached', value: publishing.summary.successTargets },
          { label: 'Success rate', value: `${publishing.summary.successRate}%` },
          { label: 'Scheduled now', value: publishing.summary.scheduledNow },
        ].map(stat => (
          <div key={stat.label} className={styles.publishStat}>
            <div className={styles.metricTileLabel}>{stat.label}</div>
            <div className={styles.publishStatValue}>{stat.value}</div>
          </div>
        ))}
      </div>
      <div className={styles.publishingGrid}>
        <div>
          <div className={styles.cardHint} style={{ marginBottom: 8 }}>Daily publishes in period</div>
          {publishing.chartData.length === 0 ? (
            <div className={styles.empty}>No successful Postify publishes in this period</div>
          ) : (
            <div className={styles.miniBarChart}>
              {publishing.chartData.map((item, index) => (
                <div key={index} className={styles.miniBarCol} title={`${item.day}: ${item.count}`}>
                  <div className={styles.miniBar} style={{ height: `${Math.round((item.count / maxCount) * 84)}%` }} />
                  <span className={styles.miniBarLabel}>{item.day}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className={styles.cardHint} style={{ marginBottom: 8 }}>Posts by platform</div>
          {platformRows.length === 0 ? (
            <div className={styles.empty}>No successful destination publishes in this period</div>
          ) : (
            <div className={styles.breakdownList}>
              {platformRows.map(row => {
                const meta = platformMeta(row.platform)
                const pct = totalAcross > 0 ? Math.round((row.total / totalAcross) * 100) : 0
                return (
                  <div key={row.platform}>
                    <div className={styles.breakdownRow}>
                      <span className={styles.platformMark} style={{ background: `${meta.color}22`, color: meta.color }}>{meta.icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 12, color: 'var(--text)' }}>{meta.name}</span>
                          <span style={{ fontSize: 11, color: 'var(--text3)', fontVariantNumeric: 'tabular-nums' }}>{row.total} ({pct}%)</span>
                        </div>
                        <div className={styles.barTrack}>
                          <div className={styles.barFill} style={{ width: `${pct}%`, background: meta.color }} />
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <div>
          <div className={styles.cardHint} style={{ marginBottom: 8 }}>Recent activity</div>
          {publishing.recentPosts.length === 0 ? (
            <div className={styles.empty}>No recent posts</div>
          ) : (
            <div className={styles.recentList}>
              {publishing.recentPosts.map(post => {
                const color = post.status === 'PUBLISHED' ? '#3ecf8e' : post.status === 'PARTIAL' ? '#f5a623' : '#ff5f5f'
                return (
                  <div key={post.id} className={styles.recentRow}>
                    <span className={styles.activityDot} style={{ background: color }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className={styles.recentText}>{post.text}</div>
                      <div className={styles.recentMeta}>
                        {post.publishedAt ? formatDateTime(post.publishedAt) : '—'} · {post.successCount}/{post.destinations} destinations
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}



const WORKSPACE_VIEWS = [
  { key: 'overview', label: 'Overview' },
  { key: 'brands', label: 'Brands' },
  { key: 'content', label: 'Content' },
  { key: 'traffic', label: 'Traffic & conversions' },
  { key: 'accounts', label: 'Accounts & inventory' },
  { key: 'operations', label: 'Operations' },
  { key: 'intelligence', label: 'Intelligence' },
] as const
type WorkspaceView = typeof WORKSPACE_VIEWS[number]['key']

const BRAND_WORKSPACE_KPIS: Array<AnalyticsMetricSummary['metricKey']> = [
  'FOLLOWERS', 'NET_FOLLOWER_GROWTH', 'FOLLOWER_GAINS', 'FOLLOWER_LOSSES',
  'IMPRESSIONS', 'ENGAGEMENTS', 'ENGAGEMENT_RATE', 'LINK_CLICKS',
  'PROFILE_VIEWS', 'PUBLISHING_ACTIVITY', 'VIDEO_VIEWS', 'CONTENT_VIEWS',
]

function formatDelta(value: number | null, pct: number | null, unit: string): string {
  if (value === null) return '—'
  const sign = value > 0 ? '+' : ''
  if (unit === 'ratio') return `${sign}${(value * 100).toFixed(2)} pp`
  return pct === null ? `${sign}${formatCount(value)}` : `${sign}${formatCount(value)} (${sign}${(pct * 100).toFixed(1)}%)`
}

function ChangeDiagnosticsCard({ diagnostics }: { diagnostics: AnalyticsDashboardResponse['changeDiagnostics'] }) {
  if (!diagnostics || diagnostics.length === 0) return null
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Performance change diagnostics</h2>
        <span className={styles.cardHint}>Factual account-level context for current vs previous period · descriptive, not causal</span>
      </div>
      <div className={styles.diagnosticsGrid}>
        {diagnostics.map(item => (
          <div key={item.metricKey} className={styles.diagnosticCard}>
            <div className={styles.diagnosticHead}>
              <strong>{item.label}</strong>
              <span className={`${styles.badge} ${item.comparable ? styles.badgeMuted : styles.badgeWarn}`}>
                {item.comparable ? 'comparable' : item.comparisonReason ?? 'not comparable'}
              </span>
            </div>
            <div className={styles.diagnosticNumbers}>
              <span><strong>{formatCount(item.current ?? 0)}</strong> current</span>
              <span><strong>{formatCount(item.previous ?? 0)}</strong> previous</span>
              <span className={(item.delta ?? 0) < 0 ? styles.deltaBad : (item.delta ?? 0) > 0 ? styles.deltaGood : styles.deltaNeutral}>
                {formatDelta(item.delta, item.deltaPct, 'count')}
              </span>
            </div>
            <div className={styles.diagnosticMeta}>
              Coverage: {item.accountsWithDataCurrent}/{item.accountsTotal} current · {item.accountsWithDataPrevious}/{item.accountsTotal} previous
            </div>
            {item.topDecliners.length > 0 && (
              <div className={styles.diagnosticList}>
                <span className={styles.filterLabel}>Largest decreases</span>
                {item.topDecliners.slice(0, 3).map(row => (
                  <span key={row.accountId} className={styles.subtle}>
                    {row.accountName} ({row.platform}): {formatCount(row.previous ?? 0)} → {formatCount(row.current ?? 0)} ({formatDelta(row.delta, row.deltaPct, 'count')})
                  </span>
                ))}
              </div>
            )}
            {item.notes.length > 0 && <p className={styles.footnote}>{item.notes[0]}{item.notes[1] ? ` ${item.notes[1]}` : ''}</p>}
          </div>
        ))}
      </div>
      <p className={styles.footnote}>
        These diagnostics compare recorded provider metrics for equal-length UTC windows and show account coverage/day mismatches where relevant. They do not establish causality; publishing frequency, provider reporting latency and historical availability are separate factors.
      </p>
    </div>
  )
}

function CoverageStrip({
  data,
  onNavigate,
}: {
  data: AnalyticsDashboardResponse
  onNavigate: (view: WorkspaceView) => void
}) {
  const summary = data.accountCoverage
  const fresh = data.freshness.summary
  return (
    <div className={styles.coverageStrip}>
      <div className={styles.coverageStripItems}>
        <span className={`${styles.chip} ${summary.analyticsActive > 0 ? styles.chipGood : ''}`}>Analytics active: {summary.analyticsActive}/{summary.connectedAccountsTotal}</span>
        <span className={`${styles.chip} ${summary.partialMetricCoverage > 0 ? styles.chipWarn : ''}`}>Partial coverage: {summary.partialMetricCoverage}</span>
        <span className={`${styles.chip} ${summary.requiresPermissions > 0 ? styles.chipWarn : ''}`}>Permissions needed: {summary.requiresPermissions}</span>
        <span className={`${styles.chip} ${summary.connectedAccountsWithoutInventory > 0 ? styles.chipWarn : styles.chipGood}`}>Inventory: {summary.connectedAccountsTotal - summary.connectedAccountsWithoutInventory}/{summary.connectedAccountsTotal} registered</span>
        <span className={`${styles.chip} ${fresh.accountsError > 0 ? styles.chipBad : fresh.accountsStale > 0 ? styles.chipWarn : styles.chipGood}`}>Freshness: {fresh.accountsWithData} with data · {fresh.accountsError} errors · {fresh.accountsStale} stale</span>
        <span className={styles.chip}>Last success: {formatDateTime(fresh.lastSuccessAt)}</span>
      </div>
      <div className={styles.coverageStripActions}>
        <button className={styles.button} type="button" onClick={() => onNavigate('accounts')}>Accounts &amp; inventory</button>
        <button className={styles.button} type="button" onClick={() => onNavigate('operations')}>Freshness &amp; operations</button>
      </div>
    </div>
  )
}

export default function AnalyticsClient({
  initialData,
  initialError,
  initialQueryString,
  initialView,
  initialCacheInfo,
}: {
  initialData: AnalyticsDashboardResponse | null
  initialError: string | null
  initialQueryString: string
  initialView: string
  initialCacheInfo?: { status: string; source: string | null; ageSeconds: number; refreshing: boolean } | null
}) {
  const [queryString, setQueryString] = useState(initialQueryString)
  const [data, setData] = useState<AnalyticsDashboardResponse | null>(initialData)
  const [cacheInfo, setCacheInfo] = useState<{ status: string; source: string | null; ageSeconds: number; refreshing: boolean } | null>(initialCacheInfo ?? null)
  const [loading, setLoading] = useState(!initialData && !initialError)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(initialError)
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [accountOptions, setAccountOptions] = useState<AnalyticsAccountOption[]>([])
  const [accountOptionsLoading, setAccountOptionsLoading] = useState(true)

  // The global brand switcher navigates with the Next router, which re-renders
  // the server page with a normalized query string (?brand=<key> resolved to
  // brandId) without remounting this client component. Mirror that normalized
  // server prop into local state AND the address bar so subsequent in-page
  // filter changes keep the resolved brandId instead of dropping brand scoping.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync normalized server query prop into local state
    setQueryString(prev => (prev === initialQueryString ? prev : initialQueryString))
    if (typeof window !== 'undefined') {
      const current = window.location.search.replace(/^\?/, '')
      if (current !== initialQueryString) {
        const url = initialQueryString ? `/analytics?${initialQueryString}` : '/analytics'
        window.history.replaceState(null, '', url)
      }
    }
  }, [initialQueryString])

  const searchParams = useMemo(() => new URLSearchParams(queryString), [queryString])
  const rawView = searchParams.get('view') || initialView || 'overview'
  const view: WorkspaceView = WORKSPACE_VIEWS.some(item => item.key === rawView) ? rawView as WorkspaceView : 'overview'
  const filters = useMemo(() => ({
    from: searchParams.get('from') ?? '',
    to: searchParams.get('to') ?? '',
    brandId: searchParams.get('brandId') ?? '',
    platform: searchParams.get('platform') ?? '',
    accountId: searchParams.get('accountId') ?? '',
  }), [searchParams])
  const dashboardQueryString = useMemo(() => {
    const params = new URLSearchParams(queryString)
    params.delete('view')
    if (view === 'brands') params.set('includeAccounts', '1')
    return params.toString()
  }, [queryString, view])
  const lastFetchedQuery = useRef(dashboardQueryString)

  const fetchDashboard = useCallback(async (targetQuery: string, signal?: AbortSignal, background = false) => {
    if (background) setRefreshing(true)
    else setRefreshing(true)
    try {
      const res = await fetch(`/api/analytics${targetQuery ? `?${targetQuery}` : ''}`, { cache: 'no-store', signal })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load analytics.')
        return
      }
      setData(json as AnalyticsDashboardResponse)
      const cacheHeader = res.headers.get('x-analytics-cache') || ''
      const [status, source] = cacheHeader.split('-')
      const age = Number(res.headers.get('x-analytics-cache-age'))
      setCacheInfo({
        status: status || '',
        source: source || null,
        ageSeconds: Number.isFinite(age) ? age : 0,
        refreshing: res.headers.get('x-analytics-cache-stale') === '1',
      })
      setError(null)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setError('Could not load analytics. Check the connection and retry.')
    } finally {
      if (!signal?.aborted) {
        setRefreshing(false)
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const target = dashboardQueryString
    if (target === lastFetchedQuery.current) return
    lastFetchedQuery.current = target
    const controller = new AbortController()
    void fetchDashboard(target, controller.signal)
    return () => controller.abort()
  }, [dashboardQueryString, fetchDashboard])

  useEffect(() => {
    const onPop = () => {
      const next = window.location.search.replace(/^\?/, '')
      setQueryString(next)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const updateParams = useCallback((mutate: (params: URLSearchParams) => void, push = false) => {
    // Seed from the resolved query state (which includes brandId mapped from
    // the global brand switcher), not the raw address bar.
    const params = new URLSearchParams(queryString)
    mutate(params)
    const next = params.toString()
    setQueryString(next)
    const url = next ? `/analytics?${next}` : '/analytics'
    if (push) window.history.pushState(null, '', url)
    else window.history.replaceState(null, '', url)
  }, [queryString])

  const setFilter = useCallback((key: string, value: string, push = false) => {
    updateParams(params => {
      if (value) params.set(key, value)
      else params.delete(key)
      if (key === 'brandId' || key === 'platform') params.delete('accountId')
      params.delete('brandsPage')
      params.delete('freshnessPage')
      params.delete('contentPage')
      params.delete('accountsPage')
    }, push)
  }, [updateParams])

  const setPage = useCallback((key: 'brandsPage' | 'freshnessPage' | 'contentPage' | 'accountsPage', page: number) => {
    updateParams(params => {
      if (page > 1) params.set(key, String(page))
      else params.delete(key)
    })
  }, [updateParams])

  const setView = useCallback((nextView: WorkspaceView, extra?: (params: URLSearchParams) => void) => {
    updateParams(params => {
      if (nextView === 'overview') params.delete('view')
      else params.set('view', nextView)
      extra?.(params)
    }, true)
  }, [updateParams])

  const setPreset = useCallback((days: number) => {
    updateParams(params => {
      const to = todayUtc()
      params.set('from', addDaysIso(to, -(days - 1)))
      params.set('to', to)
      params.delete('brandsPage')
      params.delete('freshnessPage')
      params.delete('contentPage')
      params.delete('accountsPage')
    })
  }, [updateParams])

  const clearFilters = useCallback(() => {
    updateParams(params => {
      // Keep brand scoping (brand + resolved brandId) intact: the global brand
      // switcher owns the workspace scope; Reset filters only clears local
      // date/platform/account/pagination filters.
      for (const key of ['from', 'to', 'platform', 'accountId', 'brandsPage', 'freshnessPage', 'contentPage', 'accountsPage']) params.delete(key)
    })
  }, [updateParams])

  const refreshData = useCallback(async () => {
    lastFetchedQuery.current = dashboardQueryString
    await fetchDashboard(dashboardQueryString)
  }, [dashboardQueryString, fetchDashboard])

  const dataBrandId = data?.filters.brandId ?? ''
  const dataPlatform = data?.filters.platform ?? ''
  useEffect(() => {
    if (!initialData && !dataBrandId && !dataPlatform) return
    const controller = new AbortController()
    const params = new URLSearchParams()
    if (dataBrandId) params.set('brandId', dataBrandId)
    if (dataPlatform) params.set('platform', dataPlatform)
    fetch(`/api/analytics/account-options${params.toString() ? `?${params.toString()}` : ''}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async res => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (!res.ok) return
        setAccountOptions(Array.isArray(json.accounts) ? json.accounts : [])
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setAccountOptionsLoading(false)
      })
    return () => controller.abort()
  }, [dataBrandId, dataPlatform, initialData])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  const handleSync = useCallback(async () => {
    setSyncing(true)
    try {
      const body: Record<string, string> = { mode: 'MANUAL' }
      if (data?.filters.accountId) body.accountId = data.filters.accountId
      else if (data?.filters.brandId) body.brandId = data.filters.brandId
      const res = await fetch('/api/analytics/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      if (!res.ok) {
        setToast({ text: json.error || 'Could not queue analytics sync.', error: true })
        return
      }
      const queued = Array.isArray(json.queued) ? json.queued.length : 0
      const skipped = Array.isArray(json.skipped) ? json.skipped.length : 0
      setToast({
        text: `Queued ${queued} sync job${queued === 1 ? '' : 's'}${skipped ? ` · ${skipped} provider${skipped === 1 ? '' : 's'} blocked` : ''}. Refresh shortly for new snapshots.`,
      })
      setTimeout(() => { void refreshData() }, 1800)
    } catch {
      setToast({ text: 'Could not queue analytics sync.', error: true })
    } finally {
      setSyncing(false)
    }
  }, [data, refreshData])

  const effectiveAccountOptions = useMemo(() => {
    if (accountOptions.length > 0) return accountOptions
    const legacy = data?.options.accounts ?? []
    return legacy.filter(account => {
      if (filters.brandId && account.brandId !== filters.brandId) return false
      if (filters.platform && account.platform !== filters.platform) return false
      return true
    })
  }, [accountOptions, data, filters.brandId, filters.platform])

  if (loading && !data) {
    return <div className={styles.loading}>Loading analytics…</div>
  }
  if (error && !data) {
    return (
      <div className={styles.page}>
        <div className={styles.pageError}>
          {error}
          <div style={{ marginTop: 10 }}>
            <button className={styles.button} onClick={() => void refreshData()}>Retry</button>
          </div>
        </div>
      </div>
    )
  }
  if (!data) return null

  const kpiMap = new Map(data.kpis.map(metric => [metric.metricKey, metric]))
  const providerDataAvailable = data.freshness.summary.accountsWithData > 0
  const lastSuccess = data.freshness.summary.lastSuccessAt
  const selectedBrandRow = data.brands.find(row => !row.id.startsWith('default:')) ?? null
  const isUnclassifiedScope = Boolean(data.scope.brandId && data.scope.brandId.startsWith('default:'))
  const verifiedBrandRows = data.brands.filter(row => !row.id.startsWith('default:'))
  const unclassifiedRow = data.brands.find(row => row.id.startsWith('default:')) ?? null
  const contentFilters = {
    from: filters.from || data.period.from,
    to: filters.to || data.period.to,
    brandId: filters.brandId,
    platform: filters.platform,
    accountId: filters.accountId,
  }
  const navigateBrand = (brandId: string) => {
    setView('brands', params => { params.set('brandId', brandId); params.delete('accountId') })
  }
  const navigateAccount = (accountId: string) => {
    updateParams(params => { params.set('accountId', accountId); params.delete('view') }, true)
  }
  const activePreset = (days: number) => {
    const to = todayUtc()
    const from = addDaysIso(to, -(days - 1))
    return (filters.from || data.period.from) === from && (filters.to || data.period.to) === to
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Analytics</h1>
          <p className={styles.subtitle}>
            Multi-brand social intelligence · {data.period.from} to {data.period.to} (UTC) · comparing {data.period.previous.from} to {data.period.previous.to}
          </p>
        </div>
        <div className={styles.headerActions}>
          {cacheInfo && cacheInfo.status && cacheInfo.status !== 'BYPASS' && (
            <span className={`${styles.chip} ${cacheInfo.status === 'STALE' ? styles.chipWarn : ''}`} title="Dashboard response cache freshness">
              {cacheInfo.status === 'STALE'
                ? `Cached view ${cacheInfo.ageSeconds}s old · refreshing in background`
                : cacheInfo.status === 'HIT' ? `Cached view · ${cacheInfo.ageSeconds}s old` : 'Freshly built view'}
            </span>
          )}
          <span className={`${styles.chip} ${lastSuccess ? styles.chipGood : styles.chipWarn}`}>
            {lastSuccess ? `Synced ${formatDateTime(lastSuccess)}` : 'No provider sync yet'}
          </span>
          <button className={styles.button} onClick={() => void refreshData()} disabled={refreshing || loading}>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          <button className={`${styles.button} ${styles.buttonPrimary}`} onClick={() => void handleSync()} disabled={syncing}>
            {syncing ? 'Queueing…' : 'Sync now'}
          </button>
        </div>
      </div>

      <nav className={styles.workspaceTabs} aria-label="Analytics workspaces">
        {WORKSPACE_VIEWS.map(item => (
          <button
            key={item.key}
            type="button"
            className={`${styles.workspaceTab} ${view === item.key ? styles.workspaceTabActive : ''}`}
            onClick={() => setView(item.key)}
            aria-current={view === item.key ? 'page' : undefined}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {data.dataOrigin === 'fixture' && (
        <div className={styles.banner}>
          <strong>Development fixtures</strong>
          <span>This dashboard is showing isolated fixture data for development/testing. It is not production data.</span>
        </div>
      )}

      <div className={styles.toolbar}>
        <div className={styles.filterGroup}>
          <span className={styles.filterLabel}>Date range</span>
          <div className={styles.presets}>
            {[7, 30, 90].map(days => (
              <button
                key={days}
                className={`${styles.presetButton} ${activePreset(days) ? styles.presetButtonActive : ''}`}
                onClick={() => setPreset(days)}
              >
                {days}D
              </button>
            ))}
          </div>
        </div>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>From</span>
          <input className={styles.input} type="date" value={filters.from || data.period.from} onChange={event => setFilter('from', event.target.value)} />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>To</span>
          <input className={styles.input} type="date" value={filters.to || data.period.to} onChange={event => setFilter('to', event.target.value)} />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Brand</span>
          <select className={styles.select} value={filters.brandId} onChange={event => setFilter('brandId', event.target.value)} aria-label="Global brand selector">
            <option value="">All brands</option>
            {data.options.brands.map(brand => (
              <option key={brand.id} value={brand.id}>{brand.name} ({brand.accountCount})</option>
            ))}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Platform</span>
          <select className={styles.select} value={filters.platform} onChange={event => setFilter('platform', event.target.value)} aria-label="Global platform selector">
            <option value="">All platforms</option>
            {data.options.platforms.map(platform => (
              <option key={platform} value={platform}>{platformMeta(platform).name}</option>
            ))}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Account</span>
          <select className={styles.select} value={filters.accountId} onChange={event => setFilter('accountId', event.target.value)} aria-label="Global account selector">
            <option value="">{accountOptionsLoading ? 'Loading accounts…' : 'All accounts'}</option>
            {effectiveAccountOptions.map(account => (
              <option key={account.id} value={account.id}>{account.name} ({platformMeta(account.platform).name})</option>
            ))}
          </select>
        </label>
        {(filters.brandId || filters.platform || filters.accountId || filters.from || filters.to) && (
          <button className={styles.button} onClick={clearFilters}>Reset filters</button>
        )}
      </div>

      {(data.scope.brandId || data.scope.platform || data.scope.accountId) && (
        <div className={styles.freshnessChips}>
          <span className={`${styles.chip} ${styles.chipGood}`}>
            {data.scope.accountId ? 'Account detail' : data.scope.brandId ? (isUnclassifiedScope ? 'Unclassified accounts' : 'Brand detail') : 'Scope'}:
            {' '}{data.scope.accountName || data.scope.brandName || data.scope.platform || 'Scope'} · {data.scope.accountCount} account{data.scope.accountCount === 1 ? '' : 's'}
          </span>
          {data.scope.accountId && <button className={styles.button} type="button" onClick={() => setFilter('accountId', '')}>Back to scope</button>}
          {data.scope.brandId && view !== 'brands' && <button className={styles.button} type="button" onClick={() => navigateBrand(data.scope.brandId as string)}>Open brand workspace</button>}
        </div>
      )}

      {view === 'overview' && (
        <>
          {!providerDataAvailable && (
            <div className={styles.card}>
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No provider analytics collected yet</div>
                {data.freshness.summary.accountsTotal === 0
                  ? 'Connect social accounts first, then sync supported providers.'
                  : 'Publishing activity and capability blockers are available in Operations. Sync an available provider to populate follower, engagement and content metrics.'}
                {data.freshness.summary.accountsTotal > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <button className={`${styles.button} ${styles.buttonPrimary}`} onClick={() => void handleSync()} disabled={syncing}>
                      {syncing ? 'Queueing…' : 'Sync supported accounts'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <CoverageStrip data={data} onNavigate={setView} />

          <div className={styles.kpiGrid}>
            {PRIMARY_KPIS.map(key => {
              const metric = kpiMap.get(key)
              return metric ? <KpiCard key={key} metric={metric} /> : null
            })}
          </div>

          <div className={styles.sectionGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Audience growth</h2>
                <span className={styles.cardHint}>Follower snapshots · not deduplicated people</span>
              </div>
              <TrendChart series={data.series.FOLLOWERS} />
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Impressions trend</h2>
                <span className={styles.cardHint}>Daily additive flow</span>
              </div>
              <TrendChart series={data.series.IMPRESSIONS} />
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Engagement trend</h2>
                <span className={styles.cardHint}>Daily additive flow</span>
              </div>
              <TrendChart series={data.series.ENGAGEMENTS} />
            </div>
          </div>

          <ChangeDiagnosticsCard diagnostics={data.changeDiagnostics} />

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Engagement &amp; audience metrics</h2>
              <span className={styles.cardHint}>Missing provider metrics are shown as —, never zero</span>
            </div>
            <div className={styles.metricGrid}>
              {ENGAGEMENT_KEYS.map(key => {
                const metric = kpiMap.get(key)
                if (!metric) return null
                return (
                  <div key={key} className={styles.metricTile} title={`${metric.description}\n${metric.caveat}`}>
                    <div className={styles.metricTileLabel}>{metric.label}</div>
                    <div className={styles.metricTileValue}>{formatValue(metric.value, metric.unit)}</div>
                    <div className={styles.metricTileLabel} style={{ marginTop: 3 }}>
                      {metric.coverage.accountsWithData}/{metric.coverage.accountsTotal} accounts
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className={styles.twoColGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Brand performance comparison</h2>
                <span className={styles.cardHint}>Click a brand to open its workspace · Unclassified is not a business</span>
              </div>
              <ComparisonTable
                rows={data.brands}
                kind="brand"
                onSelectBrand={brandId => navigateBrand(brandId)}
              />
              <Pager info={data.pagination.brands} onPage={page => setPage('brandsPage', page)} />
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Platform comparison</h2>
                <span className={styles.cardHint}>Comparisons require matching periods and coverage</span>
              </div>
              <ComparisonTable
                rows={data.platforms}
                kind="platform"
                onSelectPlatform={platform => setFilter('platform', platform)}
              />
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Top-performing content</h2>
              <div className={styles.cardHeadActions}>
                <span className={styles.cardHint}>Latest lifetime content snapshots · provider metric definitions preserved</span>
                <button className={styles.button} type="button" onClick={() => setView('content')}>Open content workspace</button>
              </div>
            </div>
            <TopContentTable rows={data.topContent} onSelectAccount={navigateAccount} compact />
            <Pager info={data.pagination.topContent} onPage={page => setPage('contentPage', page)} />
          </div>
        </>
      )}

      {view === 'brands' && (
        <>
          {data.scope.brandId ? (
            <>
              <div className={styles.brandHero}>
                <div>
                  <span className={styles.filterLabel}>{isUnclassifiedScope ? 'Unclassified accounts · not a business brand' : 'Brand performance workspace'}</span>
                  <h2 className={styles.brandHeroTitle}>{isUnclassifiedScope ? 'Unclassified accounts' : (data.scope.brandName ?? selectedBrandRow?.label ?? 'Brand')}</h2>
                  <p className={styles.subtitle}>
                    {data.scope.accountCount} account{data.scope.accountCount === 1 ? '' : 's'} · {data.period.from} to {data.period.to} (UTC) · combined followers are sums across accounts, not unique people
                  </p>
                </div>
                <div className={styles.headerActions}>
                  <button className={styles.button} type="button" onClick={() => setFilter('brandId', '')}>All brands</button>
                  <button className={styles.button} type="button" onClick={() => setView('content')}>Brand content analytics</button>
                  {data.scope.brandId.startsWith('default:') && (
                    <button className={styles.button} type="button" onClick={() => {
                      setView('brands')
                      setTimeout(() => document.getElementById('brand-mapping-manager')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
                    }}>Review mapping</button>
                  )}
                </div>
              </div>
              <div className={styles.kpiGrid}>
                {BRAND_WORKSPACE_KPIS.map(key => {
                  const metric = kpiMap.get(key)
                  return metric ? <KpiCard key={key} metric={metric} /> : null
                })}
              </div>
              <div className={styles.sectionGrid}>
                <div className={styles.card}>
                  <div className={styles.cardHead}><h2 className={styles.cardTitle}>Audience growth</h2><span className={styles.cardHint}>Follower snapshots</span></div>
                  <TrendChart series={data.series.FOLLOWERS} />
                </div>
                <div className={styles.card}>
                  <div className={styles.cardHead}><h2 className={styles.cardTitle}>Impressions trend</h2><span className={styles.cardHint}>Daily additive flow</span></div>
                  <TrendChart series={data.series.IMPRESSIONS} />
                </div>
                <div className={styles.card}>
                  <div className={styles.cardHead}><h2 className={styles.cardTitle}>Engagement trend</h2><span className={styles.cardHint}>Daily additive flow</span></div>
                  <TrendChart series={data.series.ENGAGEMENTS} />
                </div>
              </div>
              <ChangeDiagnosticsCard diagnostics={data.changeDiagnostics} />
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <h2 className={styles.cardTitle}>Account-level comparisons</h2>
                  <span className={styles.cardHint}>Click an account to open individual account analytics · {data.pagination.accounts.total} account{data.pagination.accounts.total === 1 ? '' : 's'} in scope</span>
                </div>
                {data.accounts.length === 0 ? (
                  <div className={styles.empty}>{refreshing ? 'Loading account comparisons…' : 'No account comparisons available.'}</div>
                ) : (
                  <>
                    <ComparisonTable
                      rows={data.accounts}
                      kind="account"
                      onSelectAccount={navigateAccount}
                    />
                    <Pager info={data.pagination.accounts} onPage={page => setPage('accountsPage', page)} />
                  </>
                )}
              </div>
              <div className={styles.twoColGrid}>
                <div className={styles.card}>
                  <div className={styles.cardHead}><h2 className={styles.cardTitle}>Platform comparison</h2><span className={styles.cardHint}>Within selected brand scope</span></div>
                  <ComparisonTable rows={data.platforms} kind="platform" onSelectPlatform={platform => setFilter('platform', platform)} />
                </div>
                <div className={styles.card}>
                  <div className={styles.cardHead}><h2 className={styles.cardTitle}>Coverage &amp; freshness</h2><span className={styles.cardHint}>Account-level status in Accounts &amp; inventory</span></div>
                  <div className={styles.brandSummaryGrid}>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>Accounts in scope</div><div className={styles.metricTileValue}>{data.accountCoverage.connectedAccountsTotal}</div></div>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>Analytics active</div><div className={styles.metricTileValue}>{data.accountCoverage.analyticsActive}</div></div>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>Partial coverage</div><div className={styles.metricTileValue}>{data.accountCoverage.partialMetricCoverage}</div></div>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>Permissions needed</div><div className={styles.metricTileValue}>{data.accountCoverage.requiresPermissions}</div></div>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>With data</div><div className={styles.metricTileValue}>{data.freshness.summary.accountsWithData}</div></div>
                    <div className={styles.metricTile}><div className={styles.metricTileLabel}>Last success</div><div className={styles.metricTileValue} style={{ fontSize: 12 }}>{formatDateTime(data.freshness.summary.lastSuccessAt)}</div></div>
                  </div>
                </div>
              </div>
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <h2 className={styles.cardTitle}>Top-performing content in brand</h2>
                  <div className={styles.cardHeadActions}>
                    <span className={styles.cardHint}>Lifetime snapshots · missing metrics excluded from averages</span>
                    <button className={styles.button} type="button" onClick={() => setView('content')}>Open content workspace</button>
                  </div>
                </div>
                <TopContentTable rows={data.topContent} onSelectAccount={navigateAccount} compact />
                <Pager info={data.pagination.topContent} onPage={page => setPage('contentPage', page)} />
              </div>
            </>
          ) : (
            <>
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <h2 className={styles.cardTitle}>Brand performance overview</h2>
                  <span className={styles.cardHint}>Verified brands are kept separate from Unclassified accounts · combined followers are not unique people</span>
                </div>
                {verifiedBrandRows.length === 0 ? (
                  <div className={styles.empty}>
                    <div className={styles.emptyTitle}>No verified brands assigned yet</div>
                    Create a verified brand below or assign accounts during mapping review. Unclassified accounts are not treated as a business brand.
                  </div>
                ) : (
                  <div className={styles.brandCardsGrid}>
                    {verifiedBrandRows.map(row => (
                      <div key={row.id} className={styles.brandCard}>
                        <div className={styles.brandCardHead}>
                          <div>
                            <strong>{row.label}</strong>
                            <span className={styles.subtle}>{row.subtitle} · {row.accountCount} account{row.accountCount === 1 ? '' : 's'}</span>
                          </div>
                          <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => navigateBrand(row.id)}>Open workspace</button>
                        </div>
                        <div className={styles.brandCardMetrics}>
                          <div><span className={styles.filterLabel}>Followers</span><strong>{formatValue(row.metrics.FOLLOWERS?.value, 'count')}</strong><span className={styles.subtle}>{row.metrics.FOLLOWERS?.coverage.accountsWithData ?? 0}/{row.accountCount} acct</span></div>
                          <div><span className={styles.filterLabel}>Impressions</span><strong>{formatValue(row.metrics.IMPRESSIONS?.value, 'count')}</strong><span className={styles.subtle}>{row.metrics.IMPRESSIONS?.deltaPct !== null && row.metrics.IMPRESSIONS?.deltaPct !== undefined ? `${row.metrics.IMPRESSIONS.deltaPct > 0 ? '+' : ''}${(row.metrics.IMPRESSIONS.deltaPct * 100).toFixed(1)}% vs prior` : 'comparison withheld'}</span></div>
                          <div><span className={styles.filterLabel}>Engagements</span><strong>{formatValue(row.metrics.ENGAGEMENTS?.value, 'count')}</strong><span className={styles.subtle}>{row.metrics.ENGAGEMENTS?.deltaPct !== null && row.metrics.ENGAGEMENTS?.deltaPct !== undefined ? `${row.metrics.ENGAGEMENTS.deltaPct > 0 ? '+' : ''}${(row.metrics.ENGAGEMENTS.deltaPct * 100).toFixed(1)}% vs prior` : 'comparison withheld'}</span></div>
                          <div><span className={styles.filterLabel}>Eng. rate</span><strong>{formatValue(row.metrics.ENGAGEMENT_RATE?.value, 'ratio')}</strong><span className={styles.subtle}>{row.metrics.ENGAGEMENT_RATE?.coverage.accountsWithData ?? 0}/{row.accountCount} acct</span></div>
                          <div><span className={styles.filterLabel}>Publishing</span><strong>{formatValue(row.metrics.PUBLISHING_ACTIVITY?.value, 'count')}</strong><span className={styles.subtle}>Postify history</span></div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <Pager info={data.pagination.brands} onPage={page => setPage('brandsPage', page)} />
              </div>

              {unclassifiedRow && (
                <div className={`${styles.card} ${styles.unclassifiedCard}`}>
                  <div className={styles.cardHead}>
                    <h2 className={styles.cardTitle}>Unclassified accounts</h2>
                    <span className={styles.cardHint}>Not a business brand · review and assign after ownership is verified</span>
                  </div>
                  <div className={styles.brandCardHead}>
                    <div>
                      <strong>{unclassifiedRow.accountCount} account{unclassifiedRow.accountCount === 1 ? '' : 's'} currently unclassified</strong>
                      <span className={styles.subtle}>
                        Followers {formatValue(unclassifiedRow.metrics.FOLLOWERS?.value, 'count')} · Impressions {formatValue(unclassifiedRow.metrics.IMPRESSIONS?.value, 'count')} · Engagements {formatValue(unclassifiedRow.metrics.ENGAGEMENTS?.value, 'count')}
                      </span>
                    </div>
                    <div className={styles.headerActions}>
                      <button className={styles.button} type="button" onClick={() => navigateBrand(unclassifiedRow.id)}>View scope</button>
                      <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => document.getElementById('brand-mapping-manager')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Review mapping</button>
                    </div>
                  </div>
                </div>
              )}

              <div id="brand-mapping-manager">
                <BrandManager onChanged={() => void refreshData()} />
                <BrandSuggestionsPanel onChanged={() => void refreshData()} />
              </div>
            </>
          )}
        </>
      )}

      {view === 'content' && (
        <ContentWorkspace
          key={`${contentFilters.from}|${contentFilters.to}|${contentFilters.brandId}|${contentFilters.platform}|${contentFilters.accountId}`}
          filters={contentFilters}
          brands={data.options.brands}
          onViewAccount={navigateAccount}
        />
      )}

      {view === 'intelligence' && (
        <IntelligenceWorkspace
          key={`intelligence-${filters.from}|${filters.to}|${filters.brandId}|${filters.platform}|${filters.accountId}`}
          filters={{
            from: filters.from || data.period.from,
            to: filters.to || data.period.to,
            brandId: filters.brandId,
            platform: filters.platform,
            accountId: filters.accountId,
          }}
        />
      )}

      {view === 'traffic' && (
        <TrafficWorkspace
          key={`traffic-${filters.from}|${filters.to}|${filters.brandId}|${filters.platform}`}
          filters={{
            from: filters.from || data.period.from,
            to: filters.to || data.period.to,
            brandId: filters.brandId,
            platform: filters.platform,
          }}
          onOpenOperations={() => setView('operations')}
        />
      )}

      {view === 'accounts' && (
        <AccountPortfolioPanel
          key={`portfolio-${data.filters.brandId ?? 'all'}-${data.filters.platform ?? 'all'}`}
          initialCoverage={data.accountCoverage}
          initialBrandId={data.filters.brandId ?? ''}
          initialPlatform={data.filters.platform ?? ''}
          onChanged={() => void refreshData()}
          onViewAccount={navigateAccount}
        />
      )}

      {view === 'operations' && (
        <>
          <FreshnessPanel data={data} onPage={page => setPage('freshnessPage', page)} />
          <SyncBackfillPanel
            key={`sync-${data.filters.brandId ?? 'all'}-${data.filters.platform ?? 'all'}`}
            initialBrandId={data.filters.brandId ?? ''}
            initialPlatform={data.filters.platform ?? ''}
            brands={data.options.brands}
            onChanged={() => void refreshData()}
          />
          <Ga4WebsiteSettingsPanel />
          <UtmSettingsPanel />
          <ProviderActionCenterPanel />
          <PublishingSection data={data} />
        </>
      )}

      {toast && (
        <div className={`${styles.toast} ${toast.error ? styles.toastError : ''}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}
