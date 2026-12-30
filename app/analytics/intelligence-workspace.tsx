'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import styles from './analytics.module.css'
import type {
  IntelligenceSnapshot,
  Opportunity,
  RepurposingCandidate,
} from '@/lib/analytics/intelligence/types'

interface GlobalIntelligenceFilters {
  from: string
  to: string
  brandId: string
  platform: string
  accountId: string
}

type WorkspaceTab =
  | 'overview'
  | 'opportunities'
  | 'repurposing'
  | 'topics'
  | 'timing'
  | 'growth'
  | 'anomalies'
  | 'reviews'

const TABS: Array<{ key: WorkspaceTab; label: string }> = [
  { key: 'overview', label: 'Overview' },
  { key: 'opportunities', label: 'Opportunities' },
  { key: 'repurposing', label: 'Repurposing' },
  { key: 'topics', label: 'Topics' },
  { key: 'timing', label: 'Timing & format' },
  { key: 'growth', label: 'Growth' },
  { key: 'anomalies', label: 'Anomalies' },
  { key: 'reviews', label: 'Review history' },
]

const REVIEW_LABELS: Record<string, string> = {
  REVIEWED: 'Mark reviewed',
  ACCEPTED: 'Accept',
  REJECTED: 'Reject',
  DISMISSED: 'Dismiss',
  COMPLETED: 'Complete',
}

function fmtNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toLocaleString('en-US', { maximumFractionDigits: digits })
}

function fmtPct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(digits)}%`
}

function fmtPctPoints(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${value.toFixed(digits)}%`
}

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—'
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

function fmtDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
}

function priorityBadgeClass(priority: string): string {
  if (priority === 'critical') return `${styles.badge} ${styles.badgeBad}`
  if (priority === 'high') return `${styles.badge} ${styles.badgeWarn}`
  if (priority === 'medium') return `${styles.badge} ${styles.badgeAccent}`
  if (priority === 'low') return `${styles.badge} ${styles.badgeMuted}`
  return `${styles.badge} ${styles.badgeMuted}`
}

function statusBadgeClass(status: string): string {
  if (status === 'ACCEPTED') return `${styles.badge} ${styles.badgeGood}`
  if (status === 'REJECTED') return `${styles.badge} ${styles.badgeBad}`
  if (status === 'DISMISSED' || status === 'EXPIRED') return `${styles.badge} ${styles.badgeMuted}`
  if (status === 'REVIEWED' || status === 'COMPLETED') return `${styles.badge} ${styles.badgeAccent}`
  return `${styles.badge} ${styles.badgeWarn}`
}

function metricUnit(value: number, unit: string): string {
  if (unit === 'ratio') return `${(value * 100).toFixed(2)}%`
  if (unit === 'seconds') return `${value.toFixed(0)}s`
  return fmtNumber(value, 2)
}

