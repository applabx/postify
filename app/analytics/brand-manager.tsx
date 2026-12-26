'use client'

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import styles from './analytics.module.css'

interface EffectiveBrand {
  id: string
  key: string
  name: string
  isActive: boolean
  accountCount: number
  openclawBrand: boolean
  source?: string
  persisted?: boolean
}

interface ManagedAccount {
  id: string
  platform: string
  accountType: string
  name: string
  handle: string | null
  externalId: string
  brandId: string | null
  effectiveBrandId: string | null
  effectiveBrandKey: string | null
  effectiveBrandName: string | null
  effectiveBrandSource: string | null
  isActive: boolean
  openclawBrandKeys: string[]
  assignmentLocked: boolean
}

function platformLabel(platform: string): string {
  return platform.charAt(0) + platform.slice(1).toLowerCase()
}

export default function BrandManager({ onChanged }: { onChanged: () => void }) {
  const [brands, setBrands] = useState<EffectiveBrand[]>([])
  const [accounts, setAccounts] = useState<ManagedAccount[]>([])
  const [unclassifiedCount, setUnclassifiedCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<'unclassified' | 'all'>('unclassified')
  const [platformFilter, setPlatformFilter] = useState('')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBrandId, setBulkBrandId] = useState('')
  const [bulkEvidence, setBulkEvidence] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/brands', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load brands.')
        return
      }
      setBrands(Array.isArray(json.effectiveBrands) ? json.effectiveBrands : (Array.isArray(json.brands) ? json.brands : []))
      setAccounts(Array.isArray(json.accounts) ? json.accounts : [])
      setUnclassifiedCount(Number(json.unclassifiedCount ?? 0))
      setError(null)
    } catch {
      setError('Could not load brands.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/brands', { cache: 'no-store', signal: controller.signal })
      .then(async res => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (!res.ok) {
          setError(json.error || 'Could not load brands.')
          return
        }
        setBrands(Array.isArray(json.effectiveBrands) ? json.effectiveBrands : (Array.isArray(json.brands) ? json.brands : []))
        setAccounts(Array.isArray(json.accounts) ? json.accounts : [])
        setUnclassifiedCount(Number(json.unclassifiedCount ?? 0))
        setError(null)
      })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load brands.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [])

  const assignableBrands = useMemo(() => brands.filter(brand => brand.persisted === true || (brand.source !== 'default' && brand.source !== 'openclaw')), [brands])

  const visibleAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter(account => {
      if (scope === 'unclassified' && account.effectiveBrandSource !== 'default') return false
      if (platformFilter && account.platform.toUpperCase() !== platformFilter) return false
      if (q && !(
        account.name.toLowerCase().includes(q) ||
        (account.handle ?? '').toLowerCase().includes(q) ||
        account.externalId.toLowerCase().includes(q)
      )) return false
      return true
    })
  }, [accounts, scope, platformFilter, search])

  const visibleIds = visibleAccounts.map(account => account.id)
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selected.has(id))

  const toggleAllVisible = () => {
    setSelected(prev => {
      const next = new Set(prev)
      if (allVisibleSelected) visibleIds.forEach(id => next.delete(id))
      else visibleIds.forEach(id => next.add(id))
      return next
    })
  }

  const toggleAccount = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const createBrand = useCallback(async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/brands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not create brand.')
        return
      }
      setName('')
      setMessage(`Created verified brand “${json.brand?.name ?? trimmed}”. Assign accounts only after ownership is verified.`)
      await load()
      onChanged()
    } catch {
      setError('Could not create brand.')
    } finally {
      setBusy(false)
    }
  }, [load, name, onChanged])

  const deleteBrand = useCallback(async (brand: EffectiveBrand) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brand.id)}`, { method: 'DELETE' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not delete brand.')
        return
      }
      setMessage(`Deleted brand “${brand.name}”. Accounts moved to Unclassified.`)
      await load()
      onChanged()
    } catch {
      setError('Could not delete brand.')
    } finally {
      setBusy(false)
    }
  }, [load, onChanged])

  const bulkAssign = useCallback(async () => {
    if (selected.size === 0) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/brands/assign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountIds: [...selected],
          brandId: bulkBrandId || null,
          identityVerified: true,
          verificationEvidence: bulkEvidence.trim(),
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not assign selected accounts.')
        return
      }
      const updated = Array.isArray(json.updatedAccounts) ? json.updatedAccounts.length : 0
      const skipped = Array.isArray(json.skipped) ? json.skipped : []
      const targetLabel = json.brand?.name ?? 'Unclassified'
      const skippedNote = skipped.length > 0
        ? ` Skipped ${skipped.length}: ${skipped.slice(0, 3).map((item: { reason?: string; code?: string }) => item.reason ?? item.code ?? 'skipped').join('; ')}`
        : ''
      setMessage(`Updated ${updated} account${updated === 1 ? '' : 's'} to ${targetLabel}. Publishing destinations unchanged; analytics caches invalidated.${skippedNote}`)
      setSelected(new Set())
      setBulkEvidence('')
      await load()
      onChanged()
    } catch {
      setError('Could not assign selected accounts.')
    } finally {
      setBusy(false)
    }
  }, [bulkBrandId, bulkEvidence, load, onChanged, selected])

  const platforms = useMemo(() => [...new Set(accounts.map(account => account.platform))].sort(), [accounts])

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Brands, verified mapping &amp; Unclassified accounts</h2>
        <span className={styles.cardHint}>Analytics grouping only · publishing destinations, credentials and OpenClaw authorization mappings stay unchanged</span>
      </div>
      <div className={styles.brandMappingNote}>
        Brand ownership is never inferred from account names. Verified OpenClaw mappings are locked; create a verified brand only when ownership is confirmed, then assign accounts below. Unclassified is not a business brand.
      </div>
      <form className={styles.brandForm} onSubmit={createBrand}>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Create verified brand</span>
          <input
            className={styles.input}
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder="Brand name (ownership must be verified)"
            maxLength={80}
            aria-label="New brand name"
          />
        </label>
        <button className={`${styles.button} ${styles.buttonPrimary}`} type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Saving…' : 'Create brand'}
        </button>
      </form>
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}
      {loading && brands.length === 0 && accounts.length === 0 ? (
        <div className={styles.empty}>Loading brands…</div>
      ) : (
        <>
          <div className={styles.brandSummaryGrid}>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>Verified / persisted brands</div>
              <div className={styles.metricTileValue}>{brands.filter(brand => brand.source !== 'default').length}</div>
              <span className={styles.subtle}>Includes OpenClaw allowlist groups</span>
            </div>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>OpenClaw-locked accounts</div>
              <div className={styles.metricTileValue}>{accounts.filter(account => account.assignmentLocked).length}</div>
              <span className={styles.subtle}>Cannot be moved to another brand key</span>
            </div>
            <div className={styles.metricTile}>
              <div className={styles.metricTileLabel}>Unclassified accounts</div>
              <div className={styles.metricTileValue}>{unclassifiedCount}</div>
              <span className={styles.subtle}>Not treated as a business brand · review needed</span>
            </div>
          </div>
          {brands.length > 0 && (
            <div className={styles.tableWrap} style={{ marginTop: 10 }}>
              <table className={styles.table}>
                <thead>
                  <tr><th>Brand</th><th>Key</th><th>Source</th><th className={styles.num}>Accounts</th><th>Status</th><th /></tr>
                </thead>
                <tbody>
                  {brands.map(brand => (
                    <tr key={brand.id}>
                      <td>{brand.name}</td>
                      <td><code>{brand.key}</code></td>
                      <td>{brand.source === 'openclaw' ? 'OpenClaw allowlist' : brand.source === 'default' ? 'Unclassified' : 'Persisted'}</td>
                      <td className={styles.num}>{brand.accountCount}</td>
                      <td>
                        {brand.openclawBrand && <span className={`${styles.badge} ${styles.badgeAccent}`}>OpenClaw locked</span>}
                        {!brand.isActive && <span className={`${styles.badge} ${styles.badgeWarn}`}>Inactive</span>}
                      </td>
                      <td>
                        {brand.persisted !== false && brand.source !== 'openclaw' && brand.source !== 'default' && (
                          <button className={styles.button} type="button" onClick={() => void deleteBrand(brand)} disabled={busy} title={brand.openclawBrand ? 'OpenClaw-mapped brands cannot be deleted' : 'Delete brand'}>Delete</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className={styles.mappingSectionHead}>
            <div>
              <strong>Mapping review interface</strong>
              <span className={styles.subtle}>Review unclassified accounts, select multiple accounts and assign them to a verified brand. OpenClaw-locked accounts are protected server-side.</span>
            </div>
            <div className={styles.presets}>
              <button type="button" className={`${styles.presetButton} ${scope === 'unclassified' ? styles.presetButtonActive : ''}`} onClick={() => { setScope('unclassified'); setSelected(new Set()) }}>
                Unclassified accounts ({unclassifiedCount})
              </button>
              <button type="button" className={`${styles.presetButton} ${scope === 'all' ? styles.presetButtonActive : ''}`} onClick={() => { setScope('all'); setSelected(new Set()) }}>
                All connected ({accounts.length})
              </button>
            </div>
          </div>
          <div className={styles.toolbar} style={{ marginTop: 8, marginBottom: 8 }}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Platform</span>
              <select className={styles.select} value={platformFilter} onChange={event => { setPlatformFilter(event.target.value); setSelected(new Set()) }} aria-label="Mapping platform filter">
                <option value="">All platforms</option>
                {platforms.map(platform => <option key={platform} value={platform}>{platformLabel(platform)}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup} style={{ flex: '1 1 200px' }}>
              <span className={styles.filterLabel}>Search accounts</span>
              <input className={styles.input} value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, handle or provider id" aria-label="Search mapping accounts" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Assign selected to</span>
              <select className={styles.select} value={bulkBrandId} onChange={event => setBulkBrandId(event.target.value)} aria-label="Bulk brand target">
                <option value="">Unclassified</option>
                {assignableBrands.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
              </select>
            </label>
            <label className={styles.filterGroup} style={{ flex: '1 1 220px' }}>
              <span className={styles.filterLabel}>Verification evidence (required for assignment)</span>
              <input className={styles.input} value={bulkEvidence} maxLength={500} onChange={event => setBulkEvidence(event.target.value)} placeholder="How was account identity verified?" aria-label="Bulk assignment verification evidence" />
            </label>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" disabled={busy || selected.size === 0 || bulkEvidence.trim().length < 8} title={selected.size > 0 && bulkEvidence.trim().length < 8 ? 'Provide identity verification evidence before assigning accounts' : undefined} onClick={() => void bulkAssign()}>
              {busy ? 'Assigning…' : `Assign selected (${selected.size})`}
            </button>
            <button className={styles.button} type="button" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>Clear</button>
          </div>
          {visibleAccounts.length === 0 ? (
            <div className={styles.empty}>{scope === 'unclassified' ? 'No unclassified connected accounts in this scope.' : 'No connected accounts match this scope.'}</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th><input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} aria-label="Select all visible accounts" /></th>
                    <th>Account</th>
                    <th>Platform</th>
                    <th>Effective analytics brand</th>
                    <th>OpenClaw mapping / lock</th>
                    <th>Explicit assignment</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleAccounts.map(account => (
                    <tr key={account.id}>
                      <td><input type="checkbox" checked={selected.has(account.id)} onChange={() => toggleAccount(account.id)} aria-label={`Select ${account.name}`} /></td>
                      <td>
                        {account.name}
                        <span className={styles.subtle}>{account.handle ? `@${account.handle.replace(/^@/, '')}` : account.externalId}</span>
                      </td>
                      <td>{platformLabel(account.platform)}<span className={styles.subtle}>{account.accountType}</span></td>
                      <td>
                        <span className={`${styles.badge} ${account.effectiveBrandSource === 'default' ? styles.badgeWarn : account.effectiveBrandSource === 'openclaw' ? styles.badgeAccent : styles.badgeGood}`}>
                          {account.effectiveBrandName ?? 'Unclassified'}
                        </span>
                      </td>
                      <td>
                        {account.openclawBrandKeys.length > 0
                          ? <span className={`${styles.badge} ${styles.badgeAccent}`}>{account.openclawBrandKeys.join(', ')} · locked</span>
                          : <span className={styles.subtle}>—</span>}
                      </td>
                      <td>{account.brandId ? <code>{account.brandId}</code> : <span className={styles.subtle}>None (effective from configuration)</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
