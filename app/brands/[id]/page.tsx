'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { Icon, PlatformIcon } from '../../icons'
import { useBrand } from '../../brand-ui/brand-context'
import { BrandLogo, cleanWebsite, platformMeta, PLATFORM_ORDER } from '../../brand-ui/ui'
import type { BrandPortfolioBrand } from '../../brand-ui/types'
import styles from '../../brand-ui/brand-ui.module.css'

const COLOR_SWATCHES = ['#7c6eff', '#6c5ce7', '#2563eb', '#0d9488', '#16a34a', '#e67e22', '#db2777', '#be123c', '#334155']

type PanelKey = 'identity' | 'publishing' | 'health' | 'mapping' | 'archive'

function SectionToggle({ open, onClick, title, subtitle }: { open: boolean; onClick: () => void; title: string; subtitle: string }) {
  return (
    <button type="button" className={styles.panelToggle} onClick={onClick} aria-expanded={open}>
      <span className={styles.panelToggleContent}>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </span>
      <span className={`${styles.panelToggleChevron} ${open ? styles.panelToggleChevronOpen : ''}`}><Icon name="chevron" size={15} /></span>
    </button>
  )
}

export default function BrandSettingsPage() {
  const params = useParams<{ id: string }>()
  const { brands, loaded, refresh } = useBrand()
  const brand = brands.find(item => item.id === params.id) ?? null
  const [draft, setDraft] = useState<Partial<BrandPortfolioBrand> & { id?: string }>({})
  const [collapsed, setCollapsed] = useState<Partial<Record<PanelKey, boolean>>>({})
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const [archiveOpen, setArchiveOpen] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (window.matchMedia('(max-width: 767px)').matches) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- mobile default collapsed sections
      setCollapsed({ publishing: true, health: true, mapping: true, archive: true })
    }
  }, [])

  const showToast = (message: string) => {
    setToast(message)
    setTimeout(() => setToast(''), 3000)
  }

  if (!loaded && !brand) {
    return <div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="brands" size={20} /></span><strong>Loading brand…</strong></div>
  }
  if (!brand) {
    return (
      <div className={styles.emptyState}>
        <span className={styles.emptyIcon}><Icon name="brands" size={20} /></span>
        <strong>Brand not found</strong>
        <p>It may have been removed or belongs to another owner.</p>
        <Link href="/brands" className={styles.btnSecondary}>Back to Brands</Link>
      </div>
    )
  }

  const view: BrandPortfolioBrand = draft.id === brand.id ? { ...brand, ...draft } : brand
  const patch = (value: Partial<BrandPortfolioBrand>) => setDraft(prev => ({ ...(prev.id === brand.id ? prev : { id: brand.id }), ...value }))
  const togglePanel = (key: PanelKey) => setCollapsed(prev => ({ ...prev, [key]: !prev[key] }))
  const isCollapsed = (key: PanelKey) => Boolean(collapsed[key])

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brand.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: view.name,
          logoUrl: view.logoUrl ?? null,
          website: view.website || null,
          blogSource: view.blogSource || null,
          primaryColor: view.primaryColor,
          brandVoice: view.brandVoice ?? null,
          defaultHashtags: view.defaultHashtags,
          isFavorite: view.isFavorite,
          isArchived: view.isArchived,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not save brand settings.')
      setDraft({})
      await refresh()
      showToast(`${view.name} settings saved`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save brand settings.')
    } finally {
      setBusy(false)
    }
  }

  const setArchived = async (archived: boolean) => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brand.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isArchived: archived }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not update brand archive state.')
      setDraft({})
      setArchiveOpen(false)
      await refresh()
      showToast(archived ? `${brand.name} archived. Accounts, history and approvals are preserved.` : `${brand.name} reactivated.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update brand archive state.')
    } finally {
      setBusy(false)
    }
  }

  const hasChanges = draft.id === brand.id
  const backfillPending = !view.persisted
  const websiteHost = view.blogSource ? cleanWebsite(view.blogSource) : (view.website ? cleanWebsite(view.website) : null)

  return (
    <div className={styles.shell}>
      <Link href="/brands" className={styles.backLink}>
        <Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} /> Brands
      </Link>
      <div className={styles.pageHeader}>
        <div className={styles.settingsTitleRow}>
          <BrandLogo brand={view} size={44} />
          <div>
            <div className={styles.eyebrow}>Brand settings</div>
            <h1 className={styles.pageTitle}>Manage {view.name}</h1>
            <p className={styles.pageSubtitle}>Identity, content sources and publishing safeguards for this brand only.</p>
          </div>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.btnSecondary} onClick={() => { setDraft({}); setError(''); showToast('Unsaved changes discarded') }}>
            Cancel
          </button>
          <button type="button" className={styles.btnPrimary} onClick={() => void save()} disabled={busy || !hasChanges || backfillPending} title={backfillPending ? 'Brand backfill pending' : undefined}>
            <Icon name="save" size={14} /> {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>

      {backfillPending && (
        <div className={styles.infoBanner}>
          <span className={styles.noticeIcon}><Icon name="info" size={15} /></span>
          <span><strong>Brand backfill pending.</strong> This OpenClaw brand is shown from the authoritative allowlist but has no persisted settings row yet. It becomes editable once the idempotent backfill (<code>node ./backfill-brand-ux-01.mjs</code>) has run.</span>
        </div>
      )}
      {view.isArchived && (
        <div className={styles.archiveBanner}>
          <span className={styles.noticeIcon}><Icon name="archive" size={15} /></span>
          <span><strong>This brand is archived.</strong> It is hidden from the brand switcher and portfolio, while accounts, history and approvals remain preserved. Pending publications are blocked from dispatching while archived.</span>
        </div>
      )}
      {error && <div className={styles.formError} role="alert">{error}</div>}

      <div className={styles.settingsGrid}>
        <div className={styles.settingsMain}>
          <section className={`${styles.panel} ${styles.panelCollapsible}`}>
            <div className={styles.panelHead}>
              <SectionToggle open={!isCollapsed('identity')} onClick={() => togglePanel('identity')} title="Brand identity" subtitle="Shown in the brand switcher, portfolio and brand-scoped workspaces." />
            </div>
            {!isCollapsed('identity') && (
              <div className={styles.panelBody}>
                <div className={styles.logoRow}>
                  <BrandLogo brand={view} size={56} />
                  <div>
                    <label className={styles.field}>
                      <span>Original brand logo URL</span>
                      <input value={view.logoUrl ?? ''} placeholder="/brand-logos/applabx.png or https://…" onChange={event => patch({ logoUrl: event.target.value || null })} />
                    </label>
                    <p className={styles.fieldHint}>Use an original securely available brand asset. Approximate or generated brand logos must not be used; leave empty for an initials tile.</p>
                  </div>
                </div>
                <div className={styles.formGrid2}>
                  <label className={styles.field}>
                    <span>Brand name</span>
                    <input value={view.name} onChange={event => patch({ name: event.target.value })} />
                  </label>
                  <label className={styles.field}>
                    <span>Brand key <em>immutable</em></span>
                    <div className={styles.inputWithIcon}>
                      <input value={view.key} disabled />
                      <Icon name="lock" size={14} />
                    </div>
                    <small>Permanent ID used by OpenClaw mappings. Cannot be changed.</small>
                  </label>
                  <label className={styles.field}>
                    <span>Website</span>
                    <input value={view.website ?? ''} placeholder="https://brand.com" onChange={event => patch({ website: event.target.value || null })} />
                  </label>
                  <label className={styles.field}>
                    <span>Blog / RSS source</span>
                    <input value={view.blogSource ?? ''} placeholder="https://blog.brand.com/feed/" onChange={event => patch({ blogSource: event.target.value || null })} />
                  </label>
                </div>
                <div className={styles.field}>
                  <span>Brand colour</span>
                  <div className={styles.colorRow}>
                    {COLOR_SWATCHES.map(color => (
                      <button key={color} type="button" className={`${styles.colorSwatch} ${view.primaryColor.toLowerCase() === color.toLowerCase() ? styles.colorSwatchActive : ''}`} style={{ background: color }} aria-label={`Select colour ${color}`} onClick={() => patch({ primaryColor: color })} />
                    ))}
                    <label className={styles.colorCustom}>
                      <span className={styles.colorCustomDot} style={{ background: view.primaryColor }} />
                      <input type="text" value={view.primaryColor} aria-label="Brand colour hex" onChange={event => patch({ primaryColor: event.target.value })} />
                    </label>
                  </div>
                </div>
                <label className={styles.field}>
                  <span>Brand voice</span>
                  <textarea rows={3} value={view.brandVoice ?? ''} placeholder="Tone, style and editorial guidance used as brand context" onChange={event => patch({ brandVoice: event.target.value || null })} />
                  <small>Used as brand context for caption generation. Keep it short and specific.</small>
                </label>
                <label className={styles.field}>
                  <span>Default hashtags</span>
                  <input
                    value={view.defaultHashtags.join(' ')}
                    placeholder="#Brand #Topic"
                    onChange={event => patch({ defaultHashtags: event.target.value.split(/\s+/).map(item => item.trim()).filter(Boolean) })}
                  />
                  {view.defaultHashtags.length > 0 && (
                    <span className={styles.tagRow}>{view.defaultHashtags.map(tag => <span key={tag} className={styles.tag}>{tag.startsWith('#') ? tag : `#${tag}`}</span>)}</span>
                  )}
                </label>
              </div>
            )}
            {isCollapsed('identity') && <div className={styles.panelCollapsedHint}>Identity, website, blog source, colour, voice and default hashtags.</div>}
          </section>

          <section className={`${styles.panel} ${styles.panelCollapsible}`}>
            <div className={styles.panelHead}>
              <SectionToggle open={!isCollapsed('publishing')} onClick={() => togglePanel('publishing')} title="Publishing & safeguards" subtitle="Synced with the OpenClaw internal brand allowlist. Locked safeguards cannot be disabled here." />
              <span className={styles.lockedPill}><Icon name="lock" size={11} /> OpenClaw synced</span>
            </div>
            {!isCollapsed('publishing') ? (
              <div className={styles.panelBody}>
                <div className={styles.safeguardList}>
                  {[
                    { title: 'Mandatory owner approval', desc: 'Every publication requires explicit approval bound to caption, media and destination.', icon: 'check' as const },
                    { title: 'Exact URL + 14-day semantic dedup', desc: 'Exact article URLs and materially similar recent captions are blocked or held for review.', icon: 'shield' as const },
                    { title: 'Stage A / Stage B verification', desc: 'Fresh provider history is checked before review and again immediately before publishing.', icon: 'refresh' as const },
                    { title: 'Hold-by-default when history is unreliable', desc: 'Missing, stale or incomplete provider history blocks publishing until coverage is restored.', icon: 'alert' as const },
                  ].map(item => (
                    <div key={item.title} className={styles.safeguardRow}>
                      <span className={styles.safeguardIcon}><Icon name={item.icon} size={15} /></span>
                      <div className={styles.safeguardText}><strong>{item.title}</strong><span>{item.desc}</span></div>
                      <span className={styles.lockSwitch} aria-label="Locked on"><span /></span>
                    </div>
                  ))}
                </div>
                <div className={styles.hostGrid}>
                  <div>
                    <span className={styles.hostLabel}>Article hosts</span>
                    <div className={styles.hostChips}>
                      <span className={styles.hostChip}><Icon name="lock" size={10} /> {websiteHost ?? 'No blog source configured'}</span>
                    </div>
                  </div>
                  <div>
                    <span className={styles.hostLabel}>Media hosts</span>
                    <div className={styles.hostChips}>
                      <span className={styles.hostChip}>res.cloudinary.com</span>
                      {websiteHost && <span className={styles.hostChip}>{websiteHost}</span>}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className={styles.panelCollapsedHint}>Owner approval, exact URL + 14-day semantic dedup, Stage A/B and hold-by-default remain locked on.</div>
            )}
          </section>
        </div>

        <aside className={styles.settingsSide}>
          <section className={`${styles.panel} ${styles.panelCollapsible}`}>
            <div className={styles.panelHead}>
              <SectionToggle open={!isCollapsed('health')} onClick={() => togglePanel('health')} title="Brand health" subtitle="Current destination readiness." />
            </div>
            {!isCollapsed('health') && (
              <div className={styles.panelBody}>
                <div className={styles.healthList}>
                  <div><span>Connected accounts</span><strong>{view.connectedAccounts}</strong></div>
                  <div><span>Operational destinations</span><strong>{view.operationalDestinations}</strong></div>
                  <div><span>Awaiting live acceptance</span><strong>{view.awaitingLiveAcceptance}</strong></div>
                  <div><span>Needs attention</span><strong>{view.attentionCount}</strong></div>
                  <div><span>Pending publications</span><strong>{view.pendingPublications}</strong></div>
                </div>
                {view.platforms.length > 0 && (
                  <div className={styles.healthPlatforms}>
                    {PLATFORM_ORDER.filter(platform => view.platforms.includes(platform)).map(platform => (
                      <span key={platform} className={styles.healthPlatform} style={{ background: platformMeta(platform).tint, color: platformMeta(platform).color }}>
                        <PlatformIcon platform={platform} size={13} /> {platformMeta(platform).name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          <section className={`${styles.panel} ${styles.panelCollapsible}`}>
            <div className={styles.panelHead}>
              <SectionToggle open={!isCollapsed('mapping')} onClick={() => togglePanel('mapping')} title="OpenClaw mapping" subtitle="Shared identity and publishing contract." />
            </div>
            {!isCollapsed('mapping') && (
              <div className={styles.panelBody}>
                <div className={styles.mappingList}>
                  <div><span>Brand ID</span><code>{view.key}</code></div>
                  <div><span>Registry</span><span className={styles.mappingLocked}><Icon name="lock" size={11} /> {view.openclawBrand ? 'Verified & locked' : 'Not yet mapped'}</span></div>
                  <div><span>Account mappings</span><span>{view.connectedAccounts} verified</span></div>
                </div>
                <div className={styles.mappingNote}>
                  <Icon name="shield" size={15} />
                  <span>Changing a brand assignment never silently changes existing pending publication destinations. Approvals remain bound to their original account ID and URL.</span>
                </div>
              </div>
            )}
          </section>

          <section className={`${styles.panel} ${styles.panelCollapsible} ${styles.dangerPanel}`}>
            <div className={styles.panelHead}>
              <SectionToggle open={!isCollapsed('archive')} onClick={() => togglePanel('archive')} title="Archive brand" subtitle="Hide from switcher and portfolio. Accounts stay connected; history and approvals are preserved." />
            </div>
            {!isCollapsed('archive') && (
              <div className={styles.panelBody}>
                {view.isArchived ? (
                  <button type="button" className={styles.btnPrimary} disabled={busy || backfillPending} onClick={() => void setArchived(false)}>
                    <Icon name="refresh" size={14} /> Reactivate brand
                  </button>
                ) : (
                  <button type="button" className={styles.btnDanger} disabled={busy || backfillPending} title={backfillPending ? 'Brand backfill pending' : undefined} onClick={() => setArchiveOpen(true)}>
                    <Icon name="archive" size={14} /> Archive brand
                  </button>
                )}
              </div>
            )}
          </section>
        </aside>
      </div>

      {archiveOpen && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setArchiveOpen(false)}>
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="archive-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.modalIconWarn}><Icon name="archive" size={18} /></span>
              <div>
                <h2 id="archive-title">Archive {view.name}?</h2>
                <p>The brand is hidden from the switcher and portfolio. Connected accounts stay connected; publication history, approvals and OpenClaw mappings are preserved. Pending publications are blocked from dispatching while archived and do not run automatically when reactivated.</p>
              </div>
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setArchiveOpen(false)}>Cancel</button>
              <button type="button" className={styles.btnDanger} disabled={busy} onClick={() => void setArchived(true)}>Archive brand</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}
