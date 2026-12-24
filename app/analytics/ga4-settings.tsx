'use client'

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { PLATFORMS } from '@/lib/platforms'
import styles from './analytics.module.css'

interface AuthStatus {
  configured: boolean
  mode: string
  credentialSource: string | null
  blockers: Array<{ code: string; message: string }>
  oauthConnectAvailable: boolean
  oauthClientConfigured: boolean
  serviceAccountConfigured: boolean
  refreshTokenEnvConfigured: boolean
  connectionStored: boolean
  connectionStatus: string | null
  redirectUri: string | null
  quotaNotes: string[]
  ownerAction: string
  notes: string[]
}

interface AvailableEvent { eventName: string; custom?: boolean; countingMethod?: string | null }
interface ConversionMapping { eventName: string; objectiveLabel: string | null; isEnabled: boolean }
interface WebsiteRecord {
  id: string
  brandId: string | null
  brandKey: string
  brandName: string
  name: string
  domain: string
  canonicalHostname: string
  ga4PropertyId: string | null
  ga4PropertyName: string | null
  ga4AccountName: string | null
  reportingTimezone: string
  reportingCurrency: string
  connectionStatus: string
  availableConversionEvents: AvailableEvent[]
  conversionEvents: ConversionMapping[]
  permissionBlockers: Array<{ code: string; message: string }>
  lastSuccessfulSyncAt: string | null
  lastAttemptAt: string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  syncState: { backfillStatus: string; lastSuccessAt: string | null; lastErrorCode: string | null } | null
  propertyVerifiedHostnames: string[]
}
interface BrandOption { id: string; key: string; name: string; source: string; accountCount?: number }
interface PropertyOption { propertyId: string; propertyName: string; accountName: string | null }
interface SyncRun {
  id: string
  websiteName: string
  kind: string
  status: string
  startedAt: string
  windowStart: string | null
  windowEnd: string | null
  recordsFetched: number
  rowsWritten: number
  httpRequests: number
  errorCode: string | null
  errorMessage: string | null
  warnings: Array<{ code: string; message: string }>
}
interface AccountOption { id: string; name: string; platform: string }

const OBJECTIVES = [
  'employer_enquiry', 'candidate_registration', 'job_application', 'agency_enquiry',
  'contact_form_submission', 'property_enquiry', 'purchase', 'other',
]

function formatTime(value: string | null | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UTC'
}

function statusBadgeClass(status: string): string {
  if (status === 'connected' || status === 'SUCCESS' || status === 'COMPLETED') return `${styles.badge} ${styles.badgeGood}`
  if (status === 'PARTIAL' || status === 'needs_validation' || status === 'needs_hostname_confirmation' || status === 'needs_authorization' || status === 'IN_PROGRESS') return `${styles.badge} ${styles.badgeWarn}`
  if (status === 'error' || status === 'FAILED') return `${styles.badge} ${styles.badgeBad}`
  return `${styles.badge} ${styles.badgeMuted}`
}

function defaultBackfillRange(): { from: string; to: string } {
  const now = new Date()
  const toDate = new Date(now.getTime() - 86_400_000)
  const fromDate = new Date(toDate.getTime() - 89 * 86_400_000)
  return { from: fromDate.toISOString().slice(0, 10), to: toDate.toISOString().slice(0, 10) }
}

function emptyWebsiteForm(brands: BrandOption[]) {
  return {
    id: null as string | null,
    brandId: brands[0]?.id ?? '',
    name: '',
    domain: '',
    canonicalHostname: '',
    ga4PropertyId: '',
    reportingTimezone: 'UTC',
    reportingCurrency: 'USD',
  }
}

