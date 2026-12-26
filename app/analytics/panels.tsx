'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type {
  AnalyticsAccountCoverageSummary,
  AnalyticsBackfillProgressResponse,
  AnalyticsPortfolioEntry,
  AnalyticsPortfolioResponse,
  PortfolioCoverageFilter,
} from '@/lib/analytics/contracts'
import styles from './analytics.module.css'

function platformName(platform: string): string {
  const names: Record<string, string> = {
    LINKEDIN: 'LinkedIn', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', TWITTER: 'X',
    THREADS: 'Threads', BLUESKY: 'Bluesky', PINTEREST: 'Pinterest', TUMBLR: 'Tumblr',
    TELEGRAM: 'Telegram', WORDPRESS: 'WordPress', YOUTUBE: 'YouTube', TIKTOK: 'TikTok',
  }
  return names[platform.toUpperCase()] ?? platform
}

function formatTime(value: string | null | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UTC'
}

function statusLabel(status: string): string {
  return status.replace(/_/g, ' ')
}

function defaultBackfillDates(): { from: string; to: string } {
  const now = new Date()
  const to = now.toISOString().slice(0, 10)
  const from = new Date(now.getTime() - 89 * 86_400_000).toISOString().slice(0, 10)
  return { from, to }
}

function badgeClass(status: string): string {
  if (['analytics_active', 'available', 'connected', 'completed', 'COMPLETED', 'SUCCESS'].includes(status)) return `${styles.badge} ${styles.badgeGood}`
  if (['awaiting_connection', 'no_connected_accounts', 'ready_to_connect', 'IDLE'].includes(status)) return `${styles.badge} ${styles.badgeMuted}`
  if (['partial_coverage', 'PARTIAL', 'stale', 'needs_scope', 'requires_permissions', 'missing_scope'].includes(status)) return `${styles.badge} ${styles.badgeWarn}`
  if (['policy_paused', 'paused_policy', 'paid_not_approved', 'unsupported', 'FAILED', 'needs_reconnect', 'CANCELLED'].includes(status)) return `${styles.badge} ${styles.badgeBad}`
  if (['QUEUED', 'RUNNING', 'CANCELLING', 'SKIPPED'].includes(status)) return `${styles.badge} ${styles.badgeAccent}`
  return `${styles.badge} ${styles.badgeMuted}`
}

const COVERAGE_TILES: Array<{ key: PortfolioCoverageFilter; label: string; summaryKey: keyof AnalyticsAccountCoverageSummary }> = [
  { key: 'all', label: 'Registered accounts', summaryKey: 'registeredAccountsTotal' },
  { key: 'analytics_active', label: 'Analytics active', summaryKey: 'analyticsActive' },
  { key: 'partial_coverage', label: 'Partial coverage', summaryKey: 'partialMetricCoverage' },
  { key: 'stale', label: 'Stale analytics', summaryKey: 'staleAnalytics' },
  { key: 'requires_permissions', label: 'Requires permissions', summaryKey: 'requiresPermissions' },
  { key: 'awaiting_connection', label: 'Awaiting connection', summaryKey: 'awaitingConnection' },
  { key: 'unsupported', label: 'Unsupported', summaryKey: 'unsupportedAccounts' },
  { key: 'policy_paused', label: 'Paused / paid', summaryKey: 'policyPausedAccounts' },
]

const PORTFOLIO_PLATFORMS = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'TWITTER', 'THREADS', 'BLUESKY', 'PINTEREST', 'TUMBLR', 'TELEGRAM', 'WORDPRESS', 'YOUTUBE', 'TIKTOK']
const PORTFOLIO_ACCOUNT_TYPES = ['PERSONAL', 'PAGE', 'GROUP', 'BLOG', 'BOARD', 'CHANNEL']

interface InventoryFormState {
  id: string | null
  brandId: string
  platform: string
  accountType: string
  displayName: string
  handle: string
  profileUrl: string
  providerAccountId: string
  postifyAccountId: string
  notes: string
  evidence: string
  originalLinked: boolean
  originalBrandId: string
  originalPostifyAccountId: string
}

function emptyInventoryForm(defaultPlatform = 'LINKEDIN'): InventoryFormState {
  return {
    id: null,
    brandId: '',
    platform: defaultPlatform,
    accountType: defaultPlatform === 'LINKEDIN' ? 'PAGE' : 'PERSONAL',
    displayName: '',
    handle: '',
    profileUrl: '',
    providerAccountId: '',
    postifyAccountId: '',
    notes: '',
    evidence: '',
    originalLinked: false,
    originalBrandId: '',
    originalPostifyAccountId: '',
  }
}

function CoverageTiles({
  summary,
  status,
  onStatus,
}: {
  summary: AnalyticsAccountCoverageSummary
  status: PortfolioCoverageFilter
  onStatus: (status: PortfolioCoverageFilter) => void
}) {
  return (
    <div className={styles.coverageGrid}>
      {COVERAGE_TILES.map(tile => {
        const raw = summary[tile.summaryKey]
        const count = typeof raw === 'number' ? raw : 0
        return (
          <button
            key={tile.key}
            type="button"
            className={`${styles.coverageTile} ${status === tile.key ? styles.coverageTileActive : ''}`}
            onClick={() => onStatus(tile.key)}
            aria-pressed={status === tile.key}
          >
            <span className={styles.coverageTileLabel}>{tile.label}</span>
            <span className={styles.coverageTileValue}>{count}</span>
          </button>
        )
      })}
      <button
        type="button"
        className={`${styles.coverageTile} ${status === 'inventory_incomplete' ? styles.coverageTileActive : ''}`}
        onClick={() => onStatus('inventory_incomplete')}
        aria-pressed={status === 'inventory_incomplete'}
      >
        <span className={styles.coverageTileLabel}>Connected not in inventory</span>
        <span className={styles.coverageTileValue}>{summary.connectedAccountsWithoutInventory}</span>
      </button>
    </div>
  )
}

