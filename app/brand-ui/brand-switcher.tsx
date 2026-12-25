'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Icon } from '../icons'
import { useBrand } from './brand-context'
import { BrandLogo } from './ui'
import styles from './brand-ui.module.css'

export default function BrandSwitcher({ compact = false }: { compact?: boolean }) {
  const router = useRouter()
  const {
    loaded, brands, activeBrands, selectedBrand, selectedBrandKey, isAllBrands,
    recentBrandKeys, favoriteBrands, selectBrand, toggleFavorite,
  } = useBrand()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); setQuery('') }
    }
    window.addEventListener('keydown', onKey)
    const timer = setTimeout(() => inputRef.current?.focus(), 30)
    return () => { window.removeEventListener('keydown', onKey); clearTimeout(timer) }
  }, [open])

  const recentBrands = useMemo(
    () => recentBrandKeys.map(key => activeBrands.find(brand => brand.key === key)).filter(Boolean) as typeof activeBrands,
    [recentBrandKeys, activeBrands],
  )
  const filteredBrands = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return activeBrands
    return activeBrands.filter(brand =>
      brand.name.toLowerCase().includes(q) ||
      brand.key.toLowerCase().includes(q) ||
      (brand.website ?? '').toLowerCase().includes(q),
    )
  }, [activeBrands, query])

  const close = () => { setOpen(false); setQuery('') }
  const choose = (key: string) => { selectBrand(key); close() }
  const manageBrands = () => { close(); selectBrand('all'); router.push('/brands') }

  return (
    <div ref={rootRef} className={`${styles.switcherWrap} ${compact ? styles.switcherWrapCompact : ''}`}>
      <button
        type="button"
        className={`${styles.brandSwitcher} ${styles.brandSwitcherProminent} ${selectedBrand ? styles.brandSwitcherSelected : ''}`}
        style={selectedBrand ? { borderLeftColor: selectedBrand.primaryColor } : undefined}
        onClick={() => setOpen(value => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Switch brand"
      >
        {selectedBrand ? <BrandLogo brand={selectedBrand} size={compact ? 26 : 32} /> : (
          <span className={styles.allBrandIcon} style={{ width: compact ? 26 : 32, height: compact ? 26 : 32 }}>
            <Icon name="grid" size={compact ? 14 : 16} />
          </span>
        )}
        <span className={styles.switcherText}>
          <span className={styles.switcherEyebrow}>{isAllBrands ? 'Portfolio' : 'Selected brand'}</span>
          <span className={styles.switcherName}>{isAllBrands ? 'All Brands' : selectedBrand?.name}</span>
          {!compact && (
            <span className={styles.switcherMeta}>
              {selectedBrand ? `${selectedBrand.connectedAccounts} connected · ${selectedBrand.operationalDestinations} operational` : 'Monitoring & administration'}
            </span>
          )}
        </span>
        <span className={styles.switcherChevron}><Icon name="chevron" size={15} /></span>
      </button>

      {open && (
        <>
          <div className={styles.popoverBackdrop} onClick={close} />
          <div className={styles.switcherPopover} role="dialog" aria-label="Switch brand">
            <div className={styles.switcherSearch}>
              <Icon name="search" size={15} />
              <input
                ref={inputRef}
                type="search"
                placeholder={`Search ${activeBrands.length} brands…`}
                aria-label="Search brands in switcher"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
              <button type="button" className={styles.switcherClose} aria-label="Close brand switcher" onClick={close}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className={styles.switcherScroll}>
              {!query && favoriteBrands.length > 0 && (
                <>
                  <div className={styles.switcherLabel}><span>Favourites</span><span>{favoriteBrands.length}</span></div>
                  <div className={styles.recentRow}>
                    {favoriteBrands.map(brand => (
                      <div key={brand.id} className={styles.favoriteChipWrap}>
                        <button type="button" className={`${styles.recentChip} ${selectedBrandKey === brand.key ? styles.recentChipActive : ''}`} onClick={() => choose(brand.key)}>
                          <BrandLogo brand={brand} size={18} />
                          <span>{brand.name}</span>
                        </button>
                        <button type="button" className={`${styles.starBtn} ${styles.starBtnActive}`} aria-label={`Unpin ${brand.name}`} onClick={() => void toggleFavorite(brand)}>
                          <Icon name="star" size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className={styles.switcherDivider} />
                </>
              )}
              {!query && recentBrands.length > 0 && (
                <>
                  <div className={styles.switcherLabel}>Recently selected</div>
                  <div className={styles.recentRow}>
                    {recentBrands.map(brand => (
                      <button key={brand.id} type="button" className={`${styles.recentChip} ${selectedBrandKey === brand.key ? styles.recentChipActive : ''}`} onClick={() => choose(brand.key)}>
                        <BrandLogo brand={brand} size={18} />
                        <span>{brand.name}</span>
                      </button>
                    ))}
                  </div>
                  <div className={styles.switcherDivider} />
                </>
              )}
              <button type="button" className={`${styles.switcherItem} ${isAllBrands ? styles.switcherItemActive : ''}`} onClick={() => choose('all')}>
                <span className={styles.allBrandIcon}><Icon name="grid" size={15} /></span>
                <span className={styles.switcherItemText}>
                  <strong>All Brands</strong>
                  <small>Portfolio view · monitoring &amp; administration</small>
                </span>
                <span className={styles.viewOnlyPill}>View only</span>
              </button>
              <div className={styles.switcherDivider} />
              <div className={styles.switcherLabel}>
                <span>{query ? 'Search results' : 'Brands'}</span>
                <span>{filteredBrands.length}</span>
              </div>
              {!loaded && brands.length === 0 ? (
                <div className={styles.switcherEmpty}>Loading brands…</div>
              ) : filteredBrands.length === 0 ? (
                <div className={styles.switcherEmpty}>{query ? `No brands match “${query}”.` : 'No active brands.'}</div>
              ) : filteredBrands.map(brand => {
                const active = selectedBrandKey === brand.key
                return (
                  <div key={brand.id} className={`${styles.switcherItemRow} ${active ? styles.switcherItemRowActive : ''}`}>
                    <button type="button" className={styles.switcherItemMain} onClick={() => choose(brand.key)}>
                      <BrandLogo brand={brand} size={27} />
                      <span className={styles.switcherItemText}>
                        <strong>{brand.name}{brand.isFavorite ? ' · Pinned' : ''}</strong>
                        <small>{brand.connectedAccounts} connected · {brand.operationalDestinations} operational · {brand.pendingPublications} pending</small>
                      </span>
                      {active && <span className={styles.switcherCheck}><Icon name="check" size={14} /></span>}
                    </button>
                    <button
                      type="button"
                      className={`${styles.starBtn} ${brand.isFavorite ? styles.starBtnActive : ''}`}
                      aria-label={brand.isFavorite ? `Unpin ${brand.name}` : `Pin ${brand.name}`}
                      title={brand.isFavorite ? 'Unpin brand' : 'Pin brand'}
                      onClick={() => void toggleFavorite(brand)}
                    >
                      <Icon name="star" size={14} />
                    </button>
                  </div>
                )
              })}
            </div>
            <button type="button" className={styles.switcherFooter} onClick={manageBrands}>
              <Icon name="settings" size={14} /> Manage Brands <Icon name="chevronRight" size={13} style={{ marginLeft: 'auto' }} />
            </button>
          </div>
        </>
      )}
    </div>
  )
}