export function Ga4WebsiteSettingsPanel() {
  const [websites, setWebsites] = useState<WebsiteRecord[]>([])
  const [auth, setAuth] = useState<AuthStatus | null>(null)
  const [brands, setBrands] = useState<BrandOption[]>([])
  const [properties, setProperties] = useState<PropertyOption[]>([])
  const [propertiesMessage, setPropertiesMessage] = useState<string | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [form, setForm] = useState(() => emptyWebsiteForm([]))
  const [showForm, setShowForm] = useState(false)
  const [syncRuns, setSyncRuns] = useState<SyncRun[]>([])
  const [conversionDraft, setConversionDraft] = useState<Record<string, Record<string, { enabled: boolean; objective: string }>>>({})
  const [backfillRange] = useState(() => defaultBackfillRange())

  const load = useCallback(async () => {
    try {
      const [websitesRes, brandsRes, syncRes] = await Promise.all([
        fetch('/api/websites', { cache: 'no-store' }),
        fetch('/api/brands', { cache: 'no-store' }),
        fetch('/api/analytics/ga4/sync', { cache: 'no-store' }).catch(() => null),
      ])
      const websitesJson = await websitesRes.json()
      if (!websitesRes.ok) {
        setError(websitesJson.error || 'Could not load websites.')
        return
      }
      const sites = Array.isArray(websitesJson.websites) ? websitesJson.websites as WebsiteRecord[] : []
      setWebsites(sites)
      setAuth(websitesJson.auth as AuthStatus)
      setError(null)
      const draft: Record<string, Record<string, { enabled: boolean; objective: string }>> = {}
      for (const site of sites) {
        const map: Record<string, { enabled: boolean; objective: string }> = {}
        for (const event of site.availableConversionEvents ?? []) {
          const mapping = (site.conversionEvents ?? []).find(item => item.eventName === event.eventName)
          map[event.eventName] = { enabled: mapping?.isEnabled === true, objective: mapping?.objectiveLabel ?? '' }
        }
        draft[site.id] = map
      }
      setConversionDraft(draft)
      if (brandsRes.ok) {
        const brandsJson = await brandsRes.json()
        const effective = Array.isArray(brandsJson.effectiveBrands) ? brandsJson.effectiveBrands : []
        const options: BrandOption[] = effective
          .filter((brand: BrandOption & { source?: string }) => brand.source !== 'default')
          .map((brand: BrandOption & { source?: string }) => ({
            id: brand.id, key: brand.key, name: brand.name, source: brand.source ?? 'explicit', accountCount: brand.accountCount,
          }))
        setBrands(options)
        setForm(current => current.id ? current : emptyWebsiteForm(options))
      }
      if (syncRes?.ok) {
        const syncJson = await syncRes.json()
        setSyncRuns(Array.isArray(syncJson.recentRuns) ? syncJson.recentRuns.slice(0, 8) : [])
      }
    } catch {
      setError('Could not load GA4 and website settings.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const discoverProperties = async () => {
    setDiscovering(true)
    setPropertiesMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/analytics/ga4/properties', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not discover GA4 properties.')
        return
      }
      if (!json.configured) {
        setProperties([])
        setPropertiesMessage(json.auth?.ownerAction || 'GA4 authorization is not configured.')
        if (json.auth) setAuth(json.auth as AuthStatus)
        return
      }
      setProperties(Array.isArray(json.properties) ? json.properties : [])
      setPropertiesMessage(`${Array.isArray(json.properties) ? json.properties.length : 0} GA4 property(ies) discovered.`)
    } catch {
      setError('Could not discover GA4 properties.')
    } finally {
      setDiscovering(false)
    }
  }

  const disconnectGa4 = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/analytics/ga4/connection', { method: 'DELETE' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not disconnect GA4.')
        return
      }
      setMessage('Stored GA4 OAuth connection removed.')
      await load()
    } catch {
      setError('Could not disconnect GA4.')
    } finally {
      setBusy(false)
    }
  }

  const saveWebsite = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const payload = {
        brandId: form.brandId || null,
        name: form.name.trim(),
        domain: form.domain.trim(),
        canonicalHostname: form.canonicalHostname.trim() || form.domain.trim(),
        ga4PropertyId: form.ga4PropertyId.trim() || null,
        reportingTimezone: form.reportingTimezone.trim() || 'UTC',
        reportingCurrency: form.reportingCurrency.trim() || 'USD',
      }
      const res = await fetch(form.id ? `/api/websites/${encodeURIComponent(form.id)}` : '/api/websites', {
        method: form.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not save website.')
        return
      }
      setMessage(form.id ? 'Website mapping updated. Re-validate the GA4 property if hostname or property changed.' : 'Website mapping created. Validate the GA4 property identity next.')
      setShowForm(false)
      setForm(emptyWebsiteForm(brands))
      await load()
    } catch {
      setError('Could not save website.')
    } finally {
      setBusy(false)
    }
  }

  const deleteWebsite = async (site: WebsiteRecord) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch(`/api/websites/${encodeURIComponent(site.id)}`, { method: 'DELETE' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not delete website.')
        return
      }
      setMessage(`Deleted website mapping “${site.name}”.`)
      await load()
    } catch {
      setError('Could not delete website.')
    } finally {
      setBusy(false)
    }
  }

  const validateWebsite = async (site: WebsiteRecord) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch(`/api/websites/${encodeURIComponent(site.id)}/validate`, { method: 'POST' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not validate GA4 property.')
        return
      }
      const keyEvents = Array.isArray(json.validation?.keyEvents) ? json.validation.keyEvents.length : 0
      setMessage(`Validated GA4 property ${json.validation?.propertyId ?? site.ga4PropertyId}: ${keyEvents} existing key event(s), streams ${(json.validation?.propertyVerifiedHostnames ?? []).join(', ') || 'none'}. Read-only; GA4 was not modified.`)
      await load()
    } catch {
      setError('Could not validate GA4 property.')
    } finally {
      setBusy(false)
    }
  }

  const queueSync = async (site: WebsiteRecord, mode: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL') => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const payload: Record<string, unknown> = { websiteId: site.id, mode }
      if (mode === 'BACKFILL') {
        payload.from = backfillRange.from
        payload.to = backfillRange.to
      }
      const res = await fetch('/api/analytics/ga4/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not queue GA4 sync.')
        return
      }
      setMessage(mode === 'BACKFILL'
        ? `Queued resumable GA4 backfill for ${site.name} (${backfillRange.from} → ${backfillRange.to}).`
        : `Queued GA4 ${mode.toLowerCase()} sync for ${site.name}.`)
      setTimeout(() => { void load() }, 2000)
    } catch {
      setError('Could not queue GA4 sync.')
    } finally {
      setBusy(false)
    }
  }

  const cancelBackfill = async (site: WebsiteRecord) => {
    setBusy(true)
    try {
      const res = await fetch('/api/analytics/ga4/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ websiteId: site.id, action: 'cancel' }),
      })
      const json = await res.json()
      if (!res.ok) setError(json.error || 'Could not cancel backfill.')
      else setMessage(`Backfill cancellation requested for ${site.name}.`)
      await load()
    } catch {
      setError('Could not cancel backfill.')
    } finally {
      setBusy(false)
    }
  }

  const saveConversions = async (site: WebsiteRecord) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const draft = conversionDraft[site.id] ?? {}
      const conversionEvents = Object.entries(draft)
        .filter(([, value]) => value.enabled)
        .map(([eventName, value]) => ({
          eventName,
          objectiveLabel: value.objective || null,
          isEnabled: true,
        }))
      const res = await fetch(`/api/websites/${encodeURIComponent(site.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversionEvents }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not save conversion event mappings.')
        return
      }
      setMessage(`Saved ${conversionEvents.length} configured conversion event mapping(s) for ${site.name}. No GA4 key events were created or modified.`)
      await load()
    } catch {
      setError('Could not save conversion event mappings.')
    } finally {
      setBusy(false)
    }
  }

  const editWebsite = (site: WebsiteRecord) => {
    setForm({
      id: site.id,
      brandId: site.brandId ?? brands.find(brand => brand.key === site.brandKey)?.id ?? '',
      name: site.name,
      domain: site.domain,
      canonicalHostname: site.canonicalHostname,
      ga4PropertyId: site.ga4PropertyId ?? '',
      reportingTimezone: site.reportingTimezone,
      reportingCurrency: site.reportingCurrency,
    })
    setShowForm(true)
  }

  const hasWebsites = websites.length > 0

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>GA4 &amp; website registry</h2>
          <span className={styles.cardHint}>Read-only GA4 integration · multi-brand websites · existing GA4 key events only · no paid Google services</span>
        </div>
        <div className={styles.cardHeadActions}>
          <button className={styles.button} type="button" onClick={() => void load()} disabled={loading || busy}>Refresh</button>
          <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => { setForm(emptyWebsiteForm(brands)); setShowForm(true) }} disabled={brands.length === 0}>
            Add website
          </button>
        </div>
      </div>

      {loading && !auth && <div className={styles.empty}>Loading GA4 &amp; website settings…</div>}
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}

      {auth && (
        <div className={styles.brandMappingNote}>
          <div className={styles.freshnessChips} style={{ marginBottom: 6 }}>
            <span className={`${styles.chip} ${auth.configured ? styles.chipGood : styles.chipWarn}`}>
              GA4 authorization: {auth.configured ? `configured (${auth.mode.replace(/_/g, ' ')})` : 'permission-blocked / not configured'}
            </span>
            <span className={styles.chip}>Source: {auth.credentialSource ?? 'none'}</span>
            <span className={styles.chip}>Websites: {websites.length}</span>
            {auth.connectionStatus && <span className={styles.chip}>OAuth connection: {auth.connectionStatus}</span>}
          </div>
          <div style={{ fontSize: 11.5, lineHeight: 1.5 }}>{auth.ownerAction}</div>
          {auth.blockers.length > 0 && (
            <ul className={styles.detailNotes} style={{ marginTop: 6 }}>
              {auth.blockers.map(blocker => <li key={blocker.code}>{blocker.message}</li>)}
            </ul>
          )}
          <div className={styles.headerActions} style={{ marginTop: 8 }}>
            {auth.oauthConnectAvailable && (
              <a className={`${styles.button} ${styles.buttonPrimary}`} href="/api/oauth/ga4/start">Connect GA4 (read-only)</a>
            )}
            {auth.connectionStored && (
              <button className={styles.button} type="button" onClick={() => void disconnectGa4()} disabled={busy}>Disconnect stored GA4</button>
            )}
            <button className={styles.button} type="button" onClick={() => void discoverProperties()} disabled={discovering || !auth.configured}>
              {discovering ? 'Discovering…' : 'Discover properties'}
            </button>
          </div>
          {!auth.oauthConnectAvailable && (
            <div className={styles.subtle} style={{ marginTop: 6 }}>
              OAuth connect requires Google client credentials in server env (GOOGLE_CLIENT_ID/SECRET or GA4_CLIENT_ID/SECRET). Alternatively configure GA4_SERVICE_ACCOUNT_JSON or GA4_REFRESH_TOKEN read-only credentials. Redirect URI: {auth.redirectUri || '—'}
            </div>
          )}
          {propertiesMessage && <div className={styles.subtle} style={{ marginTop: 6 }}>{propertiesMessage}</div>}
          {properties.length > 0 && (
            <div className={styles.tableWrap} style={{ marginTop: 8 }}>
              <table className={styles.table}>
                <thead><tr><th>GA4 property</th><th>Account</th><th>Property ID</th><th /></tr></thead>
                <tbody>
                  {properties.map(property => (
                    <tr key={property.propertyId}>
                      <td>{property.propertyName}</td>
                      <td>{property.accountName ?? '—'}</td>
                      <td><code>{property.propertyId}</code></td>
                      <td>
                        <button className={styles.button} type="button" onClick={() => { setForm(current => ({ ...current, ga4PropertyId: property.propertyId })); setShowForm(true) }}>Use in website form</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <details style={{ marginTop: 8 }}>
            <summary className={styles.cardHint}>Quota &amp; permission notes</summary>
            <ul className={styles.detailNotes} style={{ marginTop: 6 }}>
              {auth.quotaNotes.map(note => <li key={note}>{note}</li>)}
              {auth.notes.map(note => <li key={note}>{note}</li>)}
            </ul>
          </details>
        </div>
      )}

      {showForm && (
        <form className={styles.card} onSubmit={saveWebsite} style={{ marginBottom: 10 }}>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>{form.id ? 'Edit website mapping' : 'Add website mapping'}</h3>
            <span className={styles.cardHint}>Only create websites with owner-confirmed brand/domain ownership. One GA4 property per website prevents double counting.</span>
          </div>
          <div className={styles.toolbar} style={{ marginBottom: 8 }}>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Brand</span>
              <select className={styles.select} value={form.brandId} onChange={event => setForm({ ...form, brandId: event.target.value })} aria-label="Website brand">
                <option value="">Select verified brand</option>
                {brands.map(brand => <option key={brand.id} value={brand.id}>{brand.name} ({brand.key})</option>)}
              </select>
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Website name</span>
              <input className={styles.input} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Website name" maxLength={120} aria-label="Website name" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Domain</span>
              <input className={styles.input} value={form.domain} onChange={event => setForm({ ...form, domain: event.target.value })} placeholder="example.com" aria-label="Website domain" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Canonical hostname</span>
              <input className={styles.input} value={form.canonicalHostname} onChange={event => setForm({ ...form, canonicalHostname: event.target.value })} placeholder="www.example.com (defaults to domain)" aria-label="Canonical hostname" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>GA4 property ID</span>
              <input className={styles.input} value={form.ga4PropertyId} onChange={event => setForm({ ...form, ga4PropertyId: event.target.value })} placeholder="properties/123456789" aria-label="GA4 property ID" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Timezone</span>
              <input className={styles.input} value={form.reportingTimezone} onChange={event => setForm({ ...form, reportingTimezone: event.target.value })} placeholder="UTC" aria-label="Reporting timezone" />
            </label>
            <label className={styles.filterGroup}>
              <span className={styles.filterLabel}>Currency</span>
              <input className={styles.input} value={form.reportingCurrency} onChange={event => setForm({ ...form, reportingCurrency: event.target.value })} placeholder="USD" maxLength={3} aria-label="Reporting currency" />
            </label>
          </div>
          <div className={styles.headerActions}>
            <button className={`${styles.button} ${styles.buttonPrimary}`} type="submit" disabled={busy || !form.name.trim() || !form.domain.trim() || !form.brandId}>
              {busy ? 'Saving…' : form.id ? 'Save changes' : 'Create website'}
            </button>
            <button className={styles.button} type="button" onClick={() => setShowForm(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {!loading && !hasWebsites && (
        <div className={styles.empty}>
          <div className={styles.emptyTitle}>No websites registered yet</div>
          Websites are never created from domain names or inferred ownership. Create a verified brand first if needed, then add a website, map a GA4 property, validate it and select existing conversion key events.
        </div>
      )}

      {hasWebsites && (
        <div className={styles.websiteList}>
          {websites.map(site => (
            <div key={site.id} className={styles.brandCard}>
              <div className={styles.brandCardHead}>
                <div>
                  <strong>{site.name}</strong>
                  <span className={styles.subtle}>{site.domain} · {site.canonicalHostname} · brand {site.brandName} ({site.brandKey})</span>
                </div>
                <div className={styles.headerActions}>
                  <span className={statusBadgeClass(site.connectionStatus)}>{site.connectionStatus.replace(/_/g, ' ')}</span>
                </div>
              </div>
              <div className={styles.brandCardMetrics}>
                <div><span className={styles.filterLabel}>GA4 property</span><strong style={{ fontSize: 12 }}>{site.ga4PropertyId ?? 'Not mapped'}</strong><span className={styles.subtle}>{site.ga4PropertyName ?? '—'}</span></div>
                <div><span className={styles.filterLabel}>Timezone / currency</span><strong style={{ fontSize: 12 }}>{site.reportingTimezone} · {site.reportingCurrency}</strong><span className={styles.subtle}>From validated GA4 property</span></div>
                <div><span className={styles.filterLabel}>Last successful sync</span><strong style={{ fontSize: 12 }}>{formatTime(site.lastSuccessfulSyncAt)}</strong><span className={styles.subtle}>{site.syncState?.backfillStatus ? `Backfill: ${site.syncState.backfillStatus}` : 'No backfill'}</span></div>
                <div><span className={styles.filterLabel}>Existing key events</span><strong style={{ fontSize: 12 }}>{site.availableConversionEvents.length}</strong><span className={styles.subtle}>{site.conversionEvents.length} configured</span></div>
              </div>
              {site.permissionBlockers.length > 0 && (
                <div className={styles.managerAlert} style={{ marginTop: 8 }}>
                  {site.permissionBlockers.map(blocker => `${blocker.code}: ${blocker.message}`).join(' · ')}
                </div>
              )}
              {site.lastErrorMessage && <div className={styles.subtle} style={{ marginTop: 6 }}>Last error ({site.lastErrorCode}): {site.lastErrorMessage}</div>}
              <div className={styles.headerActions} style={{ marginTop: 8 }}>
                <button className={styles.button} type="button" onClick={() => void validateWebsite(site)} disabled={busy || !site.ga4PropertyId}>Validate property</button>
                <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => void queueSync(site, 'INCREMENTAL')} disabled={busy || site.connectionStatus !== 'connected'}>Sync now</button>
                <button className={styles.button} type="button" onClick={() => void queueSync(site, 'BACKFILL')} disabled={busy || site.connectionStatus !== 'connected'}>Backfill {backfillRange.from} → {backfillRange.to}</button>
                {['IN_PROGRESS', 'FAILED', 'PARTIAL'].includes(site.syncState?.backfillStatus ?? '') && (
                  <button className={styles.button} type="button" onClick={() => void cancelBackfill(site)} disabled={busy}>Cancel backfill</button>
                )}
                <button className={styles.button} type="button" onClick={() => editWebsite(site)} disabled={busy}>Edit</button>
                <button className={styles.button} type="button" onClick={() => void deleteWebsite(site)} disabled={busy}>Delete</button>
              </div>
              {site.availableConversionEvents.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div className={styles.filterLabel}>Configured conversion event mappings (existing GA4 key events only)</div>
                  <div className={styles.tableWrap} style={{ marginTop: 5 }}>
                    <table className={styles.table}>
                      <thead><tr><th>Use</th><th>GA4 key event</th><th>Business objective label</th></tr></thead>
                      <tbody>
                        {site.availableConversionEvents.slice(0, 30).map(event => {
                          const current = conversionDraft[site.id]?.[event.eventName] ?? { enabled: false, objective: '' }
                          return (
                            <tr key={event.eventName}>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={current.enabled}
                                  onChange={change => setConversionDraft(prev => ({
                                    ...prev,
                                    [site.id]: {
                                      ...(prev[site.id] ?? {}),
                                      [event.eventName]: { ...current, enabled: change.target.checked },
                                    },
                                  }))}
                                  aria-label={`Use conversion event ${event.eventName}`}
                                />
                              </td>
                              <td><code>{event.eventName}</code>{event.custom === false && <span className={styles.subtle}>default GA4 event</span>}</td>
                              <td>
                                <select
                                  className={styles.select}
                                  value={current.objective}
                                  onChange={change => setConversionDraft(prev => ({
                                    ...prev,
                                    [site.id]: {
                                      ...(prev[site.id] ?? {}),
                                      [event.eventName]: { ...current, objective: change.target.value },
                                    },
                                  }))}
                                  aria-label={`Objective for ${event.eventName}`}
                                >
                                  <option value="">No objective label</option>
                                  {OBJECTIVES.map(objective => <option key={objective} value={objective}>{objective.replace(/_/g, ' ')}</option>)}
                                </select>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  <button className={styles.button} type="button" style={{ marginTop: 6 }} onClick={() => void saveConversions(site)} disabled={busy}>Save conversion mappings</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {syncRuns.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className={styles.filterLabel}>Recent GA4 sync runs</div>
          <div className={styles.tableWrap} style={{ marginTop: 5 }}>
            <table className={styles.table}>
              <thead><tr><th>Website</th><th>Kind</th><th>Status</th><th>Window</th><th className={styles.num}>Rows</th><th className={styles.num}>HTTP</th><th>Started</th><th>Diagnostics</th></tr></thead>
              <tbody>
                {syncRuns.map(run => (
                  <tr key={run.id}>
                    <td>{run.websiteName}</td>
                    <td>{run.kind}</td>
                    <td><span className={statusBadgeClass(run.status)}>{run.status}</span></td>
                    <td>{run.windowStart ?? '—'} → {run.windowEnd ?? '—'}</td>
                    <td className={styles.num}>{run.recordsFetched}/{run.rowsWritten}</td>
                    <td className={styles.num}>{run.httpRequests}</td>
                    <td>{formatTime(run.startedAt)}</td>
                    <td>{run.errorCode ? `${run.errorCode}: ${run.errorMessage ?? ''}` : run.warnings.slice(0, 2).map(w => w.code).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

interface UtmConfigView {
  brandKey: string
  enabled: boolean
  mediumOrganic: string
  mediumPaid: string
  campaignDefault: string | null
  includeTerm: boolean
  updatedAt: string | null
  note: string
}
interface UtmPreviewView {
  originalUrl: string
  taggedUrl: string
  canonicalUrl: string
  canonicalKey: string
  params: { source: string; medium: string; campaign: string; content?: string | null; term?: string | null }
  deterministic: { contentToken: string }
  warnings: string[]
  autoInsertionEnabled: boolean
  note: string
}

export function UtmSettingsPanel() {
  const [brands, setBrands] = useState<BrandOption[]>([])
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [brandKey, setBrandKey] = useState('')
  const [config, setConfig] = useState<UtmConfigView | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [mediumOrganic, setMediumOrganic] = useState('organic_social')
  const [mediumPaid, setMediumPaid] = useState('paid_social')
  const [campaignDefault, setCampaignDefault] = useState('')
  const [includeTerm, setIncludeTerm] = useState(false)
  const [url, setUrl] = useState('')
  const [platform, setPlatform] = useState('LINKEDIN')
  const [accountId, setAccountId] = useState('')
  const [contentRef, setContentRef] = useState('')
  const [campaign, setCampaign] = useState('')
  const [paid, setPaid] = useState(false)
  const [term, setTerm] = useState('')
  const [preview, setPreview] = useState<UtmPreviewView | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedLinks, setSavedLinks] = useState<Array<{ id: string; utmContent: string; taggedUrl: string; createdAt: string }>>([])

  const loadConfig = useCallback(async (key: string) => {
    try {
      const res = await fetch(`/api/analytics/utm/config?brandKey=${encodeURIComponent(key)}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not load UTM config.')
        return
      }
      setConfig(json.config as UtmConfigView)
      setEnabled(json.config.enabled === true)
      setMediumOrganic(json.config.mediumOrganic || 'organic_social')
      setMediumPaid(json.config.mediumPaid || 'paid_social')
      setCampaignDefault(json.config.campaignDefault || '')
      setIncludeTerm(json.config.includeTerm === true)
      if (Array.isArray(json.brands)) {
        setBrands(json.brands.map((brand: BrandOption) => ({ ...brand, source: brand.source ?? 'explicit' })))
      }
    } catch {
      setError('Could not load UTM config.')
    }
  }, [])

  useEffect(() => {
    void loadConfig('')
    fetch('/api/analytics/account-options', { cache: 'no-store' })
      .then(async res => res.ok ? res.json() : { accounts: [] })
      .then(json => setAccounts(Array.isArray(json.accounts) ? json.accounts : []))
      .catch(() => {})
    fetch('/api/analytics/utm/links', { cache: 'no-store' })
      .then(async res => res.ok ? res.json() : { links: [] })
      .then(json => setSavedLinks(Array.isArray(json.links) ? json.links.slice(0, 5) : []))
      .catch(() => {})
  }, [loadConfig])

  const saveConfig = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/analytics/utm/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brandKey,
          enabled,
          mediumOrganic,
          mediumPaid,
          campaignDefault: campaignDefault.trim() || null,
          includeTerm,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not save UTM config.')
        return
      }
      setConfig(json.config as UtmConfigView)
      setMessage('UTM configuration saved. Automatic insertion remains opt-in and is not applied to existing publishing flows or historical posts.')
    } catch {
      setError('Could not save UTM config.')
    } finally {
      setBusy(false)
    }
  }

  const runPreview = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/analytics/utm/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          brandKey,
          platform,
          accountId: accountId || null,
          contentRef: contentRef || null,
          campaign: campaign || null,
          paid,
          term: term || null,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not generate preview.')
        return
      }
      setPreview(json.preview as UtmPreviewView)
    } catch {
      setError('Could not generate preview.')
    } finally {
      setBusy(false)
    }
  }

  const saveTrackedLink = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/analytics/utm/links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          brandKey,
          platform,
          accountId: accountId || null,
          contentRef: contentRef || null,
          campaign: campaign || null,
          paid,
          term: term || null,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Could not save tracked link.')
        return
      }
      setPreview(json.preview as UtmPreviewView)
      setSavedLinks(prev => [json.link, ...prev].slice(0, 5))
      setMessage('Saved tracked UTM link for future publications. Historical posts were not modified and no social content was published.')
    } catch {
      setError('Could not save tracked link.')
    } finally {
      setBusy(false)
    }
  }

  const platforms = useMemo(() => Object.keys(PLATFORMS), [])

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>UTM tracking configuration &amp; preview</h2>
          <span className={styles.cardHint}>Optional, brand-aware deterministic UTM generation for future publications · disabled by default · never rewrites historical posts</span>
        </div>
      </div>
      <div className={styles.brandMappingNote}>
        Original canonical destination URLs and fragments are preserved; existing utm_* parameters are replaced rather than duplicated. Automatic insertion is opt-in and is not wired into existing publishing workflows in this phase. OpenClaw/internal publishing authorization is unchanged.
      </div>
      {error && <div className={styles.managerAlert} role="alert">{error}</div>}
      {message && <div className={styles.managerNotice} role="status">{message}</div>}
      <div className={styles.toolbar} style={{ marginBottom: 8 }}>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Brand configuration</span>
          <select className={styles.select} value={brandKey} onChange={event => { setBrandKey(event.target.value); void loadConfig(event.target.value) }} aria-label="UTM brand configuration">
            <option value="">Global default</option>
            {brands.map(brand => <option key={brand.key} value={brand.key}>{brand.name} ({brand.key})</option>)}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Automatic insertion</span>
          <select className={styles.select} value={enabled ? 'true' : 'false'} onChange={event => setEnabled(event.target.value === 'true')} aria-label="UTM automatic insertion">
            <option value="false">Disabled (preview/saved links only)</option>
            <option value="true">Opt-in enabled (future integration)</option>
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Organic medium</span>
          <input className={styles.input} value={mediumOrganic} onChange={event => setMediumOrganic(event.target.value)} aria-label="UTM organic medium" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Paid medium</span>
          <input className={styles.input} value={mediumPaid} onChange={event => setMediumPaid(event.target.value)} aria-label="UTM paid medium" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Default campaign</span>
          <input className={styles.input} value={campaignDefault} onChange={event => setCampaignDefault(event.target.value)} placeholder="defaults to brand key" aria-label="UTM default campaign" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Allow term</span>
          <select className={styles.select} value={includeTerm ? 'true' : 'false'} onChange={event => setIncludeTerm(event.target.value === 'true')} aria-label="UTM include term">
            <option value="false">No</option>
            <option value="true">Yes</option>
          </select>
        </label>
        <button className={`${styles.button} ${styles.buttonPrimary}`} type="button" onClick={() => void saveConfig()} disabled={busy}>Save UTM config</button>
      </div>
      {config && <div className={styles.subtle} style={{ marginBottom: 8 }}>Saved config updated: {formatTime(config.updatedAt)} · {config.note}</div>}

      <div className={styles.toolbar} style={{ marginBottom: 8 }}>
        <label className={styles.filterGroup} style={{ flex: '1 1 260px' }}>
          <span className={styles.filterLabel}>Canonical destination URL</span>
          <input className={styles.input} value={url} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/article?ref=existing#section" aria-label="UTM destination URL" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Platform</span>
          <select className={styles.select} value={platform} onChange={event => setPlatform(event.target.value)} aria-label="UTM platform">
            {platforms.map(key => <option key={key} value={key}>{PLATFORMS[key as keyof typeof PLATFORMS]?.name ?? key}</option>)}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Account</span>
          <select className={styles.select} value={accountId} onChange={event => setAccountId(event.target.value)} aria-label="UTM account">
            <option value="">No account selected</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name} ({account.platform})</option>)}
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Content reference</span>
          <input className={styles.input} value={contentRef} onChange={event => setContentRef(event.target.value)} placeholder="postId / articleId / contentRef" aria-label="UTM content reference" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Campaign</span>
          <input className={styles.input} value={campaign} onChange={event => setCampaign(event.target.value)} placeholder="campaign slug" aria-label="UTM campaign" />
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>Traffic type</span>
          <select className={styles.select} value={paid ? 'paid' : 'organic'} onChange={event => setPaid(event.target.value === 'paid')} aria-label="UTM paid or organic">
            <option value="organic">Organic social</option>
            <option value="paid">Paid social</option>
          </select>
        </label>
        <label className={styles.filterGroup}>
          <span className={styles.filterLabel}>utm_term (optional)</span>
          <input className={styles.input} value={term} onChange={event => setTerm(event.target.value)} placeholder="optional term" aria-label="UTM term" />
        </label>
        <button className={styles.button} type="button" onClick={() => void runPreview()} disabled={busy || !url.trim()}>Preview</button>
        <button className={styles.button} type="button" onClick={() => void saveTrackedLink()} disabled={busy || !url.trim() || !brandKey || !contentRef.trim()}>Save tracked link</button>
      </div>
      {preview && (
        <div className={styles.card} style={{ marginBottom: 8 }}>
          <div className={styles.filterLabel}>Preview · automatic insertion {preview.autoInsertionEnabled ? 'enabled' : 'disabled'}</div>
          <div className={styles.tableWrap} style={{ marginTop: 6 }}>
            <table className={styles.table}>
              <tbody>
                <tr><th>Original destination</th><td style={{ overflowWrap: 'anywhere' }}>{preview.originalUrl}</td></tr>
                <tr><th>Tagged URL</th><td style={{ overflowWrap: 'anywhere' }}><code>{preview.taggedUrl}</code></td></tr>
                <tr><th>Canonical destination</th><td style={{ overflowWrap: 'anywhere' }}>{preview.canonicalUrl}</td></tr>
                <tr><th>Canonical article key</th><td style={{ overflowWrap: 'anywhere' }}><code>{preview.canonicalKey}</code></td></tr>
                <tr><th>UTM parameters</th><td><code>utm_source={preview.params.source} · utm_medium={preview.params.medium} · utm_campaign={preview.params.campaign}{preview.params.content ? ` · utm_content=${preview.params.content}` : ''}{preview.params.term ? ` · utm_term=${preview.params.term}` : ''}</code></td></tr>
              </tbody>
            </table>
          </div>
          {preview.warnings.length > 0 && (
            <ul className={styles.detailNotes} style={{ marginTop: 6 }}>
              {preview.warnings.map(warning => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <p className={styles.footnote}>{preview.note}</p>
        </div>
      )}
      {savedLinks.length > 0 && (
        <div>
          <div className={styles.filterLabel}>Recently saved tracked UTM links</div>
          <div className={styles.tableWrap} style={{ marginTop: 5 }}>
            <table className={styles.table}>
              <thead><tr><th>utm_content</th><th>Tagged URL</th><th>Saved</th></tr></thead>
              <tbody>
                {savedLinks.map(link => (
                  <tr key={link.id}><td><code>{link.utmContent}</code></td><td style={{ overflowWrap: 'anywhere' }}>{link.taggedUrl}</td><td>{formatTime(link.createdAt)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
