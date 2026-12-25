'use client'

import { useMemo, useState, type DragEvent, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Icon, PlatformIcon } from '../icons'
import { useBrand } from '../brand-ui/brand-context'
import { BrandLogo, cleanWebsite, PLATFORM_ORDER, platformMeta } from '../brand-ui/ui'
import type { BrandPortfolioBrand } from '../brand-ui/types'
import styles from '../brand-ui/brand-ui.module.css'

function slugify(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
}

export default function BrandsPage() {
  const router = useRouter()
  const { portfolio, refresh, toggleFavorite, reorderBrands, loaded } = useBrand()
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<'table' | 'cards'>('table')
  const [showArchived, setShowArchived] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)

  const showToast = (message: string) => {
    setToast(message)
    setTimeout(() => setToast(''), 3000)
  }

  const brands = useMemo(() => portfolio?.brands ?? [], [portfolio])
  const visibleBrands = useMemo(() => {
    const q = search.trim().toLowerCase()
    return brands.filter(brand => (showArchived || !brand.isArchived) && (
      !q || brand.name.toLowerCase().includes(q) || brand.key.toLowerCase().includes(q) || (brand.website ?? '').toLowerCase().includes(q)
    ))
  }, [brands, search, showArchived])
  const summary = portfolio?.summary

  const reorderBy = async (orderedIds: string[]) => {
    const ok = await reorderBrands(orderedIds)
    if (!ok) showToast('Could not save brand order.')
  }

  const canMove = (brand: BrandPortfolioBrand, direction: -1 | 1) => {
    const index = brands.findIndex(item => item.id === brand.id)
    const neighbour = brands[index + direction]
    return index >= 0 && Boolean(neighbour) && neighbour.isFavorite === brand.isFavorite && !neighbour.isArchived
  }

  const moveBrand = async (brand: BrandPortfolioBrand, direction: -1 | 1) => {
    if (!canMove(brand, direction)) return
    const ids = brands.map(item => item.id)
    const index = ids.indexOf(brand.id)
    const nextIndex = index + direction
    ;[ids[index], ids[nextIndex]] = [ids[nextIndex], ids[index]]
    await reorderBy(ids)
  }

  const onDrop = async (target: BrandPortfolioBrand) => {
    if (!dragId || dragId === target.id) { setDragId(null); setDropId(null); return }
    const dragged = brands.find(item => item.id === dragId)
    // Pinned brands always sort above unpinned ones; reordering across the
    // pin boundary would be a silent no-op, so only reorder within a group.
    if (!dragged || dragged.isFavorite !== target.isFavorite) { setDragId(null); setDropId(null); return }
    const ids = brands.map(item => item.id)
    const from = ids.indexOf(dragId)
    const to = ids.indexOf(target.id)
    if (from < 0 || to < 0) { setDragId(null); setDropId(null); return }
    ids.splice(from, 1)
    ids.splice(to, 0, dragId)
    setDragId(null)
    setDropId(null)
    await reorderBy(ids)
  }

  const openWorkspace = (brand: BrandPortfolioBrand) => {
    router.push(`/accounts?brand=${encodeURIComponent(brand.key)}`)
  }

  const openSettings = (brand: BrandPortfolioBrand) => {
    router.push(`/brands/${encodeURIComponent(brand.id)}`)
  }

  return (
    <div className={styles.shell}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.eyebrow}>Portfolio</div>
          <h1 className={styles.pageTitle}>Brands</h1>
          <p className={styles.pageSubtitle}>
            Monitor every brand, its destinations and connection health. Publishing always requires an explicitly selected brand workspace.
          </p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.btnPrimary} onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={15} /> New brand
          </button>
        </div>
      </div>

      <div className={styles.statGrid}>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Active brands</span><span className={styles.statIcon}><Icon name="brands" size={14} /></span></div>
          <div className={styles.statValue}>{summary?.activeBrands ?? '—'}</div>
          <div className={styles.statHint}>{summary?.totalBrands ?? 0} total · {summary?.archivedBrands ?? 0} archived</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Connected accounts</span><span className={styles.statIcon}><Icon name="accounts" size={14} /></span></div>
          <div className={styles.statValue}>{summary?.connectedAccounts ?? '—'}</div>
          <div className={styles.statHint}>{summary?.unassignedAccounts ?? 0} unassigned · {summary?.platformsConnected ?? 0} platforms</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Operational destinations</span><span className={`${styles.statIcon} ${styles.statIconGood}`}><Icon name="shield" size={14} /></span></div>
          <div className={styles.statValue}>{summary?.operationalDestinations ?? '—'}</div>
          <div className={styles.statHint}>{summary?.awaitingLiveAcceptance ?? 0} awaiting live acceptance</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Pending publications</span><span className={`${styles.statIcon} ${styles.statIconAccent}`}><Icon name="queue" size={14} /></span></div>
          <div className={styles.statValue}>{summary?.pendingPublications ?? '—'}</div>
          <div className={styles.statHint}>Drafts, scheduled and publishing posts</div>
        </div>
      </div>

      <div className={styles.toolbarCard}>
        <div className={styles.toolbarLeft}>
          <label className={styles.searchBox}>
            <Icon name="search" size={15} />
            <input
              type="search"
              placeholder="Search brands or websites…"
              aria-label="Search brands"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </label>
          {search && <button type="button" className={styles.btnGhost} onClick={() => setSearch('')}>Clear</button>}
        </div>
        <div className={styles.toolbarRight}>
          <label className={styles.checkToggle}>
            <input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />
            <span>Show archived ({summary?.archivedBrands ?? 0})</span>
          </label>
          <div className={styles.segmented} role="group" aria-label="Brand layout">
            <button type="button" className={mode === 'table' ? styles.segmentedActive : ''} onClick={() => setMode('table')} title="Table view">
              <Icon name="list" size={14} /> <span>Table</span>
            </button>
            <button type="button" className={mode === 'cards' ? styles.segmentedActive : ''} onClick={() => setMode('cards')} title="Card view">
              <Icon name="grid" size={14} /> <span>Cards</span>
            </button>
          </div>
        </div>
      </div>

      {!loaded ? (
        <div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="brands" size={20} /></span><strong>Loading brands…</strong></div>
      ) : visibleBrands.length === 0 ? (
        <div className={styles.emptyState}>
          <span className={styles.emptyIcon}><Icon name="search" size={20} /></span>
          <strong>No brands found</strong>
          <p>Try a different search or include archived brands.</p>
          <button type="button" className={styles.btnSecondary} onClick={() => { setSearch(''); setShowArchived(true) }}>Reset filters</button>
        </div>
      ) : mode === 'table' ? (
        <>
          <div className={styles.tableCard}>
            <table className={styles.brandTable}>
              <thead>
                <tr>
                  <th aria-label="Order" />
                  <th>Brand</th>
                  <th>Website</th>
                  <th>Accounts</th>
                  <th>Platforms</th>
                  <th>Connection health</th>
                  <th className={styles.alignRight}>Pending</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visibleBrands.map(brand => (
                  <tr
                    key={brand.id}
                    className={`${brand.isArchived ? styles.archivedRow : ''} ${dragId === brand.id ? styles.brandRowDragging : ''} ${dropId === brand.id ? styles.brandRowDropTarget : ''}`}
                    draggable={!brand.isArchived && brand.persisted}
                    onDragStart={(event: DragEvent<HTMLTableRowElement>) => { setDragId(brand.id); event.dataTransfer.effectAllowed = 'move' }}
                    onDragOver={(event: DragEvent<HTMLTableRowElement>) => { if (dragId && dragId !== brand.id) { event.preventDefault(); setDropId(brand.id) } }}
                    onDragLeave={() => { if (dropId === brand.id) setDropId(null) }}
                    onDrop={(event: DragEvent<HTMLTableRowElement>) => { event.preventDefault(); void onDrop(brand) }}
                    onDragEnd={() => { setDragId(null); setDropId(null) }}
                  >
                    <td>
                      <span className={styles.dragHandle} title={brand.isArchived ? undefined : 'Drag to reorder brand'} aria-hidden="true">
                        {!brand.isArchived ? <Icon name="grip" size={14} /> : null}
                      </span>
                    </td>
                    <td>
                      <div className={styles.brandCellRow}>
                        <button type="button" className={`${styles.favoriteRowBtn} ${brand.isFavorite ? styles.favoriteRowBtnActive : ''}`} disabled={!brand.persisted} aria-label={brand.isFavorite ? `Unpin ${brand.name}` : `Pin ${brand.name}`} title={!brand.persisted ? 'Brand backfill pending' : brand.isFavorite ? 'Unpin brand' : 'Pin brand'} onClick={() => void toggleFavorite(brand)}>
                          <Icon name="star" size={14} />
                        </button>
                        <button type="button" className={styles.brandCellBtn} onClick={() => openWorkspace(brand)} title={`Open ${brand.name} workspace`}>
                          <BrandLogo brand={brand} size={34} />
                          <span className={styles.brandCellText}>
                            <span className={styles.brandNameLine}>
                              {brand.name}
                              {brand.isArchived && <span className={styles.archivedPill}>Archived</span>}
                              {brand.isFavorite && <span className={styles.archivedPill}>Pinned</span>}
                            </span>
                            <span className={styles.brandKeyLine}>
                              {brand.key}
                              {brand.openclawBrand && <span title="Verified OpenClaw mapping"><Icon name="lock" size={11} /></span>}
                            </span>
                          </span>
                        </button>
                      </div>
                    </td>
                    <td>
                      {brand.website ? <span className={styles.websiteCell}><Icon name="link" size={12} />{cleanWebsite(brand.website)}</span> : <span className={styles.muted}>No website set</span>}
                    </td>
                    <td>
                      <div className={styles.accountCell}>
                        <strong>{brand.connectedAccounts}</strong>
                        <span>{brand.operationalDestinations} operational{brand.awaitingLiveAcceptance ? ` · ${brand.awaitingLiveAcceptance} awaiting` : ''}</span>
                      </div>
                    </td>
                    <td>
                      {brand.platforms.length > 0 ? (
                        <div className={styles.platformStack} title={brand.platforms.map(p => platformMeta(p).name).join(', ')}>
                          {PLATFORM_ORDER.filter(platform => brand.platforms.includes(platform)).slice(0, 5).map(platform => (
                            <span key={platform} className={styles.platformMini} style={{ background: platformMeta(platform).tint, color: platformMeta(platform).color }}>
                              <PlatformIcon platform={platform} size={13} />
                            </span>
                          ))}
                          {brand.platforms.length > 5 && <span className={styles.platformMore}>+{brand.platforms.length - 5}</span>}
                        </div>
                      ) : <span className={styles.muted}>—</span>}
                    </td>
                    <td>
                      <span className={`${styles.healthCell} ${styles[`health_${brand.isArchived ? 'muted' : brand.healthTone}`]}`}>
                        <span className={styles.healthDot} />{brand.isArchived ? 'Archived' : brand.healthLabel}
                      </span>
                    </td>
                    <td className={styles.alignRight}>
                      {brand.pendingPublications > 0 ? <span className={styles.pendingPill}>{brand.pendingPublications}</span> : <span className={styles.muted}>0</span>}
                    </td>
                    <td className={styles.rowActionCell}>
                      <div className={styles.rowActionInline}>
                        {!brand.isArchived && (
                          <span className={styles.orderButtons}>
                            <button type="button" className={styles.orderBtn} title={!brand.persisted ? 'Brand backfill pending' : canMove(brand, -1) ? 'Move up' : 'Move up (within its pinned group)'} aria-label={`Move ${brand.name} up`} disabled={!brand.persisted || !canMove(brand, -1)} onClick={() => void moveBrand(brand, -1)}><Icon name="arrowUp" size={12} /></button>
                            <button type="button" className={styles.orderBtn} title={!brand.persisted ? 'Brand backfill pending' : canMove(brand, 1) ? 'Move down' : 'Move down (within its pinned group)'} aria-label={`Move ${brand.name} down`} disabled={!brand.persisted || !canMove(brand, 1)} onClick={() => void moveBrand(brand, 1)}><Icon name="arrowDown" size={12} /></button>
                          </span>
                        )}
                        <button type="button" className={styles.rowManageBtn} onClick={() => openSettings(brand)}>
                          Manage brand <Icon name="chevronRight" size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.mobileBrandList}>
            {visibleBrands.map(brand => (
              <article key={brand.id} className={`${styles.mobileBrandCard} ${brand.isArchived ? styles.archivedCard : ''}`}>
                <div className={styles.mobileBrandHead}>
                  <BrandLogo brand={brand} size={34} />
                  <div className={styles.mobileBrandTitle}>
                    <strong>{brand.name}{brand.isFavorite ? ' · Pinned' : ''}</strong>
                    <span>{brand.website ? cleanWebsite(brand.website) : brand.key}</span>
                  </div>
                  <button type="button" className={`${styles.favoriteRowBtn} ${brand.isFavorite ? styles.favoriteRowBtnActive : ''}`} aria-label={brand.isFavorite ? `Unpin ${brand.name}` : `Pin ${brand.name}`} onClick={() => void toggleFavorite(brand)}>
                    <Icon name="star" size={14} />
                  </button>
                </div>
                <div className={styles.mobileBrandStats}>
                  <div><strong>{brand.connectedAccounts}</strong><span>Connected</span></div>
                  <div><strong>{brand.operationalDestinations}</strong><span>Operational</span></div>
                  <div><strong>{brand.pendingPublications}</strong><span>Pending</span></div>
                </div>
                <div className={styles.mobileBrandFoot}>
                  <span className={`${styles.healthCell} ${styles[`health_${brand.isArchived ? 'muted' : brand.healthTone}`]}`}>
                    <span className={styles.healthDot} />{brand.isArchived ? 'Archived' : brand.healthLabel}
                  </span>
                  <div className={styles.rowActionInline}>
                    <button type="button" className={styles.btnGhostSm} onClick={() => openWorkspace(brand)}>Open</button>
                    <button type="button" className={styles.rowManageBtn} onClick={() => openSettings(brand)}>Manage <Icon name="chevronRight" size={12} /></button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className={styles.brandCardsGrid}>
          {visibleBrands.map(brand => (
            <article key={brand.id} className={`${styles.brandCard} ${brand.isArchived ? styles.archivedCard : ''}`}>
              <div className={styles.brandCardHead}>
                <BrandLogo brand={brand} size={38} />
                <div className={styles.brandCardTitle}>
                  <strong>{brand.name}{brand.isFavorite ? ' · Pinned' : ''}</strong>
                  <span>{brand.website ? cleanWebsite(brand.website) : `Key: ${brand.key}`}</span>
                </div>
                <button type="button" className={`${styles.favoriteRowBtn} ${brand.isFavorite ? styles.favoriteRowBtnActive : ''}`} aria-label={brand.isFavorite ? `Unpin ${brand.name}` : `Pin ${brand.name}`} onClick={() => void toggleFavorite(brand)}>
                  <Icon name="star" size={14} />
                </button>
                {brand.isArchived && <span className={styles.archivedPill}>Archived</span>}
              </div>
              <div className={styles.brandCardStats}>
                <div><strong>{brand.connectedAccounts}</strong><span>Accounts</span></div>
                <div><strong>{brand.operationalDestinations}</strong><span>Operational</span></div>
                <div><strong>{brand.pendingPublications}</strong><span>Pending</span></div>
              </div>
              <div className={styles.brandCardPlatforms}>
                {brand.platforms.length > 0 ? PLATFORM_ORDER.filter(platform => brand.platforms.includes(platform)).slice(0, 7).map(platform => (
                  <span key={platform} className={styles.platformMini} style={{ background: platformMeta(platform).tint, color: platformMeta(platform).color }}>
                    <PlatformIcon platform={platform} size={13} />
                  </span>
                )) : <span className={styles.muted}>No connected platforms</span>}
              </div>
              <div className={styles.brandCardHealth}>
                <span className={`${styles.healthCell} ${styles[`health_${brand.isArchived ? 'muted' : brand.healthTone}`]}`}>
                  <span className={styles.healthDot} />{brand.isArchived ? 'Archived' : brand.healthLabel}
                </span>
              </div>
              <div className={styles.brandCardActions}>
                <button type="button" className={styles.btnSecondarySm} disabled={brand.isArchived} onClick={() => openWorkspace(brand)}>Open workspace</button>
                <button type="button" className={styles.btnGhostSm} onClick={() => openSettings(brand)}>Manage brand <Icon name="chevronRight" size={12} /></button>
              </div>
            </article>
          ))}
        </div>
      )}

      {createOpen && (
        <CreateBrandModal
          existingKeys={brands.map(brand => brand.key)}
          onClose={() => setCreateOpen(false)}
          onCreated={async (id, name) => {
            await refresh()
            setCreateOpen(false)
            showToast(`Brand “${name}” created. No accounts were assigned automatically.`)
            router.push(`/brands/${encodeURIComponent(id)}`)
          }}
        />
      )}
      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}

function CreateBrandModal({ existingKeys, onClose, onCreated }: {
  existingKeys: string[]
  onClose: () => void
  onCreated: (id: string, name: string) => Promise<void> | void
}) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [website, setWebsite] = useState('')
  const [blogSource, setBlogSource] = useState('')
  const [color, setColor] = useState('#7c6eff')
  const [voice, setVoice] = useState('')
  const [hashtags, setHashtags] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const effectiveKey = keyTouched ? key : (name ? slugify(name) : '')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    const normalizedKey = slugify(effectiveKey)
    if (!trimmedName) { setError('Brand name is required.'); return }
    if (!normalizedKey) { setError('Brand key is required.'); return }
    if (existingKeys.includes(normalizedKey)) { setError('That brand key already exists. Existing brand records are never duplicated.'); return }
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/brands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          key: normalizedKey,
          website: website.trim() || null,
          blogSource: blogSource.trim() || null,
          primaryColor: color,
          brandVoice: voice.trim() || null,
          defaultHashtags: hashtags.split(/\s+/).map(item => item.trim()).filter(Boolean),
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not create brand.')
      await onCreated(json.brand.id, json.brand.name)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create brand.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.modalBackdrop} role="presentation" onClick={onClose}>
      <div className={`${styles.modal} ${styles.modalWide}`} role="dialog" aria-modal="true" aria-labelledby="create-brand-title" onClick={event => event.stopPropagation()}>
        <div className={styles.modalHead}>
          <span className={styles.modalIcon}><Icon name="brands" size={18} /></span>
          <div>
            <h2 id="create-brand-title">Create a brand</h2>
            <p>Create one verified brand record. No social accounts are assigned automatically — connect and verify accounts after creation.</p>
          </div>
          <button type="button" className={styles.modalClose} aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <form onSubmit={submit} className={styles.modalForm}>
          <div className={styles.formGrid2}>
            <label className={styles.field}>
              <span>Brand name</span>
              <input autoFocus value={name} placeholder="e.g. AppLabx" onChange={event => setName(event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Brand key <em>immutable</em></span>
              <input value={effectiveKey} placeholder="brand-key" onChange={event => { setKeyTouched(true); setKey(slugify(event.target.value)) }} />
              <small>Permanent ID used by OpenClaw; cannot be changed later.</small>
            </label>
            <label className={styles.field}>
              <span>Website</span>
              <input value={website} placeholder="https://brand.com" onChange={event => setWebsite(event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Blog / RSS source</span>
              <input value={blogSource} placeholder="https://blog.brand.com/feed/" onChange={event => setBlogSource(event.target.value)} />
            </label>
          </div>
          <div className={styles.field}>
            <span>Brand colour</span>
            <div className={styles.colorRow}>
              {['#7c6eff', '#6c5ce7', '#2563eb', '#0d9488', '#16a34a', '#e67e22', '#db2777', '#be123c', '#334155'].map(swatch => (
                <button key={swatch} type="button" className={`${styles.colorSwatch} ${color === swatch ? styles.colorSwatchActive : ''}`} style={{ background: swatch }} aria-label={`Select colour ${swatch}`} onClick={() => setColor(swatch)} />
              ))}
            </div>
          </div>
          <div className={styles.formGrid2}>
            <label className={styles.field}>
              <span>Brand voice</span>
              <textarea rows={2} value={voice} placeholder="Short description of tone and style" onChange={event => setVoice(event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Default hashtags</span>
              <input value={hashtags} placeholder="#Brand #Topic" onChange={event => setHashtags(event.target.value)} />
            </label>
          </div>
          {error && <div className={styles.formError} role="alert">{error}</div>}
          <div className={styles.modalActions}>
            <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.btnPrimary} disabled={busy}><Icon name="plus" size={14} /> {busy ? 'Creating…' : 'Create brand'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
