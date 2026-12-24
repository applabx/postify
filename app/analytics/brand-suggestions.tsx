'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BrandSuggestionsResponse, BrandSuggestion } from '@/lib/analytics/brand-suggestions'
import styles from './analytics.module.css'

function confidenceClass(confidence: string): string {
  if (confidence === 'high') return `${styles.badge} ${styles.badgeGood}`
  if (confidence === 'medium') return `${styles.badge} ${styles.badgeAccent}`
  if (confidence === 'low') return `${styles.badge} ${styles.badgeWarn}`
  return `${styles.badge} ${styles.badgeMuted}`
}

function platformLabel(platform: string): string {
  return platform.charAt(0) + platform.slice(1).toLowerCase()
}

export default function BrandSuggestionsPanel({ onChanged }: { onChanged: () => void }) {
  const [data, setData] = useState<BrandSuggestionsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [targetBrandId, setTargetBrandId] = useState('')
  const [newBrandName, setNewBrandName] = useState('')
  const [newBrandKey, setNewBrandKey] = useState('')
  const [showReviewed, setShowReviewed] = useState(false)
  const [platformFilter, setPlatformFilter] = useState('')
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/brands/suggestions', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load brand suggestions.')
        return
      }
      setData(json as BrandSuggestionsResponse)
      setError(null)
    } catch {
      setError('Could not load brand suggestions.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/brands/suggestions', { cache: 'no-store', signal: controller.signal })
      .then(async res => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (!res.ok) {
          setError(json.error || 'Could not load brand suggestions.')
          return
        }
        setData(json as BrandSuggestionsResponse)
        setError(null)
      })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load brand suggestions.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [])

  const targetBrands = useMemo(() => {
    if (!data) return [] as Array<{ key: string; name: string; id: string | null; candidateNew: boolean }>
    const map = new Map<string, { key: string; name: string; id: string | null; candidateNew: boolean }>()
    for (const suggestion of data.suggestions) {
      const brand = suggestion.proposedBrand
      if (!brand.key && !brand.existingBrandId) continue
      const key = brand.key ?? brand.existingBrandId ?? ''
      if (!map.has(key)) {
        map.set(key, {
          key: brand.key ?? key,
          name: brand.name ?? brand.key ?? key,
          id: brand.existingBrandId,
          candidateNew: brand.candidateNew,
        })
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [data])

  const visible = useMemo(() => {
    if (!data) return [] as BrandSuggestion[]
    const q = search.trim().toLowerCase()
    return data.suggestions.filter(item => {
      if (!showReviewed && item.reviewStatus !== 'pending') return false
      if (platformFilter && item.accountIdentity.platform.toUpperCase() !== platformFilter) return false
      if (q && !(
        item.accountIdentity.name.toLowerCase().includes(q) ||
        (item.accountIdentity.handle ?? '').toLowerCase().includes(q) ||
        item.accountIdentity.externalId.toLowerCase().includes(q) ||
        (item.proposedBrand.name ?? '').toLowerCase().includes(q)
      )) return false
      return true
    })
  }, [data, platformFilter, search, showReviewed])

  const platforms = useMemo(() => data ? [...new Set(data.suggestions.map(item => item.accountIdentity.platform))].sort() : [], [data])
  const allVisibleSelected = visible.length > 0 && visible.every(item => selected.has(item.accountId))

  const toggleAll = () => {
    setSelected(prev => {
      const next = new Set(prev)
      if (allVisibleSelected) visible.forEach(item => next.delete(item.accountId))
      else visible.filter(item => item.reviewStatus === 'pending').forEach(item => next.add(item.accountId))
      return next
    })
  }
  const toggle = (accountId: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(accountId)) next.delete(accountId)
      else next.add(accountId)
      return next
    })
  }

  const submitDecisions = async (action: 'approve' | 'reject' | 'correct', accountIds?: string[]) => {
    if (!data) return
    const ids = accountIds ?? [...selected]
    if (ids.length === 0) {
      setError('Select at least one pending suggestion.')
      return
    }
    if (action === 'correct' && !targetBrandId && !newBrandName.trim()) {
      setError('Choose an existing brand or enter a new verified brand name to correct selected accounts.')
      return
    }
    const suggestionsByAccount = new Map(data.suggestions.map(item => [item.accountId, item]))
    const decisions = ids
      .map(accountId => suggestionsByAccount.get(accountId))
      .filter((item): item is BrandSuggestion => Boolean(item))
      .map(item => {
        if (action === 'approve') return { accountId: item.accountId, suggestionId: item.id, action: 'approve' as const }
        if (action === 'reject') return { accountId: item.accountId, suggestionId: item.id, action: 'reject' as const }
        if (targetBrandId) return { accountId: item.accountId, suggestionId: item.id, action: 'correct' as const, brandId: targetBrandId }
        return {
          accountId: item.accountId,
          suggestionId: item.id,
          action: 'correct' as const,
          newBrandName: newBrandName.trim(),
          newBrandKey: newBrandKey.trim() || null,
        }
      })
    if (decisions.length === 0) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/brands/suggestions/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decisions }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not review suggestions.')
        return
      }
      const skipped = Array.isArray(json.skipped) ? json.skipped : []
      const skippedText = skipped.length > 0
        ? ` Skipped ${skipped.length}: ${skipped.slice(0, 3).map((item: { code?: string; reason?: string }) => item.reason ?? item.code ?? 'skipped').join('; ')}`
        : ''
      setMessage(`Processed ${json.processed}: approved ${json.approved}, corrected ${json.corrected}, rejected ${json.rejected}; assigned ${json.assignedAccounts} account(s); created ${json.createdBrands?.length ?? 0} brand(s). OpenClaw locks preserved; analytics caches invalidated.${skippedText}`)
      setSelected(new Set())
      setNewBrandName('')
      setNewBrandKey('')
      await load()
      onChanged()
    } catch {
      setError('Could not review suggestions.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.card} style={{ marginTop: 10 }}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>Suggested brand mappings — consolidated owner review</h2>
          <span className={styles.cardHint}>Evidence-based proposals only · never auto-assigned · owner confirmation required</span>
        </div>
        <div className={styles.cardHeadActions}>
          <button className={styles.button} type="button" onClick={() => void load()} disabled={loading || busy}>Refresh suggestions</button>
        </div>
      </div>
      <div className={styles.brandMappingNote}>
        Suggestions inspect OpenClaw allowlist mappings, Postify internal publishing ledger brand keys, owner-configured websites/domains, inventory profile URLs and linked public domains. Account names/handles alone are never used to assign a brand. Approving/correcting updates analytics grouping only; publishing destinations, credentials and OpenClaw authorization mappings stay unchanged.
      </div>
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}
      {loading && !data ? (
        <div className={styles.empty}>Loading brand suggestions…</div>
      ) : data ? (
        <>
          <div className={styles.brandSummaryGrid}>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>Pending review</div><div className={styles.metricTileValue}>{data.summary.pendingReview}</div><span className={styles.subtle}>{data.summary.unclassified} unclassified accounts</span></div>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>High confidence</div><div className={styles.metricTileValue}>{data.summary.pendingHighConfidence}</div><span className={styles.subtle}>Authoritative evidence</span></div>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>Medium / low</div><div className={styles.metricTileValue}>{data.summary.pendingMediumConfidence} / {data.summary.pendingLowConfidence}</div><span className={styles.subtle}>Linked-domain evidence</span></div>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>Unresolved</div><div className={styles.metricTileValue}>{data.summary.pendingUnresolved}</div><span className={styles.subtle}>Needs owner correction</span></div>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>Conflicts</div><div className={styles.metricTileValue}>{data.summary.conflicts}</div><span className={styles.subtle}>OpenClaw locks / mixed evidence</span></div>
            <div className={styles.metricTile}><div className={styles.metricTileLabel}>Rejected</div><div className={styles.metricTileValue}>{data.summary.rejected}</div><span className={styles.subtle}>Approved {data.summary.approved} · corrected {data.summary.corrected}</span></div>
          </div>

          {data.summary.candidateBrands.length > 0 && (
            <div className={styles.freshnessChips} style={{ marginTop: 8 }}>
              {data.summary.candidateBrands.slice(0, 8).map(brand => (
                <span key={`${brand.source}:${brand.key}:${brand.name}`} className={`${styles.chip} ${brand.candidateNew ? styles.chipWarn : styles.chipGood}`}>
                  {brand.name} · {brand.accountIds.length} acct · {brand.source.replace(/_/g, ' ')}{brand.candidateNew ? ' · new brand needs confirmation' : ''}
                </span>
              ))}
            </div>
          )}

          <div className={styles.toolbar} style={{ marginTop: 8, marginBottom: 8 }}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Platform</span>
              <select className={styles.select} value={platformFilter} onChange={event => { setPlatformFilter(event.target.value); setSelected(new Set()) }} aria-label="Suggestion platform filter">
                <option value="">All platforms</option>
                {platforms.map(platform => <option key={platform} value={platform}>{platformLabel(platform)}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup} style={{ flex: '1 1 180px' }}>
              <span className={styles.filterLabel}>Search</span>
              <input className={styles.input} value={search} onChange={event => setSearch(event.target.value)} placeholder="Account, handle, provider id or proposed brand" aria-label="Search suggestions" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>View</span>
              <select className={styles.select} value={showReviewed ? 'all' : 'pending'} onChange={event => { setShowReviewed(event.target.value === 'all'); setSelected(new Set()) }} aria-label="Suggestion review scope">
                <option value="pending">Pending suggestions</option>
                <option value="all">All accounts including reviewed/already assigned</option>
              </select>
            </label>
          </div>

          <div className={styles.bulkBar}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Correct selected to existing brand</span>
              <select className={styles.select} value={targetBrandId} onChange={event => setTargetBrandId(event.target.value)} aria-label="Correction target brand">
                <option value="">Choose brand…</option>
                {targetBrands.map(brand => (
                  <option key={brand.key} value={brand.id ?? `openclaw:${brand.key}`}>{brand.name} ({brand.key}){brand.candidateNew ? ' · candidate' : ''}</option>
                ))}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Or new verified brand name</span>
              <input className={styles.input} value={newBrandName} onChange={event => { setNewBrandName(event.target.value); if (targetBrandId) setTargetBrandId('') }} placeholder="Owner-verified brand name" maxLength={80} aria-label="New verified brand name for correction" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>New brand key (optional)</span>
              <input className={styles.input} value={newBrandKey} onChange={event => setNewBrandKey(event.target.value)} placeholder="auto-generated if blank" maxLength={64} aria-label="New brand key for correction" />
            </label>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => void submitDecisions('approve')} disabled={busy || selected.size === 0}>Approve selected ({selected.size})</button>
            <button className={styles.button} type="button" onClick={() => void submitDecisions('correct')} disabled={busy || selected.size === 0}>Correct selected</button>
            <button className={styles.button} type="button" onClick={() => void submitDecisions('reject')} disabled={busy || selected.size === 0}>Reject selected</button>
            <button className={styles.button} type="button" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear</button>
          </div>

          {visible.length === 0 ? (
            <div className={styles.empty}>{showReviewed ? 'No suggestions match this filter.' : 'No pending brand suggestions. Use the mapping review table above to assign remaining accounts or show all accounts.'}</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th><input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} aria-label="Select all visible suggestions" /></th>
                    <th>Account identity</th>
                    <th>Proposed brand</th>
                    <th>Supporting evidence</th>
                    <th>Confidence</th>
                    <th>Conflicts / status</th>
                    <th>Review</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(item => (
                    <tr key={item.accountId}>
                      <td>
                        {item.reviewStatus === 'pending'
                          ? <input type="checkbox" checked={selected.has(item.accountId)} onChange={() => toggle(item.accountId)} aria-label={`Select suggestion for ${item.accountIdentity.name}`} />
                          : <span className={styles.subtle}>—</span>}
                      </td>
                      <td>
                        {item.accountIdentity.name}
                        <span className={styles.subtle}>{platformLabel(item.accountIdentity.platform)} · {item.accountIdentity.accountType}{item.accountIdentity.handle ? ` · @${item.accountIdentity.handle.replace(/^@/, '')}` : ''} · id {item.accountIdentity.externalId}</span>
                        <span className={styles.subtle}>Effective: {item.accountIdentity.effectiveBrandName ?? 'Unclassified'}{item.accountIdentity.assignmentLocked ? ` · OpenClaw locked (${item.accountIdentity.openclawBrandKeys.join(', ')})` : ''}</span>
                      </td>
                      <td>
                        {item.proposedBrand.name || item.proposedBrand.key
                          ? <>
                              <strong>{item.proposedBrand.name ?? item.proposedBrand.key}</strong>
                              <span className={styles.subtle}>{item.proposedBrand.key ? `key ${item.proposedBrand.key}` : 'existing brand'} · {item.proposedBrand.source.replace(/_/g, ' ')}{item.proposedBrand.candidateNew ? ' · creates new brand on approval' : ''}</span>
                            </>
                          : <span className={styles.subtle}>No evidence-based suggestion</span>}
                      </td>
                      <td>
                        {item.evidence.map((evidence, index) => (
                          <div key={index} style={{ fontSize: 11.5, marginBottom: 3 }}>
                            {evidence.summary}
                            {evidence.details && <span className={styles.subtle}>{evidence.details}</span>}
                          </div>
                        ))}
                        {item.linkedDomains.length > 0 && (
                          <span className={styles.subtle}>Linked domains: {item.linkedDomains.slice(0, 3).map(domain => `${domain.domain} (${domain.contentHits})`).join(', ')}</span>
                        )}
                      </td>
                      <td>
                        <span className={confidenceClass(item.confidence)}>{item.confidence}</span>
                        <span className={styles.subtle}>Owner confirmation required</span>
                      </td>
                      <td>
                        {item.conflicts.length > 0
                          ? item.conflicts.map(conflict => <div key={conflict} style={{ color: '#a23b3b', fontSize: 11 }}>{conflict}</div>)
                          : <span className={styles.subtle}>None detected</span>}
                        {item.reviewStatus !== 'pending' && (
                          <div className={styles.subtle}>
                            Status: {item.reviewStatus.replace(/_/g, ' ')}
                            {item.reviewDecision?.targetBrandName ? ` → ${item.reviewDecision.targetBrandName}` : ''}
                          </div>
                        )}
                      </td>
                      <td>
                        {item.reviewStatus === 'pending' && (
                          <div className={styles.headerActions}>
                            <button className={styles.button} type="button" onClick={() => void submitDecisions('approve', [item.accountId])} disabled={busy || !item.canApproveDirectly} title={item.canApproveDirectly ? 'Approve suggested brand' : 'No suggested brand or OpenClaw lock conflict; use Correct'}>Approve</button>
                            <button className={styles.button} type="button" onClick={() => void submitDecisions('reject', [item.accountId])} disabled={busy}>Reject</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className={styles.footnote}>{data.notes.join(' ')}</p>
        </>
      ) : null}
    </div>
  )
}