export function AccountPortfolioPanel({
  initialCoverage,
  initialBrandId,
  initialPlatform,
  onChanged,
  onViewAccount,
}: {
  initialCoverage: AnalyticsAccountCoverageSummary
  initialBrandId: string
  initialPlatform: string
  onChanged: () => void
  onViewAccount?: (accountId: string) => void
}) {
  const [data, setData] = useState<AnalyticsPortfolioResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [brandFilter, setBrandFilter] = useState(initialBrandId)
  const [platformFilter, setPlatformFilter] = useState(initialPlatform)
  const [status, setStatus] = useState<PortfolioCoverageFilter>('all')
  const [page, setPage] = useState(1)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState<InventoryFormState>(() => emptyInventoryForm())
  const [busy, setBusy] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [bulkBrandId, setBulkBrandId] = useState('')
  const [bulkEvidence, setBulkEvidence] = useState('')

  const inventoryBrandChanged = !form.id || form.brandId !== form.originalBrandId
  const inventoryLinkChanged = !form.id || !form.originalLinked || form.postifyAccountId !== form.originalPostifyAccountId
  const includeInventoryBrand = !form.id || inventoryBrandChanged || (inventoryLinkChanged && Boolean(form.postifyAccountId))
  const inventoryNeedsEvidence = Boolean(form.postifyAccountId) && (
    form.id
      ? includeInventoryBrand
      : Boolean(form.brandId) && (
          !form.originalLinked ||
          form.postifyAccountId !== form.originalPostifyAccountId ||
          form.brandId !== form.originalBrandId
        )
  )

  const fetchPortfolio = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (brandFilter) params.set('brandId', brandFilter)
      if (platformFilter) params.set('platform', platformFilter)
      if (status !== 'all') params.set('status', status)
      params.set('page', String(page))
      params.set('pageSize', '10')
      const res = await fetch(`/api/analytics/portfolio?${params.toString()}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load account portfolio.')
        return
      }
      setData(json as AnalyticsPortfolioResponse)
      setError(null)
    } catch {
      setError('Could not load account portfolio.')
    } finally {
      setLoading(false)
    }
  }, [brandFilter, platformFilter, status, page])

  useEffect(() => {
    void (async () => { await fetchPortfolio() })()
  }, [fetchPortfolio])

  const refreshAll = useCallback(async () => {
    await fetchPortfolio()
    onChanged()
  }, [fetchPortfolio, onChanged])

  const beginEdit = (entry: AnalyticsPortfolioEntry) => {
    const existingBrandId = entry.brandId && !entry.brandId.startsWith('default:') && !entry.brandId.startsWith('openclaw:') ? entry.brandId : ''
    const linkedAccountId = entry.postifyAccountId ?? ''
    setForm({
      id: entry.inventoryId,
      brandId: existingBrandId,
      platform: entry.platform,
      accountType: entry.accountType,
      displayName: entry.displayName,
      handle: entry.handle ?? '',
      profileUrl: entry.profileUrl ?? '',
      providerAccountId: entry.providerAccountId ?? '',
      postifyAccountId: linkedAccountId,
      notes: entry.notes ?? '',
      evidence: '',
      originalLinked: Boolean(linkedAccountId),
      originalBrandId: existingBrandId,
      originalPostifyAccountId: linkedAccountId,
    })
    setShowForm(true)
    setMessage(null)
    setError(null)
  }

  const submitInventory = async (event: FormEvent) => {
    event.preventDefault()
    if (!form.displayName.trim()) {
      setError('Display name is required.')
      return
    }
    if (inventoryNeedsEvidence && form.evidence.trim().length < 8) {
      setError('Provide identity verification evidence (at least 8 characters) before changing a connected account’s brand.')
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      const payload: Record<string, unknown> = {
        platform: form.platform,
        accountType: form.accountType,
        displayName: form.displayName.trim(),
        handle: form.handle.trim() || null,
        profileUrl: form.profileUrl.trim() || null,
        providerAccountId: form.providerAccountId.trim() || null,
        postifyAccountId: form.postifyAccountId || null,
        notes: form.notes.trim() || null,
      }
      if (includeInventoryBrand) payload.brandId = form.brandId || null
      if (inventoryNeedsEvidence) {
        payload.identityVerified = true
        payload.verificationEvidence = form.evidence.trim()
      }
      const res = await fetch(form.id ? `/api/account-inventory/${encodeURIComponent(form.id)}` : '/api/account-inventory', {
        method: form.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not save inventory record.')
        return
      }
      setMessage(form.id ? 'Inventory record updated.' : 'Inventory record added. Unconnected records are excluded from performance totals.')
      setShowForm(false)
      setForm(emptyInventoryForm(form.platform))
      setError(null)
      await refreshAll()
    } catch {
      setError('Could not save inventory record.')
    } finally {
      setBusy(false)
    }
  }

  const toggleArchive = async (entry: AnalyticsPortfolioEntry) => {
    if (!entry.inventoryId) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/account-inventory/${encodeURIComponent(entry.inventoryId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isArchived: !entry.isArchived }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not archive inventory record.')
        return
      }
      setMessage(entry.isArchived ? 'Inventory record restored.' : 'Inventory record archived.')
      setError(null)
      await refreshAll()
    } catch {
      setError('Could not archive inventory record.')
    } finally {
      setBusy(false)
    }
  }

  const bulkRegisterConnected = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/account-inventory/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not bulk register connected accounts.')
        return
      }
      const result = json.result ?? {}
      const errors = Array.isArray(result.errors) ? result.errors.length : 0
      setMessage(`Inventory registration: ${result.registered ?? 0} added, ${result.linkedExisting ?? 0} linked existing, ${result.skippedAlreadyRegistered ?? 0} already registered, ${result.skippedArchived ?? 0} skipped archived${errors ? `, ${errors} errors` : ''}. Metrics and publishing destinations are unchanged.`)
      setSelectedKeys(new Set())
      await refreshAll()
    } catch {
      setError('Could not bulk register connected accounts.')
    } finally {
      setBusy(false)
    }
  }

  const bulkAssignSelected = async () => {
    if (selectedKeys.size === 0) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const selectedEntries = entries.filter(entry => selectedKeys.has(entry.id))
      const accountIds = selectedEntries.filter(entry => entry.postifyAccountId).map(entry => entry.postifyAccountId as string)
      const inventoryIds = selectedEntries.filter(entry => entry.inventoryId && !entry.postifyAccountId).map(entry => entry.inventoryId as string)
      const payload: Record<string, unknown> = { accountIds, inventoryIds, brandId: bulkBrandId || null }
      if (accountIds.length > 0) {
        payload.identityVerified = true
        payload.verificationEvidence = bulkEvidence.trim()
      }
      const res = await fetch('/api/brands/assign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not bulk assign selected accounts.')
        return
      }
      const updated = (Array.isArray(json.updatedAccounts) ? json.updatedAccounts.length : 0) + (Array.isArray(json.updatedInventory) ? json.updatedInventory.length : 0)
      const skipped = Array.isArray(json.skipped) ? json.skipped : []
      const skippedText = skipped.length > 0 ? ` Skipped ${skipped.length}: ${skipped.slice(0, 2).map((item: { reason?: string; code?: string }) => item.reason ?? item.code).join('; ')}` : ''
      setMessage(`Assigned ${updated} record${updated === 1 ? '' : 's'} to ${json.brand?.name ?? 'Unclassified'}. Analytics caches invalidated; publishing destinations and OpenClaw locks preserved.${skippedText}`)
      setSelectedKeys(new Set())
      setBulkEvidence('')
      await refreshAll()
    } catch {
      setError('Could not bulk assign selected accounts.')
    } finally {
      setBusy(false)
    }
  }

  const summary = data?.summary ?? initialCoverage
  const entries = data?.entries ?? []
  const bulkHasConnected = entries.some(entry => selectedKeys.has(entry.id) && Boolean(entry.postifyAccountId))
  const options = data?.options
  const connectedEntries = (data?.entries ?? []).filter(entry => entry.connected)
  const pager = data?.pagination
  const allVisibleSelected = entries.length > 0 && entries.every(entry => selectedKeys.has(entry.id))
  const toggleVisibleSelection = () => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (allVisibleSelected) entries.forEach(entry => next.delete(entry.id))
      else entries.forEach(entry => next.add(entry.id))
      return next
    })
  }
  const toggleEntrySelection = (id: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Account coverage &amp; inventory</h2>
        <span className={styles.cardHint}>Connected accounts + registered unconnected inventory · unconnected records are excluded from metric totals</span>
      </div>
      <CoverageTiles summary={summary} status={status} onStatus={next => { setStatus(next); setPage(1) }} />
      {summary.notes.length > 0 && (
        <div className={styles.coverageNotes}>
          {summary.inventoryIncomplete && <span className={`${styles.chip} ${styles.chipWarn}`}>Inventory incomplete</span>}
          {summary.notes.map(note => <span key={note} className={styles.footnote}>{note}</span>)}
        </div>
      )}
      <div className={styles.toolbar} style={{ marginTop: 10, marginBottom: 10 }}>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Portfolio brand</span>
          <select
            className={styles.select}
            value={brandFilter}
            onChange={event => { setBrandFilter(event.target.value); setPage(1); setSelectedKeys(new Set()) }}
            aria-label="Portfolio brand filter"
          >
            <option value="">All brands</option>
            {(options?.brands ?? []).map(brand => (
              <option key={brand.id} value={brand.id}>{brand.name} ({brand.accountCount})</option>
            ))}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Portfolio platform</span>
          <select
            className={styles.select}
            value={platformFilter}
            onChange={event => { setPlatformFilter(event.target.value); setPage(1); setSelectedKeys(new Set()) }}
            aria-label="Portfolio platform filter"
          >
            <option value="">All platforms</option>
            {(options?.platforms ?? PORTFOLIO_PLATFORMS).map(platform => (
              <option key={platform} value={platform}>{platformName(platform)}</option>
            ))}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Account status</span>
          <select
            className={styles.select}
            value={status}
            onChange={event => { setStatus(event.target.value as PortfolioCoverageFilter); setPage(1); setSelectedKeys(new Set()) }}
            aria-label="Portfolio status filter"
          >
            {(options?.statuses ?? [{ key: 'all' as const, label: 'All accounts', count: 0 }]).map(item => (
              <option key={item.key} value={item.key}>{item.label} ({item.count})</option>
            ))}
          </select>
        </label>
        <button
          className={`${styles.button} ${styles.buttonPrimary}`}
          type="button"
          onClick={() => {
            setForm(emptyInventoryForm(platformFilter || 'LINKEDIN'))
            setShowForm(true)
            setMessage(null)
            setError(null)
          }}
        >
          Add inventory account
        </button>
        <button
          className={styles.button}
          type="button"
          onClick={() => void bulkRegisterConnected()}
          disabled={busy || summary.connectedAccountsWithoutInventory === 0}
          title="Create linked inventory records for existing connected accounts without creating duplicate SocialAccount rows"
        >
          {busy ? 'Working…' : `Bulk register connected (${summary.connectedAccountsWithoutInventory})`}
        </button>
        <button className={styles.button} type="button" onClick={() => void fetchPortfolio()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh portfolio'}
        </button>
      </div>
      {selectedKeys.size > 0 && (
        <div className={styles.bulkBar}>
          <strong>{selectedKeys.size} selected</strong>
          <select className={styles.select} value={bulkBrandId} onChange={event => setBulkBrandId(event.target.value)} aria-label="Bulk account brand target">
            <option value="">Unclassified</option>
            {(options?.assignableBrands ?? []).map(brand => (
              <option key={brand.id} value={brand.id}>{brand.name}</option>
            ))}
          </select>
          {bulkHasConnected && (
            <input
              className={styles.input}
              style={{ minWidth: 230, flex: '1 1 230px' }}
              value={bulkEvidence}
              maxLength={500}
              onChange={event => setBulkEvidence(event.target.value)}
              placeholder="Identity verification evidence (required for connected accounts)"
              aria-label="Bulk identity verification evidence"
            />
          )}
          <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" disabled={busy || (bulkHasConnected && bulkEvidence.trim().length < 8)} title={bulkHasConnected && bulkEvidence.trim().length < 8 ? 'Provide identity verification evidence before assigning connected accounts' : undefined} onClick={() => void bulkAssignSelected()}>Assign selected</button>
          <button className={styles.button} type="button" disabled={busy} onClick={() => setSelectedKeys(new Set())}>Clear</button>
        </div>
      )}
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}
      {showForm && (
        <form className={styles.inventoryForm} onSubmit={submitInventory}>
          <div className={styles.inventoryFormHead}>
            <strong>{form.id ? 'Edit inventory record' : 'Add inventory record'}</strong>
            <button className={styles.button} type="button" onClick={() => { setShowForm(false); setForm(emptyInventoryForm()) }}>Close</button>
          </div>
          <div className={styles.inventoryFormGrid}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Brand</span>
              <select className={styles.select} value={form.brandId} onChange={event => setForm(prev => ({ ...prev, brandId: event.target.value }))} aria-label="Inventory brand">
                <option value="">Unclassified</option>
                {(options?.assignableBrands ?? []).map(brand => (
                  <option key={brand.id} value={brand.id}>{brand.name}</option>
                ))}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Platform</span>
              <select className={styles.select} value={form.platform} onChange={event => setForm(prev => ({ ...prev, platform: event.target.value }))} aria-label="Inventory platform">
                {PORTFOLIO_PLATFORMS.map(platform => <option key={platform} value={platform}>{platformName(platform)}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Account type</span>
              <select className={styles.select} value={form.accountType} onChange={event => setForm(prev => ({ ...prev, accountType: event.target.value }))} aria-label="Inventory account type">
                {PORTFOLIO_ACCOUNT_TYPES.map(type => <option key={type} value={type}>{type.toLowerCase()}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Display name *</span>
              <input className={styles.input} value={form.displayName} onChange={event => setForm(prev => ({ ...prev, displayName: event.target.value }))} aria-label="Inventory display name" maxLength={160} required />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Handle / username</span>
              <input className={styles.input} value={form.handle} onChange={event => setForm(prev => ({ ...prev, handle: event.target.value }))} aria-label="Inventory handle" maxLength={128} />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Public profile URL</span>
              <input className={styles.input} value={form.profileUrl} onChange={event => setForm(prev => ({ ...prev, profileUrl: event.target.value }))} aria-label="Inventory profile URL" placeholder="https://" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Provider account ID</span>
              <input className={styles.input} value={form.providerAccountId} onChange={event => setForm(prev => ({ ...prev, providerAccountId: event.target.value }))} aria-label="Inventory provider account ID" maxLength={256} />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Link connected account</span>
              <select className={styles.select} value={form.postifyAccountId} onChange={event => setForm(prev => ({ ...prev, postifyAccountId: event.target.value }))} aria-label="Inventory linked account">
                <option value="">Not linked</option>
                {connectedEntries.map(entry => (
                  <option key={entry.id} value={entry.postifyAccountId ?? ''}>{entry.displayName} ({platformName(entry.platform)})</option>
                ))}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Notes</span>
              <input className={styles.input} value={form.notes} onChange={event => setForm(prev => ({ ...prev, notes: event.target.value }))} aria-label="Inventory notes" maxLength={4000} />
            </label>
            {inventoryNeedsEvidence && (
              <label className={styles.filterGroup}>
                <span className={styles.filterLabel}>Identity verification evidence *</span>
                <input
                  className={styles.input}
                  value={form.evidence}
                  onChange={event => setForm(prev => ({ ...prev, evidence: event.target.value }))}
                  maxLength={500}
                  placeholder="How was this connected account’s identity verified? (min 8 characters)"
                  aria-label="Inventory identity verification evidence"
                />
              </label>
            )}
          </div>
          <div className={styles.pagerActions}>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="submit" disabled={busy || (inventoryNeedsEvidence && form.evidence.trim().length < 8)} title={inventoryNeedsEvidence && form.evidence.trim().length < 8 ? 'Provide identity verification evidence before changing a connected account brand' : undefined}>
              {busy ? 'Saving…' : form.id ? 'Save inventory record' : 'Add inventory record'}
            </button>
            <span className={styles.footnote}>Linking an existing connected account does not create metrics or publishing destinations. Changing a linked account’s brand requires owner-verified evidence and is recorded in the assignment audit. Duplicate provider accounts are rejected.</span>
          </div>
        </form>
      )}
      {entries.length === 0 ? (
        <div className={styles.empty}>
          {loading ? 'Loading account portfolio…' : 'No accounts match this portfolio scope. Add unconnected accounts to inventory to track them before OAuth connection.'}
        </div>
      ) : (
        <div className={styles.tableWrap} style={{ marginTop: 10 }}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th><input type="checkbox" checked={allVisibleSelected} onChange={toggleVisibleSelection} aria-label="Select all portfolio accounts" /></th>
                <th>Account</th>
                <th>Brand / platform</th>
                <th>Publishing</th>
                <th>Analytics status</th>
                <th>Metric coverage</th>
                <th>Last sync / backfill</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={entry.id}>
                  <td><input type="checkbox" checked={selectedKeys.has(entry.id)} onChange={() => toggleEntrySelection(entry.id)} aria-label={`Select ${entry.displayName}`} /></td>
                  <td style={{ maxWidth: 240 }}>
                    <strong>{entry.displayName}</strong>
                    {entry.handle && <span className={styles.subtle}>@{entry.handle.replace(/^@/, '')}</span>}
                    {entry.profileUrl ? (
                      <a className={styles.rowLink} href={entry.profileUrl} target="_blank" rel="noopener noreferrer">Profile ↗</a>
                    ) : entry.providerAccountId ? <span className={styles.subtle}>ID: {entry.providerAccountId}</span> : null}
                    {entry.notes && <span className={styles.subtle}>{entry.notes}</span>}
                    <span className={styles.subtle}>{entry.inventoryRecorded ? 'Inventory registered' : 'Connected (not in inventory)'}</span>
                  </td>
                  <td>
                    {entry.brandName ?? 'Unclassified'}
                    <span className={styles.subtle}>{platformName(entry.platform)} · {entry.accountType.toLowerCase()}</span>
                  </td>
                  <td>
                    <span className={badgeClass(entry.publishingStatus)}>{statusLabel(entry.publishingStatus)}</span>
                    {entry.awaitingConnection && <span className={styles.subtle}>Excluded from performance totals</span>}
                  </td>
                  <td style={{ maxWidth: 220 }}>
                    <span className={badgeClass(entry.analyticsStatus)}>{statusLabel(entry.analyticsStatus)}</span>
                    {entry.blockers.length > 0 && <span className={styles.subtle}>{entry.blockers[0]}</span>}
                  </td>
                  <td>
                    {entry.awaitingConnection
                      ? <span className={styles.subtle}>No analytics data (awaiting connection)</span>
                      : entry.hasAnalyticsData
                        ? <span>{entry.metricKeys.length} metric{entry.metricKeys.length === 1 ? '' : 's'} collected{entry.missingMetricKeys.length > 0 ? ` · missing ${entry.missingMetricKeys.join(', ')}` : ''}</span>
                        : <span className={styles.subtle}>No analytics data collected yet{entry.missingScopes.length > 0 ? ` · missing ${entry.missingScopes.join(', ')}` : ''}</span>}
                  </td>
                  <td>
                    {formatTime(entry.lastSuccessAt)}
                    <span className={styles.subtle}>{entry.backfillStatus ? `Backfill: ${statusLabel(entry.backfillStatus)}` : 'Backfill: not started'}</span>
                  </td>
                  <td>
                    <div className={styles.rowActions}>
                      {entry.postifyAccountId && onViewAccount && (
                        <button className={styles.button} type="button" onClick={() => onViewAccount(entry.postifyAccountId as string)}>Analytics</button>
                      )}
                      {entry.inventoryId ? (
                        <>
                          <button className={styles.button} type="button" onClick={() => beginEdit(entry)} disabled={busy}>Edit</button>
                          <button className={styles.button} type="button" onClick={() => void toggleArchive(entry)} disabled={busy}>
                            {entry.isArchived ? 'Restore' : 'Archive'}
                          </button>
                        </>
                      ) : (
                        <button className={styles.button} type="button" onClick={() => beginEdit(entry)} disabled={busy}>Register in inventory</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pager && (pager.total > pager.pageSize || pager.page > 1) && (
        <div className={styles.pager}>
          <span className={styles.cardHint}>Page {pager.page} of {Math.max(1, Math.ceil(pager.total / pager.pageSize))} · {pager.total} accounts</span>
          <div className={styles.pagerActions}>
            <button className={styles.button} type="button" disabled={pager.page <= 1} onClick={() => { setPage(pager.page - 1); setSelectedKeys(new Set()) }}>Previous</button>
            <button className={styles.button} type="button" disabled={!pager.hasMore} onClick={() => { setPage(pager.page + 1); setSelectedKeys(new Set()) }}>Next</button>
          </div>
        </div>
      )}
    </div>
  )
}

interface SyncStatusResponse {
  queue: { waiting: number; active: number; completed: number; failed: number; delayed: number; paused: number } | null
  queueDiagnostics?: {
    rawFailedJobs: number
    inspectedFailedJobs: number
    resolvedHistoricalFailures: number
    activeUnresolvedFailures: number
    oldestFailedAt: string | null
    newestFailedAt: string | null
    failures: Array<{
      jobId: string | null
      accountId: string | null
      accountName: string | null
      failedAt: string | null
      errorSummary: string | null
      resolvedByLaterSuccess: boolean
      resolvedAt: string | null
    }>
    schedule: {
      repeatable: Array<{ name: string | null; key: string | null; pattern: string | null; next: string | null; tz: string | null }>
      delayed: Array<{ name: string | null; processAt: string | null; accountId: string | null }>
    }
  } | null
  failedAccounts: Array<{
    accountId: string; accountName: string; platform: string; accountType: string;
    lastRunStatus: string | null; lastErrorCode: string | null; lastErrorMessage: string | null;
    lastAttemptAt: string | null; lastSuccessAt: string | null;
  }>
  recentRuns: Array<{
    id: string; accountId: string; accountName: string; platform: string; kind: string; status: string;
    startedAt: string; completedAt: string | null; recordsFetched: number; snapshotsWritten: number;
    httpRequests: number; errorCode: string | null; errorMessage: string | null; hasMoreCursor: boolean;
  }>
}

export function SyncBackfillPanel({
  initialBrandId,
  initialPlatform,
  brands,
  onChanged,
}: {
  initialBrandId: string
  initialPlatform: string
  brands: Array<{ id: string; key?: string; name: string; accountCount?: number }>
  onChanged: () => void
}) {
  const initialDates = useState(() => defaultBackfillDates())[0]
  const [open, setOpen] = useState(false)
  const [backfill, setBackfill] = useState<AnalyticsBackfillProgressResponse | null>(null)
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [brandFilter, setBrandFilter] = useState(initialBrandId)
  const [platformFilter, setPlatformFilter] = useState(initialPlatform)
  const [from, setFrom] = useState(initialDates.from)
  const [to, setTo] = useState(initialDates.to)
  const [page, setPage] = useState(1)

  const fetchAll = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (brandFilter) params.set('brandId', brandFilter)
      if (platformFilter) params.set('platform', platformFilter)
      params.set('page', String(page))
      params.set('pageSize', '10')
      const [backfillRes, syncRes] = await Promise.all([
        fetch(`/api/analytics/backfill?${params.toString()}`, { cache: 'no-store' }),
        fetch('/api/analytics/sync', { cache: 'no-store' }),
      ])
      const backfillJson = await backfillRes.json()
      if (!backfillRes.ok) {
        setError(backfillJson.error || 'Could not load historical backfill progress.')
        return
      }
      setBackfill(backfillJson as AnalyticsBackfillProgressResponse)
      if (syncRes.ok) {
        const syncJson = await syncRes.json()
        setSyncStatus(syncJson as SyncStatusResponse)
      }
      setError(null)
    } catch {
      setError('Could not load synchronization progress.')
    } finally {
      setLoading(false)
    }
  }, [brandFilter, platformFilter, page])

  useEffect(() => {
    if (!open) return
    void (async () => { await fetchAll() })()
  }, [open, fetchAll])

  const afterAction = useCallback(async (text: string) => {
    setMessage(text)
    setError(null)
    await fetchAll()
    onChanged()
  }, [fetchAll, onChanged])

  const runBackfill = async (action: 'start' | 'resume' | 'cancel', accountId?: string) => {
    setBusy(true)
    setMessage(null)
    try {
      const body: Record<string, unknown> = { action }
      if (accountId) body.accountId = accountId
      else {
        if (brandFilter) body.brandId = brandFilter
        if (platformFilter) body.platform = platformFilter
        if (action !== 'cancel') {
          if (from) body.from = from
          if (to) body.to = to
        }
      }
      const res = await fetch('/api/analytics/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not update historical backfill.')
        return
      }
      const queued = Array.isArray(json.queued) ? json.queued.length : 0
      const cancelled = Array.isArray(json.cancelled) ? json.cancelled.length : 0
      const skipped = Array.isArray(json.skipped) ? json.skipped.length : 0
      const text = action === 'cancel'
        ? `Cancellation requested for ${cancelled} account${cancelled === 1 ? '' : 's'}${skipped ? ` · ${skipped} skipped` : ''}.`
        : `${action === 'resume' ? 'Resumed' : 'Queued'} backfill for ${queued} account${queued === 1 ? '' : 's'}${skipped ? ` · ${skipped} blocked/skipped` : ''}.`
      await afterAction(text)
    } catch {
      setError('Could not update historical backfill.')
    } finally {
      setBusy(false)
    }
  }

  const syncAccount = async (accountId: string, retry = false) => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/analytics/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, mode: 'MANUAL' }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not queue account sync.')
        return
      }
      await afterAction(`${retry ? 'Queued retry' : 'Queued sync'} for account. Refresh shortly for new snapshots.`)
    } catch {
      setError('Could not queue account sync.')
    } finally {
      setBusy(false)
    }
  }

  const retryFailed = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/analytics/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retryFailed: true, mode: 'MANUAL' }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not queue failed retries.')
        return
      }
      const queued = Array.isArray(json.queued) ? json.queued.length : 0
      await afterAction(`Queued ${queued} failed account retr${queued === 1 ? 'y' : 'ies'}.`)
    } catch {
      setError('Could not queue failed retries.')
    } finally {
      setBusy(false)
    }
  }

  const updateSyncConfig = async (accountId: string, patch: { syncFrequencyMinutes?: number; enabled?: boolean }) => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/analytics/sync', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, ...patch }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not update sync configuration.')
        return
      }
      await afterAction('Synchronization configuration updated.')
    } catch {
      setError('Could not update sync configuration.')
    } finally {
      setBusy(false)
    }
  }

  const summary = backfill?.summary
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Synchronization &amp; historical backfill</h2>
        <span className={styles.cardHint}>Analytics queue isolated from publishing · resumable cursors · retention limits enforced</span>
      </div>
      {!open && (
        <div className={styles.coverageNotes}>
          <p className={styles.footnote}>Per-account sync progress, failed retries, configurable cadence and resumable historical backfill controls. Loaded on demand to keep the initial dashboard fast.</p>
          <div>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => setOpen(true)}>
              Open synchronization &amp; backfill controls
            </button>
          </div>
        </div>
      )}
      {open && syncStatus && (
        <>
        <div className={styles.freshnessChips}>
          <span className={styles.chip}>Queue waiting: {syncStatus.queue?.waiting ?? '—'}</span>
          <span className={styles.chip}>Active: {syncStatus.queue?.active ?? '—'}</span>
          <span className={`${styles.chip} ${(syncStatus.queueDiagnostics?.activeUnresolvedFailures ?? syncStatus.failedAccounts.length) > 0 ? styles.chipBad : ''}`}>
            Active unresolved failures: {syncStatus.queueDiagnostics?.activeUnresolvedFailures ?? syncStatus.failedAccounts.length}
          </span>
          <span className={`${styles.chip} ${(syncStatus.queueDiagnostics?.resolvedHistoricalFailures ?? 0) > 0 ? styles.chipWarn : ''}`}>
            Historical resolved failures: {syncStatus.queueDiagnostics?.resolvedHistoricalFailures ?? 0}
          </span>
          <span className={styles.chip} title="Raw Bull failed-job count includes preserved diagnostic history">Raw failed jobs: {syncStatus.queue?.failed ?? '—'}</span>
          <span className={styles.chip}>Delayed: {syncStatus.queue?.delayed ?? '—'}</span>
          <span className={styles.chip}>Backfill in progress: {summary?.inProgress ?? 0}</span>
          <span className={styles.chip}>Completed: {summary?.completed ?? 0}</span>
          <span className={styles.chip}>Completed with warnings: {summary?.partial ?? 0}</span>
          <span className={`${styles.chip} ${(summary?.failed ?? 0) > 0 ? styles.chipBad : ''}`}>Backfill failed: {summary?.failed ?? 0}</span>
          <span className={styles.chip}>Never started: {summary?.neverStarted ?? 0}</span>
          {syncStatus.queueDiagnostics?.schedule?.repeatable?.[0]?.next && (
            <span className={styles.chip}>Next scheduled sync: {formatTime(syncStatus.queueDiagnostics.schedule.repeatable[0].next)}</span>
          )}
          {syncStatus.failedAccounts.length > 0 && (
            <button className={styles.button} type="button" onClick={() => void retryFailed()} disabled={busy}>
              Retry eligible failed ({syncStatus.failedAccounts.length})
            </button>
          )}
        </div>
        {syncStatus.queueDiagnostics && (syncStatus.queueDiagnostics.rawFailedJobs > 0 || syncStatus.queueDiagnostics.schedule?.repeatable?.length) && (
          <details className={styles.details}>
            <summary>Queue failure diagnostics &amp; scheduler ({syncStatus.queueDiagnostics.rawFailedJobs} raw failed job{syncStatus.queueDiagnostics.rawFailedJobs === 1 ? '' : 's'} preserved)</summary>
            <div className={styles.providerActionMeta} style={{ marginTop: 8 }}>
              <span>Inspected {syncStatus.queueDiagnostics.inspectedFailedJobs} failed job receipts: {syncStatus.queueDiagnostics.resolvedHistoricalFailures} resolved by later successful syncs, {syncStatus.queueDiagnostics.activeUnresolvedFailures} active unresolved. Records are preserved for diagnostics (never blindly deleted).</span>
              {syncStatus.queueDiagnostics.oldestFailedAt && <span>Failure window: {formatTime(syncStatus.queueDiagnostics.oldestFailedAt)} → {formatTime(syncStatus.queueDiagnostics.newestFailedAt)}</span>}
              {syncStatus.queueDiagnostics.schedule?.repeatable?.map((job, index) => (
                <span key={`${job.key ?? index}`}>Schedule: {job.name ?? 'job'} · {job.pattern ?? '—'} · next {job.next ? formatTime(job.next) : '—'}</span>
              ))}
              {syncStatus.queueDiagnostics.schedule?.delayed?.slice(0, 4).map((job, index) => (
                <span key={`delayed-${index}`}>Delayed: {job.name ?? 'job'} · {job.processAt ? formatTime(job.processAt) : '—'}</span>
              ))}
              {syncStatus.queueDiagnostics.failures.slice(0, 6).map(failure => (
                <span key={failure.jobId ?? `${failure.accountId}-${failure.failedAt}`}>
                  {failure.accountName ?? failure.accountId ?? 'unknown account'} · {failure.failedAt ? formatTime(failure.failedAt) : '—'} · {failure.errorSummary ?? 'failed'} · {failure.resolvedByLaterSuccess ? `resolved ${failure.resolvedAt ? formatTime(failure.resolvedAt) : ''}` : 'UNRESOLVED'}
                </span>
              ))}
            </div>
          </details>
        )}
        </>
      )}
      {open && (
        <>
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}
      <div className={styles.toolbar} style={{ marginTop: 8, marginBottom: 10 }}>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Backfill brand</span>
          <select className={styles.select} value={brandFilter} onChange={event => { setBrandFilter(event.target.value); setPage(1) }} aria-label="Backfill brand filter">
            <option value="">All brands</option>
            {brands.map(brand => (
              <option key={brand.id} value={brand.id}>{brand.name}{brand.accountCount !== undefined ? ` (${brand.accountCount})` : ''}</option>
            ))}
            {brandFilter && !brands.some(brand => brand.id === brandFilter || brand.key === brandFilter) && <option value={brandFilter}>Selected brand</option>}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Backfill platform</span>
          <select className={styles.select} value={platformFilter} onChange={event => { setPlatformFilter(event.target.value); setPage(1) }} aria-label="Backfill platform filter">
            <option value="">All platforms</option>
            {PORTFOLIO_PLATFORMS.map(platform => <option key={platform} value={platform}>{platformName(platform)}</option>)}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>From (UTC)</span>
          <input className={styles.input} type="date" value={from} onChange={event => setFrom(event.target.value)} aria-label="Backfill from date" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>To (UTC)</span>
          <input className={styles.input} type="date" value={to} onChange={event => setTo(event.target.value)} aria-label="Backfill to date" />
        </label>
        <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => void runBackfill('start')} disabled={busy}>
          Start historical backfill
        </button>
        <button className={styles.button} type="button" onClick={() => void runBackfill('resume')} disabled={busy}>
          Resume incomplete
        </button>
        <button className={styles.button} type="button" onClick={() => void fetchAll()} disabled={loading || busy}>
          {loading ? 'Loading…' : 'Refresh progress'}
        </button>
      </div>
      <p className={styles.footnote}>{backfill?.note ?? 'Lifetime metrics fetched today are stored as content snapshots, not reconstructed daily history. Missing values are never zero-filled.'}</p>
      {syncStatus && syncStatus.failedAccounts.length > 0 && (
        <div className={styles.failedList}>
          {syncStatus.failedAccounts.slice(0, 5).map(account => (
            <div key={account.accountId} className={styles.failedRow}>
              <span><strong>{account.accountName}</strong> · {platformName(account.platform)} · {account.lastErrorCode ?? account.lastRunStatus ?? 'failed'}</span>
              <span className={styles.subtle}>{account.lastErrorMessage ?? 'Provider sync failed.'}</span>
              <button className={styles.button} type="button" onClick={() => void syncAccount(account.accountId, true)} disabled={busy}>Retry sync</button>
            </div>
          ))}
        </div>
      )}
      {backfill && backfill.items.length === 0 ? (
        <div className={styles.empty}>{loading ? 'Loading synchronization progress…' : 'No connected accounts match this scope.'}</div>
      ) : backfill && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Account</th>
                <th>Backfill status</th>
                <th>Posts discovered / imported</th>
                <th>Metrics retrieved</th>
                <th>Earliest content / metric</th>
                <th>Latest sync / window</th>
                <th>Cadence</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {backfill.items.map(item => (
                <tr key={item.accountId}>
                  <td style={{ maxWidth: 220 }}>
                    <strong>{item.accountName}</strong>
                    <span className={styles.subtle}>{item.brandName ?? 'Unassigned'} · {platformName(item.platform)}</span>
                    {!item.eligible && <span className={styles.subtle} title={item.eligibilityReason ?? undefined}>Blocked: {item.eligibilityReason ?? item.eligibilityCode}</span>}
                  </td>
                  <td>
                    <span className={badgeClass(item.backfillStatus)}>{statusLabel(item.backfillStatus)}</span>
                    {item.backfillWindowStart && <span className={styles.subtle}>{item.backfillWindowStart} → {item.backfillWindowEnd}</span>}
                    <span className={styles.subtle} title={item.retentionNote}>Retention: {item.retentionDays !== null ? `${item.retentionDays} days` : 'provider docs'}</span>
                  </td>
                  <td className={styles.num}>
                    {item.postsDiscovered} / {item.postsImported}
                  </td>
                  <td className={styles.num}>{item.metricsRetrieved}</td>
                  <td>
                    {item.earliestContentDate ?? '—'}
                    <span className={styles.subtle}>{item.earliestMetricDate ?? 'No metric rows'}</span>
                  </td>
                  <td>
                    {formatTime(item.lastSuccessAt)}
                    {item.lastErrorCode && <span className={styles.subtle}>{item.lastErrorCode}</span>}
                    {item.lastAttemptAt && <span className={styles.subtle}>Attempt: {formatTime(item.lastAttemptAt)}</span>}
                  </td>
                  <td>
                    <select
                      className={styles.select}
                      value={item.syncFrequencyMinutes}
                      disabled={busy}
                      aria-label={`Sync frequency for ${item.accountName}`}
                      onChange={event => void updateSyncConfig(item.accountId, { syncFrequencyMinutes: Number(event.target.value) })}
                    >
                      {[60, 180, 360, 720, 1440, 10080].map(minutes => (
                        <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${minutes / 60}h` : minutes === 1440 ? '24h' : '7d'}</option>
                      ))}
                      {![60, 180, 360, 720, 1440, 10080].includes(item.syncFrequencyMinutes) && <option value={item.syncFrequencyMinutes}>{item.syncFrequencyMinutes}m</option>}
                    </select>
                    <label className={styles.subtle} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        disabled={busy}
                        aria-label={`Auto sync for ${item.accountName}`}
                        onChange={event => void updateSyncConfig(item.accountId, { enabled: event.target.checked })}
                      />
                      Auto sync
                    </label>
                  </td>
                  <td>
                    <div className={styles.rowActions}>
                      {item.canStart && <button className={styles.button} type="button" disabled={busy} onClick={() => void runBackfill('start', item.accountId)}>Start</button>}
                      {item.canResume && <button className={styles.button} type="button" disabled={busy} onClick={() => void runBackfill('resume', item.accountId)}>Resume</button>}
                      {item.canCancel && <button className={styles.button} type="button" disabled={busy} onClick={() => void runBackfill('cancel', item.accountId)}>Cancel</button>}
                      <button className={styles.button} type="button" disabled={busy || !item.eligible} onClick={() => void syncAccount(item.accountId, Boolean(item.lastErrorCode))}>
                        {item.lastErrorCode ? 'Retry sync' : 'Sync'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {backfill?.pagination && (backfill.pagination.total > backfill.pagination.pageSize || backfill.pagination.page > 1) && (
        <div className={styles.pager}>
          <span className={styles.cardHint}>Page {backfill.pagination.page} of {Math.max(1, Math.ceil(backfill.pagination.total / backfill.pagination.pageSize))} · {backfill.pagination.total} accounts</span>
          <div className={styles.pagerActions}>
            <button className={styles.button} type="button" disabled={backfill.pagination.page <= 1} onClick={() => setPage(backfill.pagination!.page - 1)}>Previous</button>
            <button className={styles.button} type="button" disabled={!backfill.pagination.hasMore} onClick={() => setPage(backfill.pagination!.page + 1)}>Next</button>
          </div>
        </div>
      )}
      {syncStatus && syncStatus.recentRuns.length > 0 && (
        <details className={styles.details}>
          <summary>Recent sync receipts ({syncStatus.recentRuns.length})</summary>
          <div className={styles.tableWrap} style={{ marginTop: 8 }}>
            <table className={styles.table}>
              <thead>
                <tr><th>Account</th><th>Kind</th><th>Status</th><th>Started</th><th>Records</th><th>Requests</th><th>Error</th></tr>
              </thead>
              <tbody>
                {syncStatus.recentRuns.slice(0, 12).map(run => (
                  <tr key={run.id}>
                    <td>{run.accountName}<span className={styles.subtle}>{platformName(run.platform)}</span></td>
                    <td>{run.kind}</td>
                    <td><span className={badgeClass(run.status)}>{run.status}</span></td>
                    <td>{formatTime(run.startedAt)}</td>
                    <td className={styles.num}>{run.recordsFetched}/{run.snapshotsWritten}</td>
                    <td className={styles.num}>{run.httpRequests}</td>
                    <td>{run.errorCode ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
        </>
      )}
    </div>
  )
}

interface ProviderActionItem {
  providerKey: string
  platform: string
  label: string
  publishingStatus: string
  publishingConfigured: boolean
  publishingMissingEnv: string[]
  publishingConnectedAccounts: number
  analyticsStatus: string
  collectorStatus: string
  connectedAccounts: number
  accountsAvailable: number
  accountsMissingScope: number
  accountsNeedingReconnect: number
  missingScopes: string[]
  missingScopesByAccount: Array<{ accountId: string; accountName: string; missingScopes: string[]; status: string }>
  requiredApproval: string | null
  reconnectRequired: boolean
  availableMetrics: { accountLevel: string[]; postLevel: string[]; audience: string[] }
  historicalLimitations: string
  retention: string
  costs: string
  additionalCostsApply: boolean
  blockers: string[]
  nextAction: string
  verification: string
  docs: string[]
}

export function ProviderActionCenterPanel() {
  const [open, setOpen] = useState(false)
  const [providers, setProviders] = useState<ProviderActionItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    fetch('/api/analytics/provider-actions', { cache: 'no-store', signal: controller.signal })
      .then(async res => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (!res.ok) {
          setError(json.error || 'Could not load provider permission center.')
          return
        }
        setProviders(Array.isArray(json.providers) ? json.providers : [])
        setError(null)
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open])

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Provider permissions &amp; activation center</h2>
        <span className={styles.cardHint}>No provider secrets requested or shown · coordinate reconnects with account activation</span>
      </div>
      {!open && (
        <div className={styles.coverageNotes}>
          <p className={styles.footnote}>Consolidated publishing status, analytics status, missing scopes, approvals, reconnect requirements, metrics, retention limits, costs and exact next actions for all 12 providers. Loaded on demand.</p>
          <div>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => setOpen(true)}>
              Open provider permissions &amp; activation
            </button>
          </div>
        </div>
      )}
      {open && error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {open && loading && providers.length === 0 ? (
        <div className={styles.empty}>Loading provider activation status…</div>
      ) : open && (
        <div className={styles.providerActionGrid}>
          {providers.map(provider => (
            <div key={provider.providerKey} className={styles.providerActionCard}>
              <div className={styles.providerActionHead}>
                <strong>{provider.label}</strong>
                <span className={badgeClass(provider.analyticsStatus)}>{statusLabel(provider.analyticsStatus)}</span>
              </div>
              <div className={styles.providerActionMeta}>
                <span>Publishing: <strong>{statusLabel(provider.publishingStatus)}</strong> ({provider.publishingConnectedAccounts} connected)</span>
                <span>Collector: {statusLabel(provider.collectorStatus)} · Accounts: {provider.accountsAvailable}/{provider.connectedAccounts} analytics-ready</span>
                {provider.missingScopes.length > 0 && <span>Missing permissions: {provider.missingScopes.join(', ')}</span>}
                {provider.requiredApproval && <span>Approval: {provider.requiredApproval}</span>}
                <span>Reconnect required: {provider.reconnectRequired ? 'Yes — reconnect affected account(s) after scope/approval' : 'No'}</span>
                <span>Costs: {provider.costs}</span>
                <span>Historical limits: {provider.historicalLimitations}</span>
                <span>Retention: {provider.retention}</span>
              </div>
              <div className={styles.providerActionNext}>
                <strong>Next action:</strong> {provider.nextAction}
              </div>
              {provider.publishingMissingEnv.length > 0 && (
                <div className={styles.providerActionMeta}>Missing app configuration: {provider.publishingMissingEnv.join(', ')}</div>
              )}
              {provider.blockers.length > 0 && (
                <details className={styles.details}>
                  <summary>Blockers &amp; available metrics</summary>
                  <div className={styles.providerActionMeta}>
                    {provider.blockers.map(blocker => <span key={blocker}>• {blocker}</span>)}
                    <span>Account metrics: {provider.availableMetrics.accountLevel.join(' · ') || 'None verified'}</span>
                    <span>Post metrics: {provider.availableMetrics.postLevel.join(' · ') || 'None verified'}</span>
                    <span>Audience: {provider.availableMetrics.audience.join(' · ') || 'None verified'}</span>
                    {provider.docs.map(doc => <a key={doc} href={doc} target="_blank" rel="noopener noreferrer" className={styles.rowLink}>Official docs ↗</a>)}
                  </div>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
