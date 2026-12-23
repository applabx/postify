'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import styles from './analytics.module.css'

interface GlobalContentFilters {
  from: string
  to: string
  brandId: string
  platform: string
  accountId: string
}

interface ContentMetricSnapshot {
  metricKey: string
  metricLabel: string
  providerMetric: string
  value: number
  unit: string
  snapshotDate: string | null
  capturedAt: string | null
  source: string
  isEstimated: boolean
  periodStart: string | null
  periodEnd: string | null
}

interface ContentRow {
  id: string
  accountId: string
  accountName: string
  platform: string
  brandId: string | null
  brandName: string | null
  providerContentId: string
  providerUrl: string | null
  caption: string | null
  mediaType: string | null
  publishedAt: string | null
  source: string
  origin: 'POSTIFY' | 'HISTORICAL' | 'PROVIDER'
  metrics: Record<string, number | undefined>
  metricSnapshotDate: string | null
  metricCount: number
  hasMetrics: boolean
}

interface ContentAnalysis {
  caveats: string[]
  publishingFrequency: {
    totalWithPublishedAt: number
    averagePerWeek: number | null
    weeks: Array<{ week: string; count: number }>
    truncated: boolean
  }
  byFormat: Array<{ format: string; count: number; withMetrics: number; averageEngagements: number | null; averageImpressions: number | null }>
  byDayOfWeek: Array<{ day: number; label: string; count: number; withMetrics: number; averageEngagements: number | null; averageImpressions: number | null }>
  byTimeOfDay: Array<{ hourStart: number; label: string; count: number; withMetrics: number; averageEngagements: number | null; averageImpressions: number | null }>
  engagementDistribution: Array<{ bucket: string; count: number }>
  contentAge: Array<{ bucket: string; count: number; withMetrics: number; averageEngagements: number | null; averageImpressions: number | null }>
  repeatedUrls: Array<{ url: string; count: number; withMetrics: number; totalEngagements: number | null; averageEngagements: number | null; totalImpressions: number | null; latestPublishedAt: string | null }>
}

interface ContentResponse {
  generatedAt: string
  dataOrigin: 'production' | 'fixture'
  scope: { accountCount: number; brandId: string | null; brandName: string | null; platform: string | null; accountId: string | null }
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean }
  summary: {
    total: number
    withMetrics: number
    withoutMetrics: number
    coveragePercent: number | null
    postifyCount: number
    historicalCount: number
    earliestPublishedAt: string | null
    latestPublishedAt: string | null
    lifetimeNote: string
  }
  items: ContentRow[]
  facets: { formats: string[]; sortOptions: readonly string[] }
  analysis: ContentAnalysis
}

interface ContentDetailResponse {
  item: ContentRow & {
    metadata: unknown
    firstSeenAt: string | null
    lastSyncedAt: string | null
    metricSnapshots: ContentMetricSnapshot[]
  }
  notes: string[]
}