export default function IntelligenceWorkspace({
  filters,
}: {
  filters: GlobalIntelligenceFilters
}) {
  const [snapshot, setSnapshot] = useState<IntelligenceSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<WorkspaceTab>('overview')
  const [typeFilter, setTypeFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [minConfidence, setMinConfidence] = useState('')
  const [showSuppressed, setShowSuppressed] = useState(false)
  const [detailOpportunity, setDetailOpportunity] = useState<Opportunity | null>(null)
  const [detailCandidate, setDetailCandidate] = useState<RepurposingCandidate | null>(null)
  const [reviewNote, setReviewNote] = useState('')
  const [reviewingId, setReviewingId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)

  const buildParams = useCallback((forceRefresh: boolean) => {
    const params = new URLSearchParams()
    if (filters.from) params.set('from', filters.from)
    if (filters.to) params.set('to', filters.to)
    if (filters.brandId) params.set('brandId', filters.brandId)
    if (filters.platform) params.set('platform', filters.platform)
    if (filters.accountId) params.set('accountId', filters.accountId)
    params.set('includeSuppressed', 'true')
    if (forceRefresh) params.set('refresh', '1')
    return params
  }, [filters.from, filters.to, filters.brandId, filters.platform, filters.accountId])

  const load = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const response = await fetch(`/api/analytics/intelligence?${buildParams(forceRefresh).toString()}`, {
        cache: 'no-store',
      })
      const payload = await response.json() as IntelligenceSnapshot & { error?: string }
      if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`)
      setSnapshot(payload)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load intelligence.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [buildParams])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load initial intelligence snapshot when global filters change
    void load(false)
  }, [load])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 4500)
    return () => clearTimeout(timer)
  }, [toast])

  const filteredOpportunities = useMemo(() => {
    if (!snapshot) return []
    const minConf = minConfidence.trim() === '' ? null : Number(minConfidence)
    return snapshot.opportunities.filter(item => {
      if (!showSuppressed && item.suppressed) return false
      if (typeFilter !== 'all' && item.opportunityType !== typeFilter) return false
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (minConf !== null && Number.isFinite(minConf) && item.confidence < minConf) return false
      return true
    })
  }, [snapshot, showSuppressed, typeFilter, priorityFilter, statusFilter, minConfidence])

  const submitReview = useCallback(async (recommendationId: string, action: string) => {
    setReviewingId(`${recommendationId}:${action}`)
    try {
      const response = await fetch('/api/analytics/intelligence/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          recommendationId,
          action,
          note: reviewNote.trim() || null,
        }),
      })
      const payload = await response.json() as { error?: string; status?: string; noPublish?: boolean }
      if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`)
      setToast({
        text: `${recommendationId} marked ${payload.status ?? action}. Review state only — nothing was published or rescheduled.`,
      })
      setReviewNote('')
      setDetailOpportunity(prev => prev ? { ...prev, status: (payload.status ?? action) as Opportunity['status'] } : prev)
      await load(false)
    } catch (err) {
      setToast({ text: err instanceof Error ? err.message : 'Could not save review.', error: true })
    } finally {
      setReviewingId(null)
    }
  }, [load, reviewNote])

  if (loading && !snapshot) {
    return (
      <div className={styles.card}>
        <div className={styles.empty}>Loading intelligence snapshot…</div>
      </div>
    )
  }
  if (error && !snapshot) {
    return (
      <div className={styles.card}>
        <div className={styles.empty}>
          <div className={styles.emptyTitle}>Intelligence unavailable</div>
          {error}
          <div style={{ marginTop: 10 }}>
            <button className={styles.button} type="button" onClick={() => void load(false)}>Retry</button>
          </div>
        </div>
      </div>
    )
  }
  if (!snapshot) return null

  const { coverage, overview, period, scoring, ai, performance, contentWindow } = snapshot
  const reusableCandidates = snapshot.repurposing.candidates
  const eligibleCandidates = reusableCandidates.filter(item => item.eligible)
  const hasContent = coverage.contentTotal > 0

  return (
    <div>
      {snapshot.dataOrigin === 'fixture' && (
        <div className={styles.banner}>
          <strong>Fixture data</strong>
          <span>This intelligence view is derived from development fixtures, not production provider data.</span>
        </div>
      )}

      <div className={styles.card}>
        <div className={styles.cardHead}>
          <div>
            <h2 className={styles.cardTitle}>AI social intelligence &amp; content opportunities</h2>
            <div className={styles.cardHint}>
              Deterministic evidence engine · {period.from} to {period.to} UTC vs {period.previous.from} to {period.previous.to} · generated {fmtDateTime(snapshot.generatedAt)}
            </div>
          </div>
          <div className={styles.cardHeadActions}>
            <span className={styles.chip} title={`Cache ${performance.cacheStatus ?? 'MISS'}${performance.cacheSource ? ` (${performance.cacheSource})` : ''}; query ${performance.queryDurationMs}ms; analysis ${performance.analysisDurationMs}ms; build ${performance.buildDurationMs}ms`}>
              {performance.cacheStatus ?? 'MISS'} · {performance.buildDurationMs}ms
            </span>
            <button className={styles.button} type="button" onClick={() => void load(true)} disabled={refreshing || loading}>
              {refreshing ? 'Refreshing…' : 'Refresh intelligence'}
            </button>
          </div>
        </div>

        <div className={styles.intelPills}>
          <span className={`${styles.chip} ${styles.chipGood}`}>{snapshot.scope.accountCount} account(s) in scope</span>
          <span className={styles.chip}>{coverage.contentWithMetrics}/{coverage.contentTotal} content items with metrics</span>
          {contentWindow.bounded && (
            <span className={`${styles.chip} ${styles.chipWarn}`} title={`Loaded ${contentWindow.loaded} of up to ${contentWindow.maxContent} bounded content items`}>
              Content window bounded at {contentWindow.maxContent}
            </span>
          )}
          <span className={`${styles.chip} ${ai.used || ai.cached ? styles.chipGood : ''}`}>
            AI: {ai.status}{ai.provider ? ` · ${ai.provider}/${ai.model ?? ''}` : ''}
          </span>
          <span className={styles.chip}>AI cost: $0</span>
          <span className={styles.chip}>Data: {snapshot.dataOrigin}</span>
        </div>

        {hasContent && coverage.contentCoveragePercent !== null && coverage.contentCoveragePercent < 50 && (
          <div className={styles.contentCaveat}>
            <strong>Insufficient content metric coverage:</strong> only {coverage.contentWithMetrics} of {coverage.contentTotal} content items report provider metrics ({fmtPctPoints(coverage.contentCoveragePercent)}). Missing metrics are excluded, never treated as zero.
          </div>
        )}
        {coverage.ga4Status && (
          <div className={styles.intelMeta} style={{ marginTop: 6 }}>
            GA4: {coverage.ga4Status.reason}
          </div>
        )}
      </div>

      <div className={styles.intelTabs} role="tablist" aria-label="Intelligence sections">
        {TABS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`${styles.presetButton} ${tab === item.key ? styles.presetButtonActive : ''}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
            {item.key === 'opportunities' && ` (${filteredOpportunities.length})`}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <>
          <div className={styles.intelKpiGrid}>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Active opportunities</div>
              <div className={styles.kpiValue}>{overview.activeOpportunityCount}</div>
              <div className={styles.kpiMeta}>{overview.highPriorityCount} high/critical priority</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Repurposing candidates</div>
              <div className={styles.kpiValue}>{overview.repurposingCandidateCount}</div>
              <div className={styles.kpiMeta}>{snapshot.repurposing.duplicateGroups.length} duplicate URL group(s)</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Topics observed</div>
              <div className={styles.kpiValue}>{overview.topicCount}</div>
              <div className={styles.kpiMeta}>{snapshot.topics.underrepresented.length} underrepresented</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Active anomalies</div>
              <div className={styles.kpiValue}>{overview.anomalyCount}</div>
              <div className={styles.kpiMeta}>{overview.suppressedAnomalyCount} suppressed by data-quality guards</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Growth signals</div>
              <div className={styles.kpiValue}>{overview.growthSignalCount}</div>
              <div className={styles.kpiMeta}>{snapshot.growth.observations.length} comparable observations</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Insufficient evidence</div>
              <div className={styles.kpiValue}>{snapshot.insufficientEvidenceCount}</div>
              <div className={styles.kpiMeta}>Not published as opportunities</div>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Executive summary</h2>
              <span className={styles.cardHint}>AI is never authoritative: deterministic evidence, scores and review state drive everything</span>
            </div>
            <p className={styles.intelSummary}>{overview.executiveSummary}</p>
            {ai.fallbackReason && (
              <div className={styles.intelMeta}>AI fallback: {ai.fallbackReason}. Deterministic summary is authoritative.</div>
            )}
            {ai.caveats.length > 0 && (
              <ul className={styles.detailNotes}>
                {ai.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
              </ul>
            )}
          </div>

          <div className={styles.intelGrid2}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Coverage &amp; freshness</h2>
                <span className={styles.cardHint}>Bounded, owner-scoped data</span>
              </div>
              <div className={styles.intelMetaGrid}>
                <span>Accounts available</span><strong>{coverage.accountsAvailable}/{coverage.accountsTotal}</strong>
                <span>Accounts blocked</span><strong>{coverage.accountsBlocked}</strong>
                <span>Stale accounts</span><strong>{coverage.accountsStale}</strong>
                <span>Never synced</span><strong>{coverage.accountsNeverSynced}</strong>
                <span>Sync errors</span><strong>{coverage.accountsError}</strong>
                <span>Content items loaded</span><strong>{contentWindow.loaded}/{contentWindow.maxContent}</strong>
                <span>Earliest content</span><strong>{fmtDate(contentWindow.oldestPublishedAt)}</strong>
                <span>Latest content</span><strong>{fmtDate(contentWindow.newestPublishedAt)}</strong>
              </div>
              <ul className={styles.detailNotes}>
                {coverage.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
              </ul>
            </div>

            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Transparent scoring</h2>
                <span className={styles.cardHint}>Weights source: {scoring.weightSource}</span>
              </div>
              <div className={styles.intelWeightList}>
                {Object.entries(scoring.weights).map(([key, weight]) => (
                  <div key={key} className={styles.intelWeightRow}>
                    <span>{key}</span>
                    <div className={styles.intelBarTrack}><div className={styles.intelBarFill} style={{ width: `${Math.round(weight * 100)}%` }} /></div>
                    <strong>{Math.round(weight * 100)}%</strong>
                  </div>
                ))}
              </div>
              <div className={styles.intelMeta} style={{ marginTop: 6 }}>
                Gate: ≥ {scoring.sufficientEvidenceGate.minAvailableComponents} available components and confidence ≥ {scoring.sufficientEvidenceGate.minConfidence}. {scoring.method}
              </div>
              <ul className={styles.detailNotes}>
                {scoring.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
              </ul>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Top opportunities</h2>
              <button className={styles.button} type="button" onClick={() => setTab('opportunities')}>Open opportunities</button>
            </div>
            {filteredOpportunities.length === 0 ? (
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No evidence-backed opportunities yet</div>
                {coverage.contentTotal === 0
                  ? 'No historical content is available in this scope. Connect/sync supported providers to build intelligence.'
                  : 'Available evidence did not pass the scoring gate, or all recommendations were suppressed by review state.'}
              </div>
            ) : (
              <div className={styles.intelCardList}>
                {filteredOpportunities.slice(0, 5).map(item => (
                  <OpportunityRow
                    key={item.id}
                    item={item}
                    onOpen={() => { setDetailOpportunity(item); setReviewNote(item.reviewNote ?? '') }}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'opportunities' && (
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Opportunities &amp; recommendations</h2>
            <span className={styles.cardHint}>Sorted by priority/score · review states are tracked, acceptance never auto-publishes</span>
          </div>

          <div className={styles.intelToolbar}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Type</span>
              <select className={styles.select} value={typeFilter} onChange={event => setTypeFilter(event.target.value)}>
                <option value="all">All types</option>
                {snapshot.options.opportunityTypes.map(type => <option key={type} value={type}>{type.replace(/_/g, ' ')}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Priority</span>
              <select className={styles.select} value={priorityFilter} onChange={event => setPriorityFilter(event.target.value)}>
                <option value="all">All priorities</option>
                {snapshot.options.priorities.map(priority => <option key={priority} value={priority}>{priority}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Status</span>
              <select className={styles.select} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
                <option value="all">All statuses</option>
                {snapshot.options.statuses.map(status => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Min confidence</span>
              <input
                className={styles.input}
                type="number"
                min={0}
                max={1}
                step={0.05}
                placeholder="e.g. 0.5"
                value={minConfidence}
                onChange={event => setMinConfidence(event.target.value)}
              />
            </label>
            <label className={styles.filterGroup} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={showSuppressed} onChange={event => setShowSuppressed(event.target.checked)} />
              <span className={styles.filterLabel}>Show suppressed ({snapshot.suppressedOpportunityCount})</span>
            </label>
          </div>

          {filteredOpportunities.length === 0 ? (
            <div className={styles.empty}>
              <div className={styles.emptyTitle}>No opportunities match these filters</div>
              {snapshot.insufficientEvidenceCount > 0
                ? `${snapshot.insufficientEvidenceCount} candidate(s) were withheld by the sufficient-evidence gate (missing components are excluded, not zero).`
                : 'Try widening the date range, clearing filters, or syncing additional provider data.'}
            </div>
          ) : (
            <div className={styles.intelCardList}>
              {filteredOpportunities.map(item => (
                <OpportunityRow
                  key={item.id}
                  item={item}
                  onOpen={() => { setDetailOpportunity(item); setReviewNote(item.reviewNote ?? '') }}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'repurposing' && (
        <>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Historical repurposing</h2>
              <span className={styles.cardHint}>{eligibleCandidates.length} eligible of {reusableCandidates.length} candidate(s) · {snapshot.repurposing.config.cooldownDays}-day cooldown · canonical URL + UTM dedupe</span>
            </div>
            {snapshot.repurposing.timeSensitiveWarnings.length > 0 && (
              <div className={styles.contentCaveat}>
                <strong>Time-sensitivity warnings:</strong>{' '}
                {snapshot.repurposing.timeSensitiveWarnings.slice(0, 6).map(warning =>
                  `${warning.title.slice(0, 48)}${warning.expired ? ' (expired)' : ''}`,
                ).join(' · ')}
                {snapshot.repurposing.timeSensitiveWarnings.length > 6 ? ` · +${snapshot.repurposing.timeSensitiveWarnings.length - 6} more` : ''}
              </div>
            )}
            <ul className={styles.detailNotes}>
              {snapshot.repurposing.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
            </ul>
          </div>

          {reusableCandidates.length === 0 ? (
            <div className={styles.card}>
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No repurposing candidates</div>
                {coverage.contentTotal === 0
                  ? 'No content history in scope yet.'
                  : 'No historical content items have canonical URLs or metrics sufficient for repurposing analysis.'}
              </div>
            </div>
          ) : (
            <div className={styles.card}>
              <div className={styles.intelCardList}>
                {reusableCandidates.map(candidate => (
                  <div key={candidate.id} className={styles.intelItem}>
                    <div className={styles.intelItemHead}>
                      <div className={styles.intelItemTitle}>
                        {candidate.captionExcerpt.slice(0, 110) || candidate.providerContentId}
                      </div>
                      <div className={styles.intelPills}>
                        {candidate.eligible
                          ? <span className={`${styles.badge} ${styles.badgeGood}`}>eligible</span>
                          : <span className={`${styles.badge} ${styles.badgeMuted}`}>{candidate.ineligibleReason}</span>}
                        {candidate.evergreen && <span className={`${styles.badge} ${styles.badgeAccent}`}>evergreen</span>}
                        {candidate.performance.highPerformer && <span className={`${styles.badge} ${styles.badgeWarn}`}>high performer</span>}
                        {candidate.timeSensitive.flagged && <span className={`${styles.badge} ${styles.badgeBad}`}>time-sensitive</span>}
                        {candidate.crossPlatformGaps.length > 0 && <span className={`${styles.badge} ${styles.badgeAccent}`}>{candidate.crossPlatformGaps.length} gap(s)</span>}
                      </div>
                    </div>
                    <div className={styles.intelMeta}>
                      {candidate.accountName} · {candidate.platform} · published {fmtDate(candidate.publishedAt)} · age {candidate.ageDays ?? '—'}d · confidence {fmtPct(candidate.confidence, 0)}
                    </div>
                    <div className={styles.intelMeta}>
                      Engagements {fmtNumber(candidate.metrics.ENGAGEMENTS, 0)} · impressions {fmtNumber(candidate.metrics.IMPRESSIONS, 0)} · vs median {candidate.performance.engagementsVsMedian !== null ? `${candidate.performance.engagementsVsMedian}x` : '—'} · {candidate.metricCount} metric(s) ({fmtPctPoints(candidate.metricCoveragePercent)} coverage)
                    </div>
                    {candidate.canonicalUrl && <div className={styles.intelMeta}>Canonical: {candidate.canonicalUrl}</div>}
                    <div className={styles.intelReviewRow}>
                      <button className={styles.button} type="button" onClick={() => setDetailCandidate(candidate)}>Evidence &amp; limitations</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {snapshot.repurposing.duplicateGroups.length > 0 && (
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Duplicate canonical URL groups</h2>
                <span className={styles.cardHint}>UTM/fragment/trailing-slash variants normalized together</span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr><th>Canonical URL</th><th className={styles.num}>Variants</th><th>Platforms</th><th>Latest</th></tr>
                  </thead>
                  <tbody>
                    {snapshot.repurposing.duplicateGroups.slice(0, 15).map(group => (
                      <tr key={`${group.canonicalUrl}-${group.count}`}>
                        <td>{group.canonicalUrl}</td>
                        <td className={styles.num}>{group.count}</td>
                        <td>{group.platforms.join(', ')}</td>
                        <td>{fmtDate(group.latestPublishedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'topics' && (
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Topic intelligence</h2>
            <span className={styles.cardHint}>Deterministic lightweight classifier {snapshot.topics.classifierVersion} · cached by content hash + classifier version</span>
          </div>
          <ul className={styles.detailNotes}>
            {snapshot.topics.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
          </ul>
          {snapshot.topics.items.length === 0 ? (
            <div className={styles.empty}>
              <div className={styles.emptyTitle}>No topic classifications yet</div>
              {coverage.contentTotal === 0 ? 'No historical content in scope.' : 'Captions/titles did not produce enough text tokens to classify.'}
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Topic</th>
                    <th>Brand</th>
                    <th className={styles.num}>Items</th>
                    <th className={styles.num}>With metrics</th>
                    <th className={styles.num}>Avg engagements</th>
                    <th className={styles.num}>Median</th>
                    <th className={styles.num}>Share</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.topics.items.slice(0, 50).map(topic => (
                    <tr key={topic.id}>
                      <td>{topic.label} <span className={styles.intelMeta}>({topic.source})</span></td>
                      <td>{topic.brandName ?? 'Unclassified'}</td>
                      <td className={styles.num}>{topic.contentCount}</td>
                      <td className={styles.num}>{topic.withMetrics}</td>
                      <td className={styles.num}>{fmtNumber(topic.averageEngagements, 1)}</td>
                      <td className={styles.num}>{fmtNumber(topic.medianEngagements, 1)}</td>
                      <td className={styles.num}>{topic.frequencyShare !== null ? fmtPct(topic.frequencyShare, 0) : '—'}</td>
                      <td>
                        {topic.underrepresented
                          ? <span className={`${styles.badge} ${styles.badgeAccent}`}>underrepresented</span>
                          : topic.contentCount < snapshot.timeFormat.minSample
                            ? <span className={`${styles.badge} ${styles.badgeMuted}`}>small sample</span>
                            : <span className={`${styles.badge} ${styles.badgeMuted}`}>descriptive</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {snapshot.topics.brandCategories.length > 0 && (
            <div className={styles.intelGrid2} style={{ marginTop: 10 }}>
              {snapshot.topics.brandCategories.slice(0, 8).map(group => (
                <div key={group.brandId ?? group.brandName ?? 'unclassified'} className={styles.intelItem}>
                  <div className={styles.intelItemTitle}>{group.brandName ?? 'Unclassified'}</div>
                  <div className={styles.intelMeta}>
                    {group.categories.map(category => `${category.label} (${category.count})`).join(' · ') || 'No classified items'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'timing' && (
        <>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Publishing time &amp; format associations</h2>
              <span className={styles.cardHint}>Descriptive only · UTC · min sample {snapshot.timeFormat.minSample}, min metric coverage {snapshot.timeFormat.minCoveragePercent}%</span>
            </div>
            <ul className={styles.detailNotes}>
              {snapshot.timeFormat.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
            </ul>
            <div className={styles.intelMeta} style={{ marginTop: 6 }}>
              Observation period: {snapshot.timeFormat.observationPeriod} · published items in period: {snapshot.timeFormat.publishingFrequency.totalWithPublishedAt} · ~{snapshot.timeFormat.publishingFrequency.averagePerWeek ?? '—'}/week
              {snapshot.timeFormat.publishingFrequency.truncated ? ' · content window truncated by configured bound' : ''}
            </div>
          </div>

          {(['dayOfWeek', 'timeOfDay', 'formats', 'platforms', 'accounts', 'brands'] as const).map(dimension => {
            const cohorts = snapshot.timeFormat[dimension]
            const labels: Record<typeof dimension, string> = {
              dayOfWeek: 'Day of week',
              timeOfDay: 'Time of day (UTC 4h buckets)',
              formats: 'Media format',
              platforms: 'Platform',
              accounts: 'Account',
              brands: 'Brand',
            }
            if (cohorts.length === 0) return null
            return (
              <div key={dimension} className={styles.card}>
                <div className={styles.cardHead}>
                  <h2 className={styles.cardTitle}>{labels[dimension]}</h2>
                  <span className={styles.cardHint}>Cohorts below sample/coverage rules are marked ineligible and never ranked</span>
                </div>
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Cohort</th>
                        <th className={styles.num}>Items</th>
                        <th className={styles.num}>With metrics</th>
                        <th className={styles.num}>Coverage</th>
                        <th className={styles.num}>Avg engagements</th>
                        <th className={styles.num}>Median</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cohorts.map(cohort => (
                        <tr key={`${dimension}-${cohort.key}`}>
                          <td>{cohort.label}</td>
                          <td className={styles.num}>{cohort.sampleSize}</td>
                          <td className={styles.num}>{cohort.withMetrics}</td>
                          <td className={styles.num}>{fmtPctPoints(cohort.coveragePercent)}</td>
                          <td className={styles.num}>{fmtNumber(cohort.averageEngagements, 1)}</td>
                          <td className={styles.num}>{fmtNumber(cohort.medianEngagements, 1)}</td>
                          <td>
                            {cohort.eligible
                              ? <span className={`${styles.badge} ${styles.badgeMuted}`}>eligible · descriptive</span>
                              : <span className={`${styles.badge} ${styles.badgeWarn}`}>{cohort.ineligibleReason}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}
        </>
      )}

      {tab === 'growth' && (
        <>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Growth intelligence</h2>
              <span className={styles.cardHint}>Equal-length UTC periods · coverage and denominator safeguards · no causal claims</span>
            </div>
            <div className={styles.intelMeta}>
              Combined followers: {fmtNumber(snapshot.growth.combinedFollowers.value, 0)} across {snapshot.growth.combinedFollowers.accountsWithData}/{snapshot.growth.combinedFollowers.accountsTotal} accounts. {snapshot.growth.combinedFollowers.caveat}
            </div>
            <ul className={styles.detailNotes}>
              {snapshot.growth.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
            </ul>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Comparable-period observations</h2>
              <span className={styles.cardHint}>Comparability requires identical account and metric-day coverage</span>
            </div>
            {snapshot.growth.observations.length === 0 ? (
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No comparable growth observations</div>
                At least one account needs analyzable metrics in both periods. Missing metrics are never treated as zero.
              </div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Scope</th>
                      <th>Metric</th>
                      <th className={styles.num}>Current</th>
                      <th className={styles.num}>Previous</th>
                      <th className={styles.num}>Change</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.growth.observations.slice(0, 60).map(item => (
                      <tr key={`${item.scope}-${item.scopeId}-${item.metricKey}`}>
                        <td>{item.scopeLabel} <span className={styles.intelMeta}>({item.scope})</span></td>
                        <td>{item.label}</td>
                        <td className={styles.num}>{fmtNumber(item.current, 1)}</td>
                        <td className={styles.num}>{fmtNumber(item.previous, 1)}</td>
                        <td className={styles.num}>
                          {item.delta !== null ? `${item.delta > 0 ? '+' : ''}${fmtNumber(item.delta, 1)}${item.deltaPct !== null ? ` (${item.deltaPct > 0 ? '+' : ''}${item.deltaPct}%)` : ''}` : '—'}
                        </td>
                        <td>
                          {!item.comparable
                            ? <span className={`${styles.badge} ${styles.badgeWarn}`}>{item.comparisonReason ?? 'not comparable'}</span>
                            : item.material
                              ? <span className={`${styles.badge} ${item.direction === 'decline' ? styles.badgeBad : styles.badgeGood}`}>{item.direction}</span>
                              : <span className={`${styles.badge} ${styles.badgeMuted}`}>{item.direction}</span>}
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
              <h2 className={styles.cardTitle}>Account signals</h2>
              <span className={styles.cardHint}>Capability, sync state and publishing activity per account</span>
            </div>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr><th>Account</th><th>Platform</th><th>Signal</th><th className={styles.num}>Published in period</th><th>Detail</th></tr>
                </thead>
                <tbody>
                  {snapshot.growth.accountSignals.map(signal => (
                    <tr key={signal.accountId}>
                      <td>{signal.accountName}{signal.brandName ? ` · ${signal.brandName}` : ''}</td>
                      <td>{signal.platform}</td>
                      <td>
                        <span className={`${styles.badge} ${signal.signal === 'healthy' ? styles.badgeGood : signal.signal === 'permission_blocked' || signal.signal === 'sync_error' ? styles.badgeBad : styles.badgeWarn}`}>
                          {signal.signal}
                        </span>
                      </td>
                      <td className={styles.num}>{signal.publishedInPeriod ?? '—'}</td>
                      <td>{signal.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === 'anomalies' && (
        <>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Anomaly review</h2>
              <span className={styles.cardHint}>Robust median/MAD baselines · thresholds Z≥{snapshot.anomalies.thresholds.robustZ}, relative≥{fmtPct(snapshot.anomalies.thresholds.relativeChange, 0)}, min baseline {snapshot.anomalies.thresholds.minBaselineSamples}</span>
            </div>
            <ul className={styles.detailNotes}>
              {snapshot.anomalies.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}
            </ul>
          </div>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Active anomalies ({snapshot.anomalies.items.length})</h2>
            </div>
            {snapshot.anomalies.items.length === 0 ? (
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No active anomalies</div>
                Either no metric exceeded thresholds or signals were suppressed due to stale/missing/incomplete sources.
              </div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr><th>Scope</th><th>Type / direction</th><th className={styles.num}>Observed</th><th className={styles.num}>Baseline</th><th className={styles.num}>Robust score</th><th className={styles.num}>Confidence</th><th>Period</th></tr>
                  </thead>
                  <tbody>
                    {snapshot.anomalies.items.map(item => (
                      <tr key={item.id}>
                        <td>{item.scopeLabel}</td>
                        <td>{item.type.replace(/_/g, ' ')} · {item.direction}</td>
                        <td className={styles.num}>{fmtNumber(item.observed, 1)}</td>
                        <td className={styles.num}>{fmtNumber(item.baseline, 1)}</td>
                        <td className={styles.num}>{fmtNumber(item.robustScore, 2)}</td>
                        <td className={styles.num}>{fmtPct(item.confidence, 0)}</td>
                        <td>{item.evidencePeriod}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {snapshot.anomalies.suppressed.length > 0 && (
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>Suppressed anomalies ({snapshot.anomalies.suppressed.length})</h2>
                <span className={styles.cardHint}>Stale/missing/incomplete sources are suppressed, not presented as anomalies</span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>Scope</th><th>Type</th><th>Reason</th><th className={styles.num}>Observed</th><th className={styles.num}>Baseline</th></tr></thead>
                  <tbody>
                    {snapshot.anomalies.suppressed.map(item => (
                      <tr key={item.id}>
                        <td>{item.scopeLabel}</td>
                        <td>{item.type.replace(/_/g, ' ')}</td>
                        <td>{item.suppressionReason}</td>
                        <td className={styles.num}>{fmtNumber(item.observed, 1)}</td>
                        <td className={styles.num}>{fmtNumber(item.baseline, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'reviews' && (
        <>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Owner review history</h2>
              <span className={styles.cardHint}>Append-only events · accepted ≠ published · reviews never modify weights</span>
            </div>
            {snapshot.reviewHistory.length === 0 ? (
              <div className={styles.empty}>
                <div className={styles.emptyTitle}>No review events yet</div>
                Open an opportunity and record a review decision to start the learning loop.
              </div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>When</th><th>Recommendation</th><th>Transition</th><th>Note</th><th>Actor</th></tr></thead>
                  <tbody>
                    {snapshot.reviewHistory.map(event => (
                      <tr key={event.id}>
                        <td>{fmtDateTime(event.createdAt)}</td>
                        <td>{event.recommendationId}</td>
                        <td>{event.fromStatus ?? '—'} → {event.toStatus}</td>
                        <td>{event.note ?? '—'}</td>
                        <td>{event.actorType}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>Review outcomes &amp; linked content</h2>
              <span className={styles.cardHint}>Descriptive subsequent metrics only · no causal uplift is claimed</span>
            </div>
            {snapshot.reviewOutcomes.length === 0 ? (
              <div className={styles.empty}>No reviewed recommendations yet.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>Recommendation</th><th>Status</th><th>Reviewed</th><th>Completed</th><th>Linked content / post</th><th>Subsequent metrics</th></tr></thead>
                  <tbody>
                    {snapshot.reviewOutcomes.map(outcome => (
                      <tr key={outcome.recommendationId}>
                        <td>{outcome.title}<div className={styles.intelMeta}>{outcome.recommendationId}</div></td>
                        <td><span className={statusBadgeClass(outcome.status)}>{outcome.status}</span></td>
                        <td>{fmtDateTime(outcome.reviewedAt)}</td>
                        <td>{fmtDateTime(outcome.completedAt)}</td>
                        <td>
                          {outcome.linkedContentId ?? '—'}
                          {outcome.linkedPostStatus && <div className={styles.intelMeta}>Post status: {outcome.linkedPostStatus}</div>}
                          {outcome.linkedPostPublishedAt && <div className={styles.intelMeta}>Published: {fmtDateTime(outcome.linkedPostPublishedAt)}</div>}
                        </td>
                        <td>
                          {outcome.subsequentMetrics
                            ? Object.entries(outcome.subsequentMetrics).map(([key, value]) => `${key}: ${fmtNumber(value, 1)}`).join(' · ')
                            : '—'}
                          <div className={styles.intelMeta}>{outcome.note}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {detailOpportunity && (
        <div className={styles.detailOverlay} onClick={event => { if (event.target === event.currentTarget) setDetailOpportunity(null) }}>
          <div className={styles.detailPanel}>
            <div className={styles.detailHead}>
              <div>
                <strong>{detailOpportunity.title}</strong>
                <div className={styles.intelMeta}>{detailOpportunity.opportunityType.replace(/_/g, ' ')} · {detailOpportunity.id}</div>
              </div>
              <button className={styles.button} type="button" onClick={() => { setDetailOpportunity(null); setReviewNote('') }}>Close</button>
            </div>
            <div className={styles.detailBody}>
              <div className={styles.intelPills}>
                <span className={priorityBadgeClass(detailOpportunity.priority)}>{detailOpportunity.priority}</span>
                <span className={statusBadgeClass(detailOpportunity.status)}>{detailOpportunity.status}</span>
                {detailOpportunity.suppressed && <span className={`${styles.badge} ${styles.badgeMuted}`}>suppressed: {detailOpportunity.suppressedReason}</span>}
                {detailOpportunity.resurfaced && <span className={`${styles.badge} ${styles.badgeAccent}`}>resurfaced after evidence change</span>}
                <span className={styles.chip}>score {detailOpportunity.score ?? '—'}</span>
                <span className={styles.chip}>confidence {fmtPct(detailOpportunity.confidence, 0)}</span>
                <span className={styles.chip}>expires {fmtDate(detailOpportunity.expiresAt)}</span>
              </div>
              <div>{detailOpportunity.summary}</div>
              <div className={styles.intelMeta}>
                <strong>Suggested action:</strong> {detailOpportunity.action}
              </div>

              <div className={styles.intelGrid2}>
                <div>
                  <div className={styles.sectionTitle}>Score breakdown</div>
                  <div className={styles.intelWeightList}>
                    {detailOpportunity.scoreBreakdown.components.map(component => (
                      <div key={component.key} className={styles.intelWeightRow} title={component.reason}>
                        <span>{component.label} <em>({Math.round(component.weight * 100)}%)</em></span>
                        <div className={styles.intelBarTrack}>
                          <div className={styles.intelBarFill} style={{ width: component.available && component.score !== null ? `${Math.round(component.score * 100)}%` : '0%' }} />
                        </div>
                        <strong>{component.available && component.score !== null ? component.score.toFixed(2) : 'excluded'}</strong>
                      </div>
                    ))}
                  </div>
                  <div className={styles.intelMeta} style={{ marginTop: 6 }}>
                    {detailOpportunity.scoreBreakdown.gateReason
                      ? `Gate: ${detailOpportunity.scoreBreakdown.gateReason}. `
                      : `Sufficient evidence: ${detailOpportunity.scoreBreakdown.sufficientEvidence}. `}
                    Missing components: {detailOpportunity.scoreBreakdown.missingComponents.length > 0 ? detailOpportunity.scoreBreakdown.missingComponents.join(', ') : 'none'} (excluded, not zero).
                  </div>
                  <ul className={styles.detailNotes}>
                    {detailOpportunity.scoreBreakdown.components.map(component => (
                      <li key={component.key}>{component.label}: {component.reason}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className={styles.sectionTitle}>Evidence</div>
                  <div className={styles.intelMeta}>
                    Period: {detailOpportunity.evidencePeriod}<br />
                    Data origin: {detailOpportunity.evidence.dataOrigin}<br />
                    Evidence hash: <code>{detailOpportunity.evidenceHash}</code><br />
                    {detailOpportunity.evidence.canonicalUrl && <>Canonical URL: {detailOpportunity.evidence.canonicalUrl}<br /></>}
                    {detailOpportunity.evidence.snapshotDate && <>Snapshot: {fmtDate(detailOpportunity.evidence.snapshotDate)}<br /></>}
                    {detailOpportunity.evidence.metricCoverage && <>Metric coverage: {detailOpportunity.evidence.metricCoverage.present}/{detailOpportunity.evidence.metricCoverage.expected} ({fmtPctPoints(detailOpportunity.evidence.metricCoverage.percent)})</>}
                  </div>
                  {detailOpportunity.supportingMetrics.length === 0 ? (
                    <div className={styles.intelMeta}>No supporting metrics attached.</div>
                  ) : (
                    <div className={styles.tableWrap} style={{ marginTop: 6 }}>
                      <table className={styles.table}>
                        <thead><tr><th>Metric</th><th className={styles.num}>Value</th><th>Period</th></tr></thead>
                        <tbody>
                          {detailOpportunity.supportingMetrics.map(metric => (
                            <tr key={`${metric.key}-${metric.period}`}>
                              <td title={metric.caveat}>{metric.label}</td>
                              <td className={styles.num}>{metricUnit(metric.value, metric.unit)}</td>
                              <td>{metric.period}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {detailOpportunity.originalContent?.captionExcerpt && (
                    <div className={styles.detailCaption} style={{ marginTop: 8 }}>{detailOpportunity.originalContent.captionExcerpt}</div>
                  )}
                </div>
              </div>

              <div>
                <div className={styles.sectionTitle}>Limitations &amp; caveats</div>
                <ul className={styles.detailNotes}>
                  {detailOpportunity.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}
                  {detailOpportunity.evidence.providerLimitations.map((limitation, index) => <li key={`p-${index}`}>{limitation}</li>)}
                </ul>
              </div>

              {ai.opportunitySummaries[detailOpportunity.id] && (
                <div>
                  <div className={styles.sectionTitle}>AI enrichment (non-authoritative)</div>
                  <div className={styles.intelMeta}>{ai.opportunitySummaries[detailOpportunity.id].summary}</div>
                  {ai.opportunitySummaries[detailOpportunity.id].adaptations.length > 0 && (
                    <div className={styles.intelMeta}>Adaptations: {ai.opportunitySummaries[detailOpportunity.id].adaptations.join(' · ')}</div>
                  )}
                  {ai.opportunitySummaries[detailOpportunity.id].nextActions.length > 0 && (
                    <div className={styles.intelMeta}>Next actions: {ai.opportunitySummaries[detailOpportunity.id].nextActions.join(' · ')}</div>
                  )}
                </div>
              )}

              <div>
                <div className={styles.sectionTitle}>Owner review</div>
                <div className={styles.intelMeta}>
                  Review state only. Accepting does not publish, schedule, or change permissions; existing approval controls remain mandatory.
                </div>
                <textarea
                  className={styles.input}
                  style={{ width: '100%', minHeight: 62, marginTop: 6, maxWidth: 'none' }}
                  placeholder="Optional review note (why accepted/rejected/dismissed)"
                  value={reviewNote}
                  maxLength={1000}
                  onChange={event => setReviewNote(event.target.value)}
                />
                <div className={styles.intelReviewRow}>
                  {Object.entries(REVIEW_LABELS).map(([action, label]) => (
                    <button
                      key={action}
                      type="button"
                      className={`${styles.button} ${action === 'ACCEPTED' ? styles.buttonPrimary : ''}`}
                      disabled={reviewingId !== null}
                      onClick={() => void submitReview(detailOpportunity.id, action)}
                    >
                      {reviewingId === `${detailOpportunity.id}:${action}` ? 'Saving…' : label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {detailCandidate && (
        <div className={styles.detailOverlay} onClick={event => { if (event.target === event.currentTarget) setDetailCandidate(null) }}>
          <div className={styles.detailPanel}>
            <div className={styles.detailHead}>
              <div>
                <strong>Repurposing candidate evidence</strong>
                <div className={styles.intelMeta}>{detailCandidate.id}</div>
              </div>
              <button className={styles.button} type="button" onClick={() => setDetailCandidate(null)}>Close</button>
            </div>
            <div className={styles.detailBody}>
              <div className={styles.intelPills}>
                {detailCandidate.eligible
                  ? <span className={`${styles.badge} ${styles.badgeGood}`}>eligible</span>
                  : <span className={`${styles.badge} ${styles.badgeMuted}`}>{detailCandidate.ineligibleReason}</span>}
                {detailCandidate.evergreen && <span className={`${styles.badge} ${styles.badgeAccent}`}>evergreen</span>}
                {detailCandidate.timeSensitive.flagged && <span className={`${styles.badge} ${styles.badgeBad}`}>time-sensitive</span>}
                <span className={styles.chip}>confidence {fmtPct(detailCandidate.confidence, 0)}</span>
                <span className={styles.chip}>evidence {fmtDate(detailCandidate.evidencePeriod.split(' ')[0]?.split('..')[0])}</span>
              </div>
              <div className={styles.detailCaption}>{detailCandidate.captionExcerpt}</div>
              <div className={styles.intelMetaGrid}>
                <span>Account</span><strong>{detailCandidate.accountName} · {detailCandidate.platform}</strong>
                <span>Published</span><strong>{fmtDateTime(detailCandidate.publishedAt)} ({detailCandidate.ageDays ?? '—'} days ago)</strong>
                <span>Canonical URL</span><strong>{detailCandidate.canonicalUrl ?? 'missing'}</strong>
                <span>Provider URL</span><strong>{detailCandidate.providerUrl ?? '—'}</strong>
                <span>Prior distribution</span><strong>{detailCandidate.priorDistribution.occurrences} occurrence(s) · variants: {detailCandidate.priorDistribution.variants.length} · latest {fmtDate(detailCandidate.priorDistribution.latestPublishedAt)}</strong>
                <span>Cooldown</span><strong>{detailCandidate.cooldown.eligible ? `eligible (${detailCandidate.cooldown.days}d rule)` : detailCandidate.cooldown.reason}</strong>
                <span>Brand relevance</span><strong>{detailCandidate.brandRelevance.score.toFixed(2)} — {detailCandidate.brandRelevance.reason}</strong>
                <span>Performance cohort</span><strong>{detailCandidate.performance.highPerformer ? 'high performer' : 'not high performer'} · cohort {detailCandidate.performance.cohortSize} · median {fmtNumber(detailCandidate.performance.medianEngagements, 1)} engagements / {fmtNumber(detailCandidate.performance.medianImpressions, 1)} impressions</strong>
                <span>Time sensitivity</span><strong>{detailCandidate.timeSensitive.flagged ? `${detailCandidate.timeSensitive.signals.join(', ')}${detailCandidate.timeSensitive.expired ? ' (expired)' : ''}` : 'none detected'}</strong>
              </div>
              <div className={styles.intelMetaGrid}>
                {Object.entries(detailCandidate.metrics).map(([key, value]) => (
                  <span key={key} style={{ display: 'contents' }}>
                    <span>{key}</span><strong>{fmtNumber(value, 1)}</strong>
                  </span>
                ))}
              </div>
              {detailCandidate.crossPlatformGaps.length > 0 && (
                <div>
                  <div className={styles.sectionTitle}>Cross-platform gaps</div>
                  <ul className={styles.detailNotes}>
                    {detailCandidate.crossPlatformGaps.map((gap, index) => (
                      <li key={index}>{gap.platform}: {gap.reason}{gap.accountId ? ` (${gap.accountId})` : ''}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className={styles.intelMeta}>
                Approval safeguards remain unchanged: this candidate cannot be published automatically; use the existing composer and approval workflow manually.
              </div>
              <ul className={styles.detailNotes}>
                {detailCandidate.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}
              </ul>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`${styles.toast} ${toast.error ? styles.toastError : ''}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}

function OpportunityRow({ item, onOpen }: { item: Opportunity; onOpen: () => void }) {
  return (
    <div className={styles.intelItem}>
      <div className={styles.intelItemHead}>
        <div className={styles.intelItemTitle}>{item.title}</div>
        <div className={styles.intelPills}>
          <span className={priorityBadgeClass(item.priority)}>{item.priority}</span>
          <span className={statusBadgeClass(item.status)}>{item.status}</span>
          {item.suppressed && <span className={`${styles.badge} ${styles.badgeMuted}`}>suppressed</span>}
          {item.resurfaced && <span className={`${styles.badge} ${styles.badgeAccent}`}>resurfaced</span>}
        </div>
      </div>
      <div className={styles.intelMeta}>{item.summary}</div>
      <div className={styles.intelMeta}>
        {item.opportunityType.replace(/_/g, ' ')} · score {item.score ?? '—'} · confidence {fmtPct(item.confidence, 0)} · {item.evidencePeriod}
      </div>
      <div className={styles.intelReviewRow}>
        <button className={styles.button} type="button" onClick={onOpen}>Evidence &amp; review</button>
      </div>
    </div>
  )
}
