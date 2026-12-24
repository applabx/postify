'use client'

import { useCallback, useEffect, useState } from 'react'
import type { TrafficAnalyticsResponse, TrafficKpi } from '@/lib/analytics/traffic'
import styles from './analytics.module.css'

function formatTrafficValue(value: number | null | undefined, unit: string, currency?: string | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (unit === 'ratio') return `${(value * 100).toFixed(2)}%`
  if (unit === 'currency') {
    const code = currency || 'USD'
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, maximumFractionDigits: 2 }).format(value)
    } catch {
      return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${code}`
    }
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function formatDeltaKpi(kpi: TrafficKpi): string {
  if (!kpi.comparable || kpi.delta === null) return kpi.comparisonReason ? `comparison withheld (${kpi.comparisonReason.replace(/_/g, ' ')})` : ''
  const sign = kpi.delta > 0 ? '+' : ''
  if (kpi.unit === 'ratio') return `${sign}${(kpi.delta * 100).toFixed(2)} pp vs prior`
  const base = `${sign}${formatTrafficValue(kpi.delta, kpi.unit, kpi.currency)}`
  return kpi.deltaPct === null ? `${base} vs prior` : `${base} (${sign}${(kpi.deltaPct * 100).toFixed(1)}%) vs prior`
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UTC'
}

function revenueText(revenue: TrafficAnalyticsResponse['summary']['revenue']): string {
  if (revenue.value !== null && revenue.currency) return formatTrafficValue(revenue.value, 'currency', revenue.currency)
  if (revenue.byCurrency.length > 1) return revenue.byCurrency.map(item => formatTrafficValue(item.value, 'currency', item.currency)).join(' · ')
  return '—'
}

function TrafficTrend({ data }: { data: TrafficAnalyticsResponse }) {
  const { dates, sessions, engagedSessions, socialSessions, previousSessions } = data.series
  const allValues = [...sessions, ...engagedSessions, ...previousSessions].filter((value): value is number => value !== null)
  if (dates.length === 0 || allValues.length === 0) {
    return <div className={styles.empty}>No GA4 daily traffic series stored for this scope and period.</div>
  }
  const max = Math.max(...allValues, 1)
  const width = 600
  const height = 150
  const pad = 10
  const plotWidth = width - pad * 2
  const plotHeight = height - 28
  const pathFor = (values: Array<number | null>) => {
    const points: Array<{ x: number; y: number }> = []
    values.forEach((value, index) => {
      if (value === null) return
      const x = values.length === 1 ? pad + plotWidth / 2 : pad + (index / (values.length - 1)) * plotWidth
      const y = pad + plotHeight - (value / max) * plotHeight
      points.push({ x, y })
    })
    if (points.length === 0) return ''
    return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ')
  }
  const sessionsPath = pathFor(sessions)
  const engagedPath = pathFor(engagedSessions)
  const previousPath = pathFor(previousSessions)
  return (
    <div className={styles.chartWrap}>
      <svg className={styles.chartSvg} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="GA4 sessions trend">
        <title>GA4 sessions, engaged sessions and previous-period sessions</title>
        <line x1={pad} y1={pad + plotHeight} x2={width - pad} y2={pad + plotHeight} stroke="#ededf2" strokeWidth="1" />
        {previousPath && <path d={previousPath} fill="none" stroke="#b9b9c9" strokeWidth="1.5" strokeDasharray="4 3" />}
        {sessionsPath && <path d={sessionsPath} fill="none" stroke="#7c6eff" strokeWidth="2" />}
        {engagedPath && <path d={engagedPath} fill="none" stroke="#20a37a" strokeWidth="1.8" />}
        <text x={pad} y={height - 3} className={styles.chartAxisLabel}>{dates[0]}</text>
        <text x={width - pad} y={height - 3} textAnchor="end" className={styles.chartAxisLabel}>{dates[dates.length - 1]}</text>
        <text x={width - pad} y={11} textAnchor="end" className={styles.chartAxisLabel}>{max.toLocaleString('en-US')}</text>
      </svg>
      <div className={styles.trafficLegend}>
        <span><i style={{ background: '#7c6eff' }} /> Sessions</span>
        <span><i style={{ background: '#20a37a' }} /> Engaged sessions</span>
        <span><i style={{ background: '#b9b9c9' }} /> Previous period</span>
        <span><i style={{ background: '#d99a00' }} /> Social sessions {socialSessions.some(value => value !== null) ? '' : '(unavailable)'}</span>
      </div>
    </div>
  )
}

export default function TrafficWorkspace({
  filters,
  onOpenOperations,
}: {
  filters: { from: string; to: string; brandId: string; platform: string }
  onOpenOperations: () => void
}) {
  const [websiteId, setWebsiteId] = useState('')
  const [platformFilter, setPlatformFilter] = useState(filters.platform || '')
  const [data, setData] = useState<TrafficAnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const fetchTraffic = useCallback(async (signal?: AbortSignal) => {
    setRefreshing(true)
    try {
      const params = new URLSearchParams()
      if (filters.from) params.set('from', filters.from)
      if (filters.to) params.set('to', filters.to)
      if (filters.brandId) params.set('brandId', filters.brandId)
      if (platformFilter) params.set('platform', platformFilter)
      if (websiteId) params.set('websiteId', websiteId)
      const res = await fetch(`/api/analytics/traffic?${params.toString()}`, { cache: 'no-store', signal })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load traffic analytics.')
        return
      }
      setData(json as TrafficAnalyticsResponse)
      setError(null)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setError('Could not load traffic analytics.')
    } finally {
      if (!signal?.aborted) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [filters.from, filters.to, filters.brandId, platformFilter, websiteId])

  useEffect(() => {
    setPlatformFilter(filters.platform || '')
  }, [filters.platform])

  useEffect(() => {
    const controller = new AbortController()
    void fetchTraffic(controller.signal)
    return () => controller.abort()
  }, [fetchTraffic])

  // Reset website selection if it no longer belongs to the selected brand.
  useEffect(() => {
    if (!websiteId || !data) return
    if (!data.options.websites.some(site => site.id === websiteId)) setWebsiteId('')
  }, [data, websiteId])

  const hasWebsites = (data?.options.websites.length ?? 0) > 0
  const anyData = Boolean(data && (data.freshness.websitesWithData > 0 || data.websites.some(site => site.hasData)))
  const showSetupState = Boolean(data && (!data.connection.configured || !hasWebsites || !anyData))

  return (
    <div className={styles.trafficWorkspace}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <div>
            <h2 className={styles.cardTitle}>Traffic &amp; conversions</h2>
            <span className={styles.cardHint}>GA4 website traffic, deterministic social attribution, configured conversions and descriptive business outcome analysis</span>
          </div>
          <div className={styles.cardHeadActions}>
            <button className={styles.button} type="button" onClick={onOpenOperations}>GA4 &amp; website settings</button>
            <button className={styles.button} type="button" onClick={() => void fetchTraffic()} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        </div>
        {data && (
          <div className={styles.coverageStrip} style={{ marginTop: 8, marginBottom: 8 }}>
            <div className={styles.coverageStripItems}>
              <span className={`${styles.chip} ${data.connection.configured ? styles.chipGood : styles.chipWarn}`}>
                GA4: {data.connection.configured ? `configured (${data.connection.mode.replace(/_/g, ' ')})` : 'not authorized'}
              </span>
              <span className={`${styles.chip} ${data.connection.websitesConnected > 0 ? styles.chipGood : styles.chipWarn}`}>
                Websites: {data.connection.websitesConnected}/{data.connection.websitesTotal} connected
              </span>
              <span className={`${styles.chip} ${data.freshness.websitesWithData > 0 ? styles.chipGood : styles.chipWarn}`}>
                Data: {data.freshness.websitesWithData}/{data.freshness.websitesTotal} with data
              </span>
              <span className={styles.chip}>
                Attribution coverage: {data.summary.attributionCoverage.attributionPercent !== null ? `${(data.summary.attributionCoverage.attributionPercent * 100).toFixed(1)}%` : '—'}
              </span>
              <span className={styles.chip}>Last GA4 sync: {formatDateTime(data.freshness.latestSuccessAt)}</span>
              {data.freshness.thresholded && <span className={`${styles.chip} ${styles.chipWarn}`}>GA4 thresholding reported</span>}
              {data.freshness.incompletePeriod && <span className={`${styles.chip} ${styles.chipWarn}`}>Includes current (incomplete) day</span>}
            </div>
            <div className={styles.coverageStripActions}>
              <label className={styles.filterGroup}>
                <span className={styles.filterLabel}>Website</span>
                <select
                  className={styles.select}
                  value={websiteId}
                  onChange={event => setWebsiteId(event.target.value)}
                  aria-label="Traffic website filter"
                >
                  <option value="">All websites in scope</option>
                  {data.options.websites.map(site => (
                    <option key={site.id} value={site.id}>{site.name} ({site.domain})</option>
                  ))}
                </select>
              </label>
              <label className={styles.filterGroup}>
                <span className={styles.filterLabel}>Platform</span>
                <select
                  className={styles.select}
                  value={platformFilter}
                  onChange={event => setPlatformFilter(event.target.value)}
                  aria-label="Traffic platform filter"
                >
                  <option value="">All platforms</option>
                  {data.options.platforms.map(platform => (
                    <option key={platform.key} value={platform.key}>{platform.label}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}
      </div>

      {loading && !data && <div className={styles.card}><div className={styles.empty}>Loading traffic &amp; conversions…</div></div>}
      {error && !data && (
        <div className={styles.card}>
          <div className={styles.pageError}>
            {error}
            <div style={{ marginTop: 10 }}>
              <button className={styles.button} onClick={() => void fetchTraffic()}>Retry</button>
            </div>
          </div>
        </div>
      )}
      {error && data && <div className={styles.managerAlert} role="alert">{error}</div>}

      {data && (
        <>
          {data.dataOrigin === 'fixture' && (
            <div className={styles.banner}>
              <strong>Development fixtures</strong>
              <span>This traffic workspace is showing isolated fixture data for development/testing. It is not production GA4 data.</span>
            </div>
          )}

          {showSetupState && (
            <div className={styles.card}>
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>
                  {!data.connection.configured
                    ? 'GA4 read-only authorization is not configured yet'
                    : !hasWebsites
                      ? 'No websites are registered yet'
                      : 'No GA4 website data has been synchronized for this scope yet'}
                </div>
                <div style={{ marginTop: 6 }}>{data.connection.ownerAction}</div>
                {!data.connection.configured && data.connection.blockers.length > 0 && (
                  <ul className={styles.detailNotes} style={{ marginTop: 8, textAlign: 'left', display: 'inline-block' }}>
                    {data.connection.blockers.map(blocker => (
                      <li key={blocker.code}>{blocker.message}</li>
                    ))}
                  </ul>
                )}
                <div style={{ marginTop: 10 }}>
                  <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={onOpenOperations}>
                    Open GA4 &amp; website settings
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className={styles.kpiGrid}>
            {data.summary.kpis.map(kpi => (
              <div key={kpi.key} className={styles.kpiCard} title={`${kpi.note}${kpi.caveat ? `\n${kpi.caveat}` : ''}`}>
                <div className={styles.kpiLabel}>{kpi.label}</div>
                <div className={styles.kpiValue}>{formatTrafficValue(kpi.value, kpi.unit, kpi.currency)}</div>
                <div className={styles.kpiMeta}>
                  {kpi.value === null
                    ? (kpi.reason ? `Unavailable · ${kpi.reason.replace(/_/g, ' ')}` : 'Unavailable')
                    : `${kpi.coverage.websitesWithData}/${kpi.coverage.websitesTotal} websites with data`}
                </div>
                <div className={styles.kpiMeta}>{formatDeltaKpi(kpi)}</div>
              </div>
            ))}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Attribution coverage</h2>
              <span className={styles.cardHint}>Exact UTM vs inferred social source · not provider link clicks</span>
            </div>
            <div className={styles.trafficMetricRow}>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Total website sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.totalSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Attributed social sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.socialSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Exact UTM sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.exactUtmSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Inferred social sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.inferredSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Paid social sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.paidSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Organic social sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.organicSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Unattributed sessions</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.unattributedSessions, 'count')}</div></div>
              <div className={styles.metricTile}><div className={styles.metricTileLabel}>Attribution coverage</div><div className={styles.metricTileValue}>{formatTrafficValue(data.summary.attributionCoverage.attributionPercent, 'ratio')}</div></div>
            </div>
            <p className={styles.footnote}>{data.summary.attributionCoverage.note}</p>
          </div>

          <div className={styles.twoColGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Traffic trend</h2>
                <span className={styles.cardHint}>{data.period.from} to {data.period.to} · previous {data.period.previous.from} to {data.period.previous.to}</span>
              </div>
              <TrafficTrend data={data} />
              <p className={styles.footnote}>{data.period.timezoneNote}</p>
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Social-to-website analysis</h2>
                <span className={styles.cardHint}>Deterministic descriptive analysis · not causal impact · no ROI</span>
              </div>
              <div className={styles.diagnosticsGrid}>
                {data.analysis.map(item => (
                  <div key={item.id} className={styles.diagnosticCard}>
                    <div className={styles.diagnosticHead}><strong>{item.title}</strong></div>
                    <div style={{ fontSize: 12, marginTop: 5 }}>{item.finding}</div>
                    <div className={styles.diagnosticMeta}>{item.detail}</div>
                    <div className={styles.diagnosticMeta}>{item.caveat}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Platform comparisons</h2>
              <span className={styles.cardHint}>Social platforms only · exact UTM and inferred attribution separated</span>
            </div>
            {data.platforms.length === 0 ? (
              <div className={styles.empty}>No attributed social platform traffic in this scope and period.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Platform</th><th className={styles.num}>Sessions</th><th className={styles.num}>Engaged</th>
                      <th className={styles.num}>Eng. rate</th><th className={styles.num}>Key events</th><th className={styles.num}>Exact UTM</th>
                      <th className={styles.num}>Inferred</th><th className={styles.num}>Paid</th><th className={styles.num}>Share</th><th className={styles.num}>vs prior</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.platforms.map(row => (
                      <tr key={row.platform}>
                        <td>{row.label}</td>
                        <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.engagementRate, 'ratio')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.exactUtmSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.inferredSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.paidSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.shareOfSocialSessions, 'ratio')}</td>
                        <td className={styles.num}>
                          {row.comparable ? formatTrafficValue(row.deltaSessions, 'count') : <span className={styles.subtle}>{row.comparisonReason?.replace(/_/g, ' ') || '—'}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Website comparisons</h2>
              <span className={styles.cardHint}>Multi-brand website registry · per-property metrics and freshness</span>
            </div>
            {data.websites.length === 0 ? (
              <div className={styles.empty}>No websites mapped in this scope.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Website</th><th>Brand</th><th>Status</th><th className={styles.num}>Sessions</th>
                      <th className={styles.num}>Engaged</th><th className={styles.num}>Eng. rate</th><th className={styles.num}>Social sessions</th>
                      <th className={styles.num}>Configured conversions</th><th className={styles.num}>Revenue</th><th>Last sync</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.websites.map(site => (
                      <tr key={site.id}>
                        <td>{site.name}<span className={styles.subtle}>{site.domain} · {site.reportingTimezone} · {site.reportingCurrency}</span></td>
                        <td>{site.brandName}</td>
                        <td>
                          <span className={`${styles.badge} ${site.connectionStatus === 'connected' ? styles.badgeGood : site.connectionStatus === 'error' ? styles.badgeBad : styles.badgeWarn}`}>
                            {site.connectionStatus.replace(/_/g, ' ')}
                          </span>
                          <span className={styles.subtle}>{site.freshnessState.replace(/_/g, ' ')}</span>
                        </td>
                        <td className={styles.num}>{formatTrafficValue(site.metrics.sessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(site.metrics.engagedSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(site.metrics.engagementRate, 'ratio')}</td>
                        <td className={styles.num}>{formatTrafficValue(site.metrics.socialSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(site.metrics.configuredConversionCount, 'count')}</td>
                        <td className={styles.num}>{revenueText(site.metrics.revenue)}</td>
                        <td>{formatDateTime(site.lastSuccessfulSyncAt)}{site.dataNote && <span className={styles.subtle}>{site.dataNote}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={styles.twoColGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Configured conversions</h2>
                <span className={styles.cardHint}>Existing GA4 key events selected by the owner · read-only</span>
              </div>
              {data.summary.configuredConversions.length === 0 ? (
                <div className={styles.empty}>No configured conversion events. Map a website, validate its GA4 property and select existing key events in Operations.</div>
              ) : (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr><th>Website</th><th>Event</th><th>Objective</th><th className={styles.num}>Event count</th><th className={styles.num}>vs prior</th><th>Converting sessions / users</th></tr>
                    </thead>
                    <tbody>
                      {data.summary.configuredConversions.map(row => (
                        <tr key={`${row.websiteId}:${row.eventName}`}>
                          <td>{row.websiteName}<span className={styles.subtle}>{row.brandName}</span></td>
                          <td><code>{row.eventName}</code></td>
                          <td>{row.objectiveLabel ? row.objectiveLabel.replace(/_/g, ' ') : <span className={styles.subtle}>not labeled</span>}</td>
                          <td className={styles.num}>{formatTrafficValue(row.eventCount, 'count')}</td>
                          <td className={styles.num}>{row.comparable ? formatTrafficValue(row.eventCount !== null && row.previousEventCount !== null ? row.eventCount - row.previousEventCount : null, 'count') : <span className={styles.subtle}>{row.comparisonReason?.replace(/_/g, ' ') || '—'}</span>}</td>
                          <td><span className={styles.subtle}>Unavailable (GA4 Data API event-count report)</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className={styles.footnote}>Configured conversion counts are event counts, not converting sessions or unique converting users. GA4 session key event rate is reported separately as an overall property rate and is never fabricated.</p>
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Revenue &amp; conversion rate</h2>
                <span className={styles.cardHint}>Preserves currency and non-additive limitations</span>
              </div>
              <div className={styles.trafficMetricRow}>
                <div className={styles.metricTile}>
                  <div className={styles.metricTileLabel}>Revenue</div>
                  <div className={styles.metricTileValue}>{revenueText(data.summary.revenue)}</div>
                  <div className={styles.metricTileLabel}>{data.summary.revenue.reason === 'mixed_currency' ? 'Mixed currencies — never combined' : data.summary.revenue.currency ? `Currency ${data.summary.revenue.currency}` : 'Unavailable'}</div>
                </div>
                <div className={styles.metricTile}>
                  <div className={styles.metricTileLabel}>GA4 session key event rate</div>
                  <div className={styles.metricTileValue}>{formatTrafficValue(data.summary.conversionRate.value, 'ratio')}</div>
                  <div className={styles.metricTileLabel}>{data.summary.conversionRate.reason ? data.summary.conversionRate.reason.replace(/_/g, ' ') : `vs prior ${formatTrafficValue(data.summary.conversionRate.previous, 'ratio')}`}</div>
                </div>
              </div>
              <p className={styles.footnote}>{data.summary.conversionRate.note}</p>
              {data.summary.revenue.byCurrency.length > 1 && (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead><tr><th>Currency</th><th className={styles.num}>Revenue</th></tr></thead>
                    <tbody>
                      {data.summary.revenue.byCurrency.map(item => (
                        <tr key={item.currency}><td>{item.currency}</td><td className={styles.num}>{formatTrafficValue(item.value, 'currency', item.currency)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className={styles.twoColGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Campaign performance</h2>
                <span className={styles.cardHint}>GA4 session campaign/source/medium · key events are all GA4 key events</span>
              </div>
              {data.campaigns.length === 0 ? <div className={styles.empty}>No campaign traffic rows in this scope and period.</div> : (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead><tr><th>Campaign</th><th>Platform / source</th><th>Attribution</th><th className={styles.num}>Sessions</th><th className={styles.num}>Engaged</th><th className={styles.num}>Key events</th><th className={styles.num}>Revenue</th></tr></thead>
                    <tbody>
                      {data.campaigns.slice(0, 25).map((row, index) => (
                        <tr key={`${row.label}:${row.platform ?? 'none'}:${index}`}>
                          <td>{row.label}</td>
                          <td>{row.platformLabel ?? 'Non-social / unattributed'}</td>
                          <td>{row.attributionTypes.join(', ').replace(/_/g, ' ') || '—'}</td>
                          <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                          <td className={styles.num}>{revenueText(row.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Landing pages</h2>
                <span className={styles.cardHint}>All-traffic landing pages with attributed social sessions</span>
              </div>
              {data.landingPages.length === 0 ? <div className={styles.empty}>No landing page rows in this scope and period.</div> : (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead><tr><th>Landing page</th><th>Top social platform</th><th className={styles.num}>Sessions</th><th className={styles.num}>Social sessions</th><th className={styles.num}>Engaged</th><th className={styles.num}>Key events</th></tr></thead>
                    <tbody>
                      {data.landingPages.slice(0, 25).map(row => (
                        <tr key={row.landingPage}>
                          <td><code>{row.landingPage}</code></td>
                          <td>{row.topPlatformLabel ?? '—'}</td>
                          <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.socialSessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Content-level attribution</h2>
              <span className={styles.cardHint}>Only saved Postify UTM links or unique deterministic account tokens are attributed</span>
            </div>
            <div className={styles.freshnessChips} style={{ marginBottom: 8 }}>
              <span className={styles.chip}>UTM content sessions: {formatTrafficValue(data.contentAttribution.totalUtmContentSessions, 'count')}</span>
              <span className={styles.chip}>Tracked sessions: {formatTrafficValue(data.contentAttribution.trackedSessions, 'count')}</span>
              <span className={styles.chip}>Unmatched content: {data.contentAttribution.unmatchedUtmContentCount} ({formatTrafficValue(data.contentAttribution.unmatchedSessions, 'count')} sessions)</span>
              <span className={styles.chip}>Coverage: {formatTrafficValue(data.contentAttribution.coveragePercent, 'ratio')}</span>
            </div>
            {!data.contentAttribution.supported ? (
              <div className={styles.empty}>Content-level attribution report data is not available for the selected websites yet.</div>
            ) : data.contentAttribution.rows.length === 0 ? (
              <div className={styles.empty}>No GA4 traffic in this period matches a saved Postify UTM link. Use the UTM preview/configuration controls in Operations to create deterministic tags for future publications; historical posts are not rewritten.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>UTM content</th><th>Platform</th><th>Account</th><th>Tracked content</th><th className={styles.num}>Sessions</th><th className={styles.num}>Engaged</th><th className={styles.num}>Key events</th><th>Match</th></tr></thead>
                  <tbody>
                    {data.contentAttribution.rows.slice(0, 50).map(row => (
                      <tr key={row.utmContent}>
                        <td><code>{row.utmContent}</code><span className={styles.subtle}>{row.campaign ? `campaign: ${row.campaign}` : 'no campaign'}</span></td>
                        <td>{row.platformLabel ?? '—'}</td>
                        <td>{row.accountName ?? '—'}</td>
                        <td>{row.contentRef || row.postId || row.articleId || '—'}{row.originalUrl && <span className={styles.subtle}>{row.originalUrl}</span>}</td>
                        <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                        <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                        <td>{row.matchType.replace(/_/g, ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className={styles.footnote}>{data.contentAttribution.note}</p>
          </div>

          <div className={styles.twoColGrid}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Device categories</h2>
                <span className={styles.cardHint}>All traffic · GA4 device category</span>
              </div>
              {data.devices.length === 0 ? <div className={styles.empty}>No device rows in this scope and period.</div> : (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead><tr><th>Device</th><th className={styles.num}>Sessions</th><th className={styles.num}>Engaged</th><th className={styles.num}>Key events</th><th className={styles.num}>Share</th></tr></thead>
                    <tbody>
                      {data.devices.slice(0, 12).map(row => (
                        <tr key={row.deviceCategory}>
                          <td>{row.deviceCategory}</td>
                          <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.share, 'ratio')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Countries</h2>
                <span className={styles.cardHint}>All traffic · GA4 country</span>
              </div>
              {data.countries.length === 0 ? <div className={styles.empty}>No country rows in this scope and period.</div> : (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead><tr><th>Country</th><th className={styles.num}>Sessions</th><th className={styles.num}>Engaged</th><th className={styles.num}>Key events</th><th className={styles.num}>Share</th></tr></thead>
                    <tbody>
                      {data.countries.slice(0, 12).map(row => (
                        <tr key={row.country}>
                          <td>{row.country}</td>
                          <td className={styles.num}>{formatTrafficValue(row.sessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.engagedSessions, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.keyEvents, 'count')}</td>
                          <td className={styles.num}>{formatTrafficValue(row.share, 'ratio')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Data freshness &amp; reporting caveats</h2>
              <span className={styles.cardHint}>Missing values stay unavailable; never zero-filled</span>
            </div>
            <div className={styles.freshnessChips} style={{ marginBottom: 8 }}>
              <span className={`${styles.chip} ${data.freshness.websitesStale > 0 ? styles.chipWarn : styles.chipGood}`}>Stale websites: {data.freshness.websitesStale}</span>
              <span className={styles.chip}>Never synced: {data.freshness.websitesNeverSynced}</span>
              <span className={`${styles.chip} ${data.freshness.websitesBlocked > 0 ? styles.chipWarn : ''}`}>Blocked / error: {data.freshness.websitesBlocked}</span>
              <span className={styles.chip}>Thresholded rows: {data.freshness.thresholdedRows}</span>
              <span className={styles.chip}>Stale threshold: {data.freshness.staleAfterHours}h</span>
            </div>
            <ul className={styles.detailNotes}>
              {data.freshness.notes.map(note => <li key={note}>{note}</li>)}
              {data.caveats.map(note => <li key={note}>{note}</li>)}
            </ul>
            {data.connection.quotaNotes.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className={styles.cardHint}>GA4 free quota and authorization notes</summary>
                <ul className={styles.detailNotes} style={{ marginTop: 6 }}>
                  {data.connection.quotaNotes.map(note => <li key={note}>{note}</li>)}
                </ul>
              </details>
            )}
          </div>
        </>
      )}
    </div>
  )
}