function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`
  if (abs >= 10_000) return `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`
  return value.toLocaleString('en-US', { maximumFractionDigits: digits })
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC'
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
}

const SORT_LABELS: Record<string, string> = {
  published_desc: 'Newest published',
  published_asc: 'Oldest published',
  engagements_desc: 'Engagements · high to low',
  engagements_asc: 'Engagements · low to high (metrics only recommended)',
  impressions_desc: 'Impressions · high to low',
  impressions_asc: 'Impressions · low to high',
  likes_desc: 'Likes · high to low',
  likes_asc: 'Likes · low to high',
  comments_desc: 'Comments · high to low',
  comments_asc: 'Comments · low to high',
  shares_desc: 'Shares · high to low',
  shares_asc: 'Shares · low to high',
  link_clicks_desc: 'Link clicks · high to low',
  link_clicks_asc: 'Link clicks · low to high',
  reach_desc: 'Reach · high to low',
  reach_asc: 'Reach · low to high',
  engagement_rate_desc: 'Engagement rate · high to low',
  engagement_rate_asc: 'Engagement rate · low to high',
}

export default function ContentWorkspace({
  filters,
  brands,
  onViewAccount,
}: {
  filters: GlobalContentFilters
  brands: Array<{ id: string; key: string; name: string; source: string; accountCount: number }>
  onViewAccount?: (accountId: string) => void
}) {
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [format, setFormat] = useState('')
  const [coverage, setCoverage] = useState('all')
  const [sort, setSort] = useState('published_desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [data, setData] = useState<ContentResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ContentDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'analysis' | 'both'>('both')

  useEffect(() => {
    const timer = setTimeout(() => { setQ(qInput.trim()); setPage(1) }, 350)
    return () => clearTimeout(timer)
  }, [qInput])

  const query = useMemo(() => {
    const params = new URLSearchParams()
    if (filters.from) params.set('from', filters.from)
    if (filters.to) params.set('to', filters.to)
    if (filters.brandId) params.set('brandId', filters.brandId)
    if (filters.platform) params.set('platform', filters.platform)
    if (filters.accountId) params.set('accountId', filters.accountId)
    if (q) params.set('q', q)
    if (format) params.set('format', format)
    if (coverage !== 'all') params.set('coverage', coverage)
    if (sort) params.set('sort', sort)
    params.set('page', String(page))
    params.set('pageSize', String(pageSize))
    return params.toString()
  }, [filters.from, filters.to, filters.brandId, filters.platform, filters.accountId, q, format, coverage, sort, page, pageSize])

  const fetchContent = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/analytics/content?${query}`, { cache: 'no-store', signal })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load content analytics.')
        return
      }
      setData(json as ContentResponse)
      setError(null)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setError('Could not load content analytics.')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [query])

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => { void fetchContent(controller.signal) }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [fetchContent])

  const openDetail = useCallback(async (id: string) => {
    setDetailId(id)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)
    try {
      const res = await fetch(`/api/analytics/content/${encodeURIComponent(id)}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setDetailError(json.error || 'Could not load content detail.')
        return
      }
      setDetail(json as ContentDetailResponse)
    } catch {
      setDetailError('Could not load content detail.')
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const closeDetail = useCallback(() => {
    setDetailId(null)
    setDetail(null)
    setDetailError(null)
  }, [])

  const resetContentFilters = () => {
    setQInput('')
    setQ('')
    setFormat('')
    setCoverage('all')
    setSort('published_desc')
    setPage(1)
  }

  const applyTop = () => {
    setCoverage('with_metrics')
    setSort('engagements_desc')
    setPage(1)
  }

  const applyLow = () => {
    setCoverage('with_metrics')
    setSort('engagements_asc')
    setPage(1)
  }

  const formats = data?.facets.formats ?? []
  const summary = data?.summary
  const analysis = data?.analysis
  const totalPages = data ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.pageSize)) : 1
  const selectedBrandName = filters.brandId ? (brands.find(brand => brand.id === filters.brandId || brand.key === filters.brandId)?.name ?? filters.brandId) : null

  return (
    <div className={styles.contentWorkspace}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Advanced content analytics</h2>
          <span className={styles.cardHint}>
            {selectedBrandName ? `${selectedBrandName} · ` : ''}{data?.scope.accountCount ?? '—'} account{(data?.scope.accountCount ?? 0) === 1 ? '' : 's'} · {filters.from || 'earliest'} → {filters.to || 'latest'} · lifetime provider snapshots
          </span>
        </div>
        <div className={styles.contentToolbar}>
          <label className={styles.filterGroup} style={{ flex: '2 1 240px' }}>
            <span className={styles.filterLabel}>Search title, caption, URL or provider id</span>
            <input
              className={styles.input}
              value={qInput}
              onChange={event => setQInput(event.target.value)}
              placeholder="Search 40,000+ posts…"
              aria-label="Search content"
              maxLength={200}
            />
          </label>
          <label className={styles.filterGroup}>
            <span className={styles.filterLabel}>Format</span>
            <select className={styles.select} value={format} onChange={event => { setFormat(event.target.value); setPage(1) }} aria-label="Content format filter">
              <option value="">All formats</option>
              {formats.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className={styles.filterGroup}>
            <span className={styles.filterLabel}>Metric coverage</span>
            <select className={styles.select} value={coverage} onChange={event => { setCoverage(event.target.value); setPage(1) }} aria-label="Content metric coverage filter">
              <option value="all">All content</option>
              <option value="with_metrics">Has metrics</option>
              <option value="without_metrics">Missing metrics</option>
            </select>
          </label>
          <label className={styles.filterGroup} style={{ flex: '1 1 200px' }}>
            <span className={styles.filterLabel}>Sort</span>
            <select className={styles.select} value={sort} onChange={event => { setSort(event.target.value); setPage(1) }} aria-label="Content sort">
              {(data?.facets.sortOptions ?? Object.keys(SORT_LABELS)).map(option => (
                <option key={option} value={option}>{SORT_LABELS[option] ?? option}</option>
              ))}
            </select>
          </label>
          <div className={styles.contentActions}>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={applyTop}>Top performing</button>
            <button className={styles.button} type="button" onClick={applyLow}>Low performing (metrics only)</button>
            <button className={styles.button} type="button" onClick={resetContentFilters}>Reset content filters</button>
          </div>
        </div>
        {error && <div className={styles.managerAlert} role="alert">{error}</div>}
        {summary && (
          <div className={styles.contentSummaryGrid}>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>Content items in scope</div>
              <div className={styles.metricTileValue}>{formatNumber(summary.total)}</div>
              <span className={styles.subtle}>{summary.earliestPublishedAt ? `${formatShortDate(summary.earliestPublishedAt)} → ${formatShortDate(summary.latestPublishedAt)}` : 'No publication dates'}</span>
            </div>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>With provider metrics</div>
              <div className={styles.metricTileValue}>{formatNumber(summary.withMetrics)}</div>
              <span className={styles.subtle}>{summary.coveragePercent === null ? '—' : `${summary.coveragePercent.toFixed(1)}% coverage`} · {formatNumber(summary.withoutMetrics)} missing</span>
            </div>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>Publication origin</div>
              <div className={styles.metricTileValue}>{formatNumber(summary.postifyCount)} / {formatNumber(summary.historicalCount)}</div>
              <span className={styles.subtle}>Postify-linked / native historical & provider</span>
            </div>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>Metric label</div>
              <div className={styles.metricTileValue}>{summary.lifetimeNote ? 'Lifetime' : '—'}</div>
              <span className={styles.subtle}>{summary.lifetimeNote}</span>
            </div>
          </div>
        )}
        {(sort === 'engagements_asc' || coverage === 'without_metrics') && (
          <div className={styles.contentCaveat}>
            {coverage === 'without_metrics'
              ? 'Showing posts with missing provider metrics. Missing metrics are not zero and are not classified as underperforming.'
              : 'Low-performing view uses only posts with engagement metrics present; low engagement is descriptive and may reflect post age, distribution, format or provider coverage — not necessarily content quality or a causal factor.'}
          </div>
        )}
        {summary && data && <div className={styles.contentTabsRow}>
          <div className={styles.presets}>
            {([
              ['both', 'Table + analysis'],
              ['list', 'Content table'],
              ['analysis', 'Deterministic analysis'],
            ] as const).map(([key, label]) => (
              <button key={key} className={`${styles.presetButton} ${viewMode === key ? styles.presetButtonActive : ''}`} type="button" onClick={() => setViewMode(key)}>{label}</button>
            ))}
          </div>
          <span className={styles.cardHint}>{loading ? 'Refreshing content…' : data.dataOrigin === 'fixture' ? 'Fixture data' : 'Production data'}</span>
        </div>}
      </div>

      {(viewMode === 'both' || viewMode === 'list') && (
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Historical content table</h2>
            <span className={styles.cardHint}>Paginated · original publication links · source origin preserved</span>
          </div>
          {loading && !data ? (
            <div className={styles.empty}>Loading content analytics…</div>
          ) : !data || data.items.length === 0 ? (
            <div className={styles.empty}>No content matches the selected filters.</div>
          ) : (
            <>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Content</th>
                      <th>Account / brand</th>
                      <th>Platform</th>
                      <th>Published</th>
                      <th>Format</th>
                      <th>Origin</th>
                      <th className={styles.num}>Engagements</th>
                      <th className={styles.num}>Impressions</th>
                      <th className={styles.num}>Likes</th>
                      <th className={styles.num}>Comments</th>
                      <th className={styles.num}>Shares</th>
                      <th className={styles.num}>Link clicks</th>
                      <th>Metrics snapshot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map(row => (
                      <tr key={row.id}>
                        <td style={{ maxWidth: 320 }}>
                          <button className={styles.rowLink} type="button" onClick={() => void openDetail(row.id)} title="Open post detail">
                            {row.caption?.trim() ? (row.caption.trim().length > 150 ? `${row.caption.trim().slice(0, 150)}…` : row.caption.trim()) : row.providerContentId}
                          </button>
                          <span className={styles.subtle}>
                            {row.providerUrl ? <a href={row.providerUrl} target="_blank" rel="noopener noreferrer">Original publication ↗</a> : row.providerContentId}
                          </span>
                        </td>
                        <td>
                          {row.accountName}
                          <span className={styles.subtle}>{row.brandName ?? 'Unclassified'} · {row.platform}</span>
                        </td>
                        <td>{row.platform}</td>
                        <td>{formatDate(row.publishedAt)}</td>
                        <td>{row.mediaType ?? 'unknown'}</td>
                        <td>
                          <span className={`${styles.badge} ${row.origin === 'POSTIFY' ? styles.badgeAccent : styles.badgeMuted}`}>
                            {row.origin === 'POSTIFY' ? 'Postify' : 'Native/historical'}
                          </span>
                        </td>
                        <td className={styles.num}>{formatNumber(row.metrics.ENGAGEMENTS)}</td>
                        <td className={styles.num}>{formatNumber(row.metrics.IMPRESSIONS)}</td>
                        <td className={styles.num}>{formatNumber(row.metrics.LIKES)}</td>
                        <td className={styles.num}>{formatNumber(row.metrics.COMMENTS)}</td>
                        <td className={styles.num}>{formatNumber(row.metrics.SHARES)}</td>
                        <td className={styles.num}>{formatNumber(row.metrics.LINK_CLICKS)}</td>
                        <td>
                          {row.hasMetrics ? (
                            <>
                              <span className={`${styles.badge} ${styles.badgeGood}`}>{row.metricCount} metric{row.metricCount === 1 ? '' : 's'}</span>
                              <span className={styles.subtle}>Lifetime snapshot · {row.metricSnapshotDate ?? '—'}</span>
                            </>
                          ) : (
                            <span className={`${styles.badge} ${styles.badgeMuted}`}>Missing metrics</span>
                          )}
                          <button className={styles.rowActionLink} type="button" onClick={() => void openDetail(row.id)}>Details</button>
                          {onViewAccount && row.accountId && (
                            <button className={styles.rowActionLink} type="button" onClick={() => onViewAccount(row.accountId)}>Account analytics</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className={styles.pager}>
                <span className={styles.cardHint}>Page {data.pagination.page} of {totalPages} · {formatNumber(data.pagination.total)} items · {data.pagination.pageSize} per page</span>
                <div className={styles.pagerActions}>
                  <select className={styles.select} value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1) }} aria-label="Content page size">
                    {[10, 25, 50, 100].map(size => <option key={size} value={size}>{size} / page</option>)}
                  </select>
                  <button className={styles.button} type="button" disabled={page <= 1 || loading} onClick={() => setPage(prev => Math.max(1, prev - 1))}>Previous</button>
                  <button className={styles.button} type="button" disabled={!data.pagination.hasMore || loading} onClick={() => setPage(prev => prev + 1)}>Next</button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {(viewMode === 'both' || viewMode === 'analysis') && analysis && (
        <div className={styles.contentAnalysisGrid}>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Publishing frequency</h2>
              <span className={styles.cardHint}>Posts with publication dates in current filter scope</span>
            </div>
            <div className={styles.contentStatRow}>
              <div className={styles.publishStat}><div className={styles.metricTileLabel}>Total posts</div><div className={styles.publishStatValue}>{formatNumber(analysis.publishingFrequency.totalWithPublishedAt)}</div></div>
              <div className={styles.publishStat}><div className={styles.metricTileLabel}>Average / week</div><div className={styles.publishStatValue}>{analysis.publishingFrequency.averagePerWeek === null ? '—' : analysis.publishingFrequency.averagePerWeek.toFixed(1)}</div></div>
            </div>
            {analysis.publishingFrequency.weeks.length === 0 ? (
              <div className={styles.empty}>No publication dates available.</div>
            ) : (
              <div className={styles.frequencyBars} aria-label="Weekly publishing frequency">
                {analysis.publishingFrequency.weeks.slice(-24).map(week => {
                  const max = Math.max(...analysis.publishingFrequency.weeks.slice(-24).map(item => item.count), 1)
                  return (
                    <div key={week.week} className={styles.frequencyBarCol} title={`${week.week}: ${week.count} posts`}>
                      <div className={styles.frequencyBar} style={{ height: `${Math.max(3, Math.round((week.count / max) * 72))}%` }} />
                    </div>
                  )
                })}
              </div>
            )}
            <p className={styles.footnote}>
              {analysis.publishingFrequency.truncated ? 'Showing the latest 24 weekly buckets; ' : ''}Descriptive frequency only. Publication volume alone does not establish causality with performance changes.
            </p>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Performance by format</h2>
              <span className={styles.cardHint}>Averages only over posts with the metric present</span>
            </div>
            {analysis.byFormat.length === 0 ? <div className={styles.empty}>Insufficient content metrics for format analysis.</div> : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>Format</th><th className={styles.num}>Posts</th><th className={styles.num}>With metrics</th><th className={styles.num}>Avg engagements</th><th className={styles.num}>Avg impressions</th></tr></thead>
                  <tbody>
                    {analysis.byFormat.map(row => (
                      <tr key={row.format}>
                        <td>{row.format}</td><td className={styles.num}>{formatNumber(row.count)}</td>
                        <td className={styles.num}>{formatNumber(row.withMetrics)}</td>
                        <td className={styles.num}>{formatNumber(row.averageEngagements, 1)}</td>
                        <td className={styles.num}>{formatNumber(row.averageImpressions, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className={styles.footnote}>Missing metrics are excluded from averages and never treated as zero.</p>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Performance by day of week</h2>
              <span className={styles.cardHint}>UTC publication day · descriptive association</span>
            </div>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr><th>Day</th><th className={styles.num}>Posts</th><th className={styles.num}>With metrics</th><th className={styles.num}>Avg engagements</th><th className={styles.num}>Avg impressions</th></tr></thead>
                <tbody>
                  {analysis.byDayOfWeek.map(row => (
                    <tr key={row.day}>
                      <td>{row.label}</td><td className={styles.num}>{formatNumber(row.count)}</td>
                      <td className={styles.num}>{formatNumber(row.withMetrics)}</td>
                      <td className={styles.num}>{formatNumber(row.averageEngagements, 1)}</td>
                      <td className={styles.num}>{formatNumber(row.averageImpressions, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Performance by time of day</h2>
              <span className={styles.cardHint}>UTC publication time · descriptive association</span>
            </div>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr><th>UTC window</th><th className={styles.num}>Posts</th><th className={styles.num}>With metrics</th><th className={styles.num}>Avg engagements</th><th className={styles.num}>Avg impressions</th></tr></thead>
                <tbody>
                  {analysis.byTimeOfDay.map(row => (
                    <tr key={row.hourStart}>
                      <td>{row.label}</td><td className={styles.num}>{formatNumber(row.count)}</td>
                      <td className={styles.num}>{formatNumber(row.withMetrics)}</td>
                      <td className={styles.num}>{formatNumber(row.averageEngagements, 1)}</td>
                      <td className={styles.num}>{formatNumber(row.averageImpressions, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Engagement distribution</h2>
              <span className={styles.cardHint}>Posts with engagement metrics only</span>
            </div>
            {analysis.engagementDistribution.every(row => row.count === 0) ? (
              <div className={styles.empty}>Insufficient engagement metrics in this scope.</div>
            ) : (
              <div className={styles.distributionList}>
                {analysis.engagementDistribution.map(row => {
                  const max = Math.max(...analysis.engagementDistribution.map(item => item.count), 1)
                  return (
                    <div key={row.bucket} className={styles.distributionRow}>
                      <span className={styles.distributionLabel}>{row.bucket}</span>
                      <div className={styles.barTrack} style={{ flex: 1 }}><div className={styles.barFill} style={{ width: `${Math.round((row.count / max) * 100)}%` }} /></div>
                      <span className={styles.num} style={{ minWidth: 48, textAlign: 'right' }}>{formatNumber(row.count)}</span>
                    </div>
                  )
                })}
              </div>
            )}
            <p className={styles.footnote}>Distribution counts only posts where the provider supplied an engagement/like/comment/share metric; missing metrics are not included as zero.</p>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Content age</h2>
              <span className={styles.cardHint}>Age at analysis time · lifetime snapshots are not age-adjusted</span>
            </div>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr><th>Post age</th><th className={styles.num}>Posts</th><th className={styles.num}>With metrics</th><th className={styles.num}>Avg engagements</th><th className={styles.num}>Avg impressions</th></tr></thead>
                <tbody>
                  {analysis.contentAge.map(row => (
                    <tr key={row.bucket}>
                      <td>{row.bucket}</td><td className={styles.num}>{formatNumber(row.count)}</td>
                      <td className={styles.num}>{formatNumber(row.withMetrics)}</td>
                      <td className={styles.num}>{formatNumber(row.averageEngagements, 1)}</td>
                      <td className={styles.num}>{formatNumber(row.averageImpressions, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={styles.footnote}>Older posts may have different distribution or missing provider snapshots; compare age groups cautiously.</p>
          </div>

          <div className={`${styles.card} ${styles.contentAnalysisWide}`}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Repeated article URL performance</h2>
              <span className={styles.cardHint}>URLs appearing in two or more posts in scope · descriptive only</span>
            </div>
            {analysis.repeatedUrls.length === 0 ? (
              <div className={styles.empty}>No repeated article URLs detected in this filter scope (or captions contain no http(s) links).</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>URL</th><th className={styles.num}>Posts</th><th className={styles.num}>With metrics</th><th className={styles.num}>Total engagements</th><th className={styles.num}>Avg engagements</th><th className={styles.num}>Total impressions</th><th>Latest publish</th></tr></thead>
                  <tbody>
                    {analysis.repeatedUrls.map(row => (
                      <tr key={row.url}>
                        <td style={{ maxWidth: 360, overflowWrap: 'anywhere' }}><a href={row.url} target="_blank" rel="noopener noreferrer" className={styles.rowLink}>{row.url}</a></td>
                        <td className={styles.num}>{formatNumber(row.count)}</td>
                        <td className={styles.num}>{formatNumber(row.withMetrics)}</td>
                        <td className={styles.num}>{formatNumber(row.totalEngagements, 1)}</td>
                        <td className={styles.num}>{formatNumber(row.averageEngagements, 1)}</td>
                        <td className={styles.num}>{formatNumber(row.totalImpressions, 1)}</td>
                        <td>{formatShortDate(row.latestPublishedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className={styles.footnote}>Repeated publication of an article URL is an association, not proof that repetition caused higher or lower performance. Post age and metric coverage differ.</p>
          </div>

          <div className={`${styles.contentCaveat} ${styles.contentAnalysisWide}`}>
            <strong>Methodology &amp; caveats:</strong>{' '}
            {analysis.caveats.join(' ')}
          </div>
        </div>
      )}

      {detailId && (
        <div className={styles.detailOverlay} role="dialog" aria-modal="true" aria-label="Content detail">
          <div className={styles.detailPanel}>
            <div className={styles.detailHead}>
              <h2 className={styles.cardTitle}>Post detail</h2>
              <button className={styles.button} type="button" onClick={closeDetail}>Close</button>
            </div>
            {detailLoading && <div className={styles.empty}>Loading content detail…</div>}
            {detailError && <div className={styles.managerAlert} role="alert">{detailError}</div>}
            {detail && (
              <div className={styles.detailBody}>
                <div className={styles.detailMetaGrid}>
                  <div><span className={styles.filterLabel}>Account</span><strong>{detail.item.accountName}</strong><span className={styles.subtle}>{detail.item.brandName ?? 'Unclassified'} · {detail.item.platform}</span></div>
                  <div><span className={styles.filterLabel}>Published</span><strong>{formatDate(detail.item.publishedAt)}</strong><span className={styles.subtle}>{detail.item.mediaType ?? 'unknown format'}</span></div>
                  <div><span className={styles.filterLabel}>Origin</span><span className={`${styles.badge} ${detail.item.origin === 'POSTIFY' ? styles.badgeAccent : styles.badgeMuted}`}>{detail.item.origin === 'POSTIFY' ? 'Postify publication' : detail.item.origin === 'PROVIDER' ? 'Provider content' : 'Native/historical discovery'}</span><span className={styles.subtle}>{detail.item.providerContentId}</span></div>
                  <div><span className={styles.filterLabel}>Original publication</span>{detail.item.providerUrl ? <a className={styles.rowLink} href={detail.item.providerUrl} target="_blank" rel="noopener noreferrer">Open original post ↗</a> : <span className={styles.subtle}>No provider URL</span>}</div>
                </div>
                <div className={styles.detailCaption}>{detail.item.caption?.trim() || 'No caption stored.'}</div>
                <div className={styles.freshnessChips}>
                  <span className={styles.chip}>Lifetime provider snapshot</span>
                  <span className={styles.chip}>Latest snapshot: {detail.item.metricSnapshotDate ?? '—'}</span>
                  <span className={`${styles.chip} ${detail.item.hasMetrics ? styles.chipGood : styles.chipWarn}`}>{detail.item.hasMetrics ? `${detail.item.metricCount} metric snapshot${detail.item.metricCount === 1 ? '' : 's'}` : 'No provider metrics'}</span>
                </div>
                {detail.item.metricSnapshots.length === 0 ? (
                  <div className={styles.empty}>No provider metric snapshot is stored for this post. Missing metrics are not zero and are not treated as underperformance.</div>
                ) : (
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead><tr><th>Canonical metric</th><th>Provider metric</th><th className={styles.num}>Value</th><th>Unit</th><th>Snapshot date</th><th>Source</th><th>Estimate</th></tr></thead>
                      <tbody>
                        {detail.item.metricSnapshots.map((snapshot, index) => (
                          <tr key={`${snapshot.metricKey}-${snapshot.providerMetric}-${index}`}>
                            <td>{snapshot.metricLabel}<span className={styles.subtle}>{snapshot.metricKey}</span></td>
                            <td><code>{snapshot.providerMetric}</code></td>
                            <td className={styles.num}>{formatNumber(snapshot.value, 2)}</td>
                            <td>{snapshot.unit}</td>
                            <td>{snapshot.snapshotDate ?? '—'}</td>
                            <td>{snapshot.source}</td>
                            <td>{snapshot.isEstimated ? 'Estimated' : 'Reported'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <ul className={styles.detailNotes}>{detail.notes.map(note => <li key={note}>{note}</li>)}</ul>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
