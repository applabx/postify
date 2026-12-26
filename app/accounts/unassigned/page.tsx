'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Icon } from '../../icons'
import { useBrand } from '../../brand-ui/brand-context'
import { StatusBadge, formatAccountHandle, initials, platformMeta } from '../../brand-ui/ui'
import type { BrandPortfolioAccount } from '../../brand-ui/types'
import styles from '../../brand-ui/brand-ui.module.css'

function UnassignedContent() {
  const searchParams = useSearchParams()
  const { activeBrands, refresh } = useBrand()
  const [accounts, setAccounts] = useState<BrandPortfolioAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [target, setTarget] = useState<BrandPortfolioAccount | null>(null)
  const [brandId, setBrandId] = useState('')
  const intendedKey = searchParams.get('brand')
  const [verified, setVerified] = useState(false)
  const [evidence, setEvidence] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')

  const showToast = (message: string) => { setToast(message); setTimeout(() => setToast(''), 3500) }

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/accounts?unassigned=1', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not load unassigned accounts.')
      setAccounts(json.accounts || [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load unassigned accounts.')
    } finally {
      setLoading(false)
    }
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial unassigned-accounts fetch; state updates happen after the request resolves
  useEffect(() => { void load() }, [load])


  const intendedBrandId = useMemo(() => activeBrands.find(brand => brand.key === intendedKey)?.id ?? '', [activeBrands, intendedKey])
  const selectedBrandId = brandId || intendedBrandId || (activeBrands.length === 1 ? activeBrands[0].id : '')

  const openAssign = (account: BrandPortfolioAccount) => {
    setTarget(account)
    setVerified(false)
    setEvidence('')
    setError('')
  }

  const assign = async () => {
    if (!target || !selectedBrandId) { setError('Select a verified brand.'); return }
    if (!verified) { setError('Confirm that you verified ownership before assigning.'); return }
    const trimmedEvidence = evidence.trim()
    if (trimmedEvidence.length < 8) { setError('Provide verification evidence (at least 8 characters) describing how the account identity was confirmed.'); return }
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/brands/assign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: target.id,
          brandId: selectedBrandId,
          identityVerified: true,
          verificationEvidence: trimmedEvidence,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not assign account.')
      const brandName = activeBrands.find(brand => brand.id === selectedBrandId)?.name ?? 'brand'
      setTarget(null)
      setVerified(false)
      setEvidence('')
      await load()
      await refresh()
      showToast(`${target.name} assigned to ${brandName}. Identity verification evidence saved to the assignment audit log; history and OpenClaw mappings preserved.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign account.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.shell}>
      <Link href="/accounts" className={styles.backLink}>
        <Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} /> Accounts
      </Link>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.eyebrow}>Administration</div>
          <h1 className={styles.pageTitle}>Unassigned accounts</h1>
          <p className={styles.pageSubtitle}>Connected accounts without a verified brand mapping. Accounts are never assigned by similar names — verify ownership and the OpenClaw mapping before assigning.</p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.btnSecondary} onClick={() => void load()} disabled={loading}><Icon name="refresh" size={14} /> Refresh</button>
        </div>
      </div>

      <div className={styles.noticeCard}>
        <span className={styles.noticeIcon}><Icon name="shield" size={16} /></span>
        <div>
          <strong>Identity verification is required before assignment.</strong>
          <p>OpenClaw-mapped accounts are locked server-side and cannot be moved to another brand. Personal or unverified accounts can remain unassigned indefinitely; assignment is optional and never automatic. Each confirmed assignment stores your owner account, timestamp and verification evidence in the append-only assignment audit log.</p>
        </div>
      </div>

      {error && !target && <div className={styles.formError} role="alert">{error}</div>}
      {loading ? (
        <div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="accounts" size={20} /></span><strong>Loading unassigned accounts…</strong></div>
      ) : accounts.length === 0 ? (
        <div className={styles.emptyState}>
          <span className={styles.emptyIcon}><Icon name="check" size={20} /></span>
          <strong>No unassigned accounts</strong>
          <p>Every connected account currently has a verified brand mapping.</p>
        </div>
      ) : (
        <div className={styles.accountsCard}>
          {accounts.map(account => {
            const meta = platformMeta(account.platform)
            const handle = formatAccountHandle(account.platform, account.handle)
            return (
              <div key={account.id} className={styles.unassignedRow}>
                <span className={styles.accountAvatar} style={{ background: meta.tint, color: meta.color }}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- remote provider avatar URL */}
                  {account.avatarUrl ? <img src={account.avatarUrl} alt="" /> : initials(account.name)}
                </span>
                <div className={styles.accountMain}>
                  <div className={styles.accountTitleLine}>
                    <span className={styles.accountName}>{account.name}</span>
                    <span className={styles.unassignedPill}>Unassigned</span>
                  </div>
                  <div className={styles.accountSub}>
                    <span>{meta.name}</span>
                    {handle && <span>{handle}</span>}
                    {account.externalId && <span>ID {account.externalId}</span>}
                  </div>
                  <div className={styles.accountNote}>
                    {account.assignmentLocked ? `Locked to OpenClaw mapping: ${account.openclawBrandKeys.join(', ')}` : account.status === 'expired' ? 'Inactive or expired connection. Reconnect and verify ownership before assigning.' : 'No explicit brand assignment. Verify ownership before assigning.'}
                  </div>
                </div>
                <div className={styles.accountStatus}><StatusBadge status={account.status} small /></div>
                <div className={styles.accountActions}>
                  <button type="button" className={`${styles.accountActionBtn} ${styles.accountActionPrimary}`} onClick={() => openAssign(account)}>Verify &amp; assign</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {target && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setTarget(null)}>
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="assign-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.modalIcon}><Icon name="shield" size={18} /></span>
              <div>
                <h2 id="assign-title">Verify &amp; assign {target.name}</h2>
                <p>This changes the account’s brand grouping only. OpenClaw mappings, publishing destinations, credentials and history remain untouched.</p>
              </div>
              <button type="button" className={styles.modalClose} aria-label="Close" onClick={() => setTarget(null)}><Icon name="close" size={16} /></button>
            </div>
            <div className={styles.detailList}>
              <div className={styles.detailRow}><span>Platform</span><span>{platformMeta(target.platform).name}</span></div>
              {target.handle && <div className={styles.detailRow}><span>Handle</span><span>{formatAccountHandle(target.platform, target.handle)}</span></div>}
              <div className={styles.detailRow}><span>Provider ID</span><code>{target.externalId}</code></div>
              <div className={styles.detailRow}><span>Status</span><span><StatusBadge status={target.status} small /></span></div>
            </div>
            <label className={styles.field}>
              <span>Assign to verified brand</span>
              <select className={styles.filterSelect} value={selectedBrandId} onChange={event => setBrandId(event.target.value)} aria-label="Assign to brand">
                <option value="">Select brand…</option>
                {activeBrands.map(brand => <option key={brand.id} value={brand.id}>{brand.name} ({brand.key})</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span>Identity verification evidence <em>required</em></span>
              <textarea
                rows={2}
                maxLength={500}
                value={evidence}
                aria-label="Identity verification evidence"
                placeholder="e.g. Confirmed the official profile URL, provider account ID and owner sign-in for this account."
                onChange={event => { setEvidence(event.target.value); setError('') }}
              />
              <small>Describe how you verified this account’s provider identity. Stored with your owner account and timestamp in the assignment audit log. Never include passwords or access tokens.</small>
            </label>
            <label className={styles.verifyCheck}>
              <input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} />
              <span>I verified this account’s provider identity and confirm it belongs to the selected brand.</span>
            </label>
            {error && <div className={styles.formError} role="alert">{error}</div>}
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setTarget(null)}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={busy || !selectedBrandId || !verified || evidence.trim().length < 8} onClick={() => void assign()}>
                {busy ? 'Assigning…' : 'Verify & assign'}
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}

export default function UnassignedAccountsPage() {
  return (
    <Suspense fallback={<div className={styles.shell}><div className={styles.emptyState}><strong>Loading unassigned accounts…</strong></div></div>}>
      <UnassignedContent />
    </Suspense>
  )
}
