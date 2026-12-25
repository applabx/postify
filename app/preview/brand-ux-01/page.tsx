'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Icon, PlatformIcon, type NavIconName } from '../../icons'
import {
  ATTENTION_STATUSES,
  PLATFORM_META,
  PLATFORM_ORDER,
  SEED_ACCOUNTS,
  SEED_BRANDS,
  STATUS_META,
  isConnected,
  type AccountStatus,
  type PlatformKey,
  type PreviewAccount,
  type PreviewBrand,
  type ViewKey,
} from './data'
import styles from './preview.module.css'

const NAV_ITEMS: Array<{ view: ViewKey; label: string; icon: NavIconName }> = [
  { view: 'compose', label: 'Compose', icon: 'compose' },
  { view: 'calendar', label: 'Calendar', icon: 'calendar' },
  { view: 'queue', label: 'Queue', icon: 'queue' },
  { view: 'history', label: 'History', icon: 'history' },
  { view: 'analytics', label: 'Analytics', icon: 'analytics' },
  { view: 'accounts', label: 'Accounts', icon: 'accounts' },
]

const VIEW_TITLES: Record<Exclude<ViewKey, 'brands' | 'accounts' | 'settings'>, { title: string; subtitle: string; icon: NavIconName }> = {
  compose: { title: 'Compose', subtitle: 'Write once and publish with explicit brand context.', icon: 'compose' },
  calendar: { title: 'Calendar', subtitle: 'Scheduled and published activity for the selected brand.', icon: 'calendar' },
  queue: { title: 'Queue', subtitle: 'Upcoming scheduled posts waiting to be published.', icon: 'queue' },
  history: { title: 'History', subtitle: 'Published post history and per-destination results.', icon: 'history' },
  analytics: { title: 'Analytics', subtitle: 'Audience and publishing performance for the selected scope.', icon: 'analytics' },
}

const COLOR_SWATCHES = ['#7c6eff', '#6c5ce7', '#2563eb', '#0d9488', '#16a34a', '#e67e22', '#db2777', '#be123c', '#334155']

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function initials(name: string): string {
  const parts = name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase()
}

function cleanWebsite(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

function formatHandle(account: PreviewAccount): string | null {
  if (!account.handle) return null
  if (account.handle.startsWith('@')) return account.handle
  if (account.platform === 'LINKEDIN') return `linkedin.com/company/${account.handle}`
  if (account.platform === 'BLUESKY') return account.handle
  if (account.platform === 'TUMBLR') return account.handle
  return account.handle
}

function computeStats(list: PreviewAccount[]) {
  const connectedList = list.filter(isConnected)
  const platforms = new Set(connectedList.map(a => a.platform))
  return {
    connected: connectedList.length,
    operational: list.filter(a => a.status === 'operational').length,
    awaiting: list.filter(a => a.status === 'awaiting_live').length,
    attention: list.filter(a => ATTENTION_STATUSES.includes(a.status)).length,
    platforms: platforms.size,
    platformList: PLATFORM_ORDER.filter(p => platforms.has(p)),
  }
}

function accountActionLabel(status: AccountStatus): string {
  switch (status) {
    case 'expired': return 'Reconnect'
    case 'externally_blocked': return 'Details'
    case 'setup_required': return 'Setup'
    case 'owner_action': return 'Action needed'
    case 'deferred': return 'Details'
    case 'inactive': return 'Manage'
    default: return 'Manage'
  }
}

function groupSummary(list: PreviewAccount[]): string {
  const connected = list.filter(isConnected).length
  const operational = list.filter(a => a.status === 'operational').length
  const awaiting = list.filter(a => a.status === 'awaiting_live').length
  if (operational > 0 && connected === list.length) return `${operational} operational destination${operational === 1 ? '' : 's'}`
  if (connected > 0) {
    const parts = [`${connected} connected`]
    if (operational > 0) parts.push(`${operational} operational`)
    if (awaiting > 0) parts.push(`${awaiting} awaiting live acceptance`)
    return parts.join(' · ')
  }
  if (list.some(a => a.status === 'externally_blocked')) return 'Not connected · external blocker'
  if (list.some(a => a.status === 'owner_action')) return 'Not connected · owner action required'
  if (list.some(a => a.status === 'setup_required')) return 'Not connected · setup required'
  if (list.some(a => a.status === 'deferred')) return 'Not connected · deferred'
  return 'Not connected'
}

function uniqueStatuses(list: PreviewAccount[]): AccountStatus[] {
  const out: AccountStatus[] = []
  for (const a of list) if (!out.includes(a.status)) out.push(a.status)
  return out
}

function BrandLogo({ brand, size = 32 }: { brand: PreviewBrand; size?: number }) {
  const style: CSSProperties = { width: size, height: size, borderRadius: Math.round(size * 0.27) }
  if (brand.logo) {
    return (
      <span className={styles.brandLogo} style={style}>
        <img src={brand.logo} alt="" />
      </span>
    )
  }
  return (
    <span
      className={styles.brandLogo}
      style={{ ...style, background: `${brand.color}14`, color: brand.color, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      {initials(brand.name)}
    </span>
  )
}

function StatusBadge({ status, count, small = false }: { status: AccountStatus; count?: number; small?: boolean }) {
  const meta = STATUS_META[status]
  return (
    <span className={`${styles.statusBadge} ${styles[`tone_${meta.tone}`]} ${small ? styles.statusBadgeSmall : ''}`}>
      <span className={styles.statusDot} />
      {meta.label}{typeof count === 'number' && count > 1 ? ` · ${count}` : ''}
    </span>
  )
}

export default function BrandUxPreviewPage() {
  const [brands, setBrands] = useState<PreviewBrand[]>(SEED_BRANDS)
  const [accounts] = useState<PreviewAccount[]>(SEED_ACCOUNTS)
  const [brandKey, setBrandKey] = useState('all')
  const [view, setView] = useState<ViewKey>('brands')
  const [accountTab, setAccountTab] = useState<'accounts' | 'unassigned'>('accounts')
  const [hydrated, setHydrated] = useState(false)

  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [switcherQuery, setSwitcherQuery] = useState('')
  const [recent, setRecent] = useState<string[]>(['applabx', '9cv9'])
  const [drawerOpen, setDrawerOpen] = useState(false)

  const [brandSearch, setBrandSearch] = useState('')
  const [brandMode, setBrandMode] = useState<'table' | 'cards'>('table')
  const [showArchived, setShowArchived] = useState(false)

  const [accountSearch, setAccountSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({ LINKEDIN: true })
  const [healthBusy, setHealthBusy] = useState(false)

  const [settingsDraft, setSettingsDraft] = useState<PreviewBrand | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<PreviewBrand | null>(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2800)
  }, [])

  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

  // Read shareable URL + persisted selection on first load.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const stored = window.localStorage.getItem('postify.preview.brand') || 'all'
    const requested = params.get('brand') || stored
    const allViews: ViewKey[] = ['brands', 'accounts', 'settings', 'compose', 'calendar', 'queue', 'history', 'analytics']
    const requestedView = params.get('view') as ViewKey | null
    const validBrand = requested === 'all' || SEED_BRANDS.some(b => b.key === requested) ? requested : 'all'
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time URL/localStorage hydration before selection persistence
    setBrandKey(validBrand)
    if (requestedView && allViews.includes(requestedView)) setView(requestedView)
    else setView(validBrand === 'all' ? 'brands' : 'accounts')
    if (params.get('tab') === 'unassigned') setAccountTab('unassigned')
    if (params.get('switcher') === '1') setSwitcherOpen(true)
    if (params.get('drawer') === '1') setDrawerOpen(true)
    setHydrated(true)
  }, [])

  // Persist selection and keep the URL shareable.
  useEffect(() => {
    if (!hydrated) return
    const params = new URLSearchParams()
    params.set('brand', brandKey)
    params.set('view', view)
    if (view === 'accounts' && accountTab === 'unassigned') params.set('tab', 'unassigned')
    window.history.replaceState(null, '', `/preview/brand-ux-01?${params.toString()}`)
    window.localStorage.setItem('postify.preview.brand', brandKey)
  }, [brandKey, view, accountTab, hydrated])

  const currentBrand = useMemo(() => brands.find(b => b.key === brandKey) ?? null, [brands, brandKey])
  const isAll = brandKey === 'all' || !currentBrand

  const chooseBrand = useCallback((key: string) => {
    setBrandKey(key)
    setSettingsDraft(null)
    setExpandedGroups({ LINKEDIN: true })
    setSwitcherOpen(false)
    setSwitcherQuery('')
    setDrawerOpen(false)
    if (key === 'all') {
      setView('brands')
      setAccountTab('accounts')
    } else {
      setRecent(prev => [key, ...prev.filter(item => item !== key)].slice(0, 4))
      setView(prev => (prev === 'brands' ? 'accounts' : prev))
    }
  }, [])

  const goView = useCallback((next: ViewKey) => {
    setSettingsDraft(null)
    setExpandedGroups({ LINKEDIN: true })
    if (next === 'brands') {
      setBrandKey('all')
      setView('brands')
      setAccountTab('accounts')
    } else {
      setView(next)
      if (next === 'accounts') setAccountTab('accounts')
    }
    setDrawerOpen(false)
    setSwitcherOpen(false)
  }, [])

  const openSettings = useCallback((brand: PreviewBrand) => {
    setBrandKey(brand.key)
    setView('settings')
    setSettingsDraft(null)
    setRecent(prev => [brand.key, ...prev.filter(item => item !== brand.key)].slice(0, 4))
    setSwitcherOpen(false)
    setDrawerOpen(false)
  }, [])

  const openWorkspace = useCallback((brand: PreviewBrand) => {
    setBrandKey(brand.key)
    setView('accounts')
    setAccountTab('accounts')
    setExpandedGroups({ LINKEDIN: true })
    setRecent(prev => [brand.key, ...prev.filter(item => item !== brand.key)].slice(0, 4))
    setSwitcherOpen(false)
    setDrawerOpen(false)
  }, [])

  const checkConnections = useCallback(() => {
    setHealthBusy(true)
    setTimeout(() => {
      setHealthBusy(false)
      showToast('Connection health checked — identity checks do not prove publishing permission')
    }, 650)
  }, [showToast])

  const saveSettings = useCallback(() => {
    const target = settingsDraft ?? currentBrand
    if (!target) return
    setBrands(prev => prev.map(b => (b.id === target.id ? { ...target } : b)))
    setSettingsDraft(null)
    showToast(`${target.name} settings saved · preview only`)
  }, [settingsDraft, currentBrand, showToast])

  const archiveBrand = useCallback((brand: PreviewBrand) => {
    setBrands(prev => prev.map(b => (b.id === brand.id ? { ...b, isActive: false, healthLabel: 'Archived', healthTone: 'muted' } : b)))
    setSettingsDraft(null)
    setArchiveTarget(null)
    showToast(`${brand.name} archived · accounts, history and approvals preserved`)
    setBrandKey('all')
    setView('brands')
  }, [showToast])

  const reactivateBrand = useCallback((brand: PreviewBrand) => {
    setBrands(prev => prev.map(b => (b.id === brand.id ? { ...b, isActive: true, healthLabel: 'Awaiting live acceptance', healthTone: 'warn' } : b)))
    setSettingsDraft(null)
    showToast(`${brand.name} reactivated · preview only`)
  }, [showToast])

  const createBrand = useCallback((payload: { name: string; key: string; website: string; blogSource: string; color: string; voice: string; hashtags: string[] }) => {
    const created: PreviewBrand = {
      id: `brand-preview-${Date.now()}`,
      key: payload.key,
      name: payload.name,
      website: payload.website,
      blogSource: payload.blogSource,
      color: payload.color,
      voice: payload.voice,
      hashtags: payload.hashtags,
      isActive: true,
      openclawLocked: false,
      pending: 0,
      healthLabel: 'No accounts connected',
      healthTone: 'muted',
    }
    setBrands(prev => [...prev, created])
    setCreateOpen(false)
    setSettingsDraft(null)
    setBrandKey(created.key)
    setView('settings')
    setRecent(prev => [created.key, ...prev.filter(item => item !== created.key)].slice(0, 4))
    showToast(`Brand “${created.name}” created · connect and verify accounts before assigning them`)
  }, [showToast])

  const allAccountsStats = useMemo(() => computeStats(accounts), [accounts])
  const assignedAccounts = useMemo(() => accounts.filter(a => a.brandId), [accounts])
  const unassignedAccounts = useMemo(() => accounts.filter(a => !a.brandId), [accounts])
  const currentBrandAccounts = useMemo(
    () => (isAll ? assignedAccounts : accounts.filter(a => a.brandId === brandKey)),
    [isAll, assignedAccounts, accounts, brandKey],
  )
  const accountStats = useMemo(
    () => (isAll ? allAccountsStats : computeStats(accounts.filter(a => a.brandId === brandKey))),
    [isAll, allAccountsStats, accounts, brandKey],
  )

  const brandStatsByKey = useMemo(() => {
    const map: Record<string, ReturnType<typeof computeStats>> = {}
    for (const brand of brands) map[brand.key] = computeStats(accounts.filter(a => a.brandId === brand.key))
    return map
  }, [brands, accounts])

  const activeBrands = brands.filter(b => b.isActive)
  const visibleBrands = brands
    .filter(b => showArchived || b.isActive)
    .filter(b => {
      const q = brandSearch.trim().toLowerCase()
      if (!q) return true
      return b.name.toLowerCase().includes(q) || b.key.toLowerCase().includes(q) || b.website.toLowerCase().includes(q)
    })
  const pendingTotal = brands.reduce((sum, b) => sum + b.pending, 0)

  const switcherBrands = brands
    .filter(b => b.isActive)
    .filter(b => {
      const q = switcherQuery.trim().toLowerCase()
      if (!q) return true
      return b.name.toLowerCase().includes(q) || b.key.toLowerCase().includes(q) || b.website.toLowerCase().includes(q)
    })
  const recentBrands = recent.map(key => brands.find(b => b.key === key && b.isActive)).filter(Boolean) as PreviewBrand[]

  const listForAccounts = accountTab === 'unassigned' ? unassignedAccounts : currentBrandAccounts
  const platformOptions = useMemo(() => {
    const present = new Set(listForAccounts.map(a => a.platform))
    return PLATFORM_ORDER.filter(p => present.has(p))
  }, [listForAccounts])

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase()
    return listForAccounts.filter(a => {
      if (platformFilter !== 'ALL' && a.platform !== platformFilter) return false
      if (statusFilter === 'attention') {
        if (!ATTENTION_STATUSES.includes(a.status)) return false
      } else if (statusFilter !== 'ALL' && a.status !== statusFilter) return false
      if (q) {
        const brand = brands.find(b => b.key === a.brandId)
        const haystack = [a.name, a.handle ?? '', a.externalId ?? '', PLATFORM_META[a.platform].name, brand?.name ?? 'unassigned'].join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [listForAccounts, accountSearch, platformFilter, statusFilter, brands])

  const groupedAccounts = useMemo(() => {
    const map = new Map<PlatformKey, PreviewAccount[]>()
    for (const account of filteredAccounts) {
      const list = map.get(account.platform) ?? []
      list.push(account)
      map.set(account.platform, list)
    }
    return PLATFORM_ORDER.filter(p => map.has(p)).map(platform => ({ platform, accounts: map.get(platform)! }))
  }, [filteredAccounts])

  const draft = settingsDraft && currentBrand && settingsDraft.id === currentBrand.id ? settingsDraft : currentBrand
  const draftStats = draft ? (brandStatsByKey[draft.key] ?? computeStats(accounts.filter(a => a.brandId === draft.key))) : null

  const renderNav = (mobile = false) => (
    <>
      <div className={styles.navLabel}>Workspace</div>
      {NAV_ITEMS.map(item => {
        const active = view === item.view
        return (
          <button
            key={item.view}
            type="button"
            className={`${styles.navItem} ${active ? styles.navItemActive : ''}`}
            aria-current={active ? 'page' : undefined}
            title={item.label}
            onClick={() => goView(item.view)}
          >
            <span className={styles.navIcon}><Icon name={item.icon} size={18} /></span>
            <span className={styles.navText}>{item.label}</span>
            {item.view === 'compose' && isAll && <span className={styles.navHint}>Select brand</span>}
          </button>
        )
      })}
      <div className={`${styles.navLabel} ${styles.navLabelPortfolio}`}>Portfolio</div>
      <button
        type="button"
        className={`${styles.navItem} ${view === 'brands' ? styles.navItemActive : ''}`}
        aria-current={view === 'brands' ? 'page' : undefined}
        title="Brands"
        onClick={() => goView('brands')}
      >
        <span className={styles.navIcon}><Icon name="brands" size={18} /></span>
        <span className={styles.navText}>Brands</span>
        <span className={styles.navCount}>{activeBrands.length}</span>
      </button>
      {mobile && (
        <div className={styles.drawerMeta}>
          <div className={styles.userCard}>
            <span className={styles.userAvatar}>A</span>
            <div className={styles.userText}><strong>AppLabx Owner</strong><span>applabx@gmail.com</span></div>
          </div>
          <button type="button" className={styles.drawerSignOut} onClick={() => showToast('Sign out — preview only')}>
            <Icon name="signout" size={16} /> Sign out
          </button>
        </div>
      )}
    </>
  )

  const switcherButton = (compact = false) => {
    const brand = isAll ? null : currentBrand
    return (
      <button
        type="button"
        className={`${styles.brandSwitcher} ${compact ? styles.brandSwitcherCompact : ''}`}
        onClick={() => setSwitcherOpen(open => !open)}
        aria-haspopup="dialog"
        aria-expanded={switcherOpen}
        aria-label="Switch brand"
      >
        {brand ? <BrandLogo brand={brand} size={compact ? 24 : 30} /> : (
          <span className={styles.allBrandIcon} style={{ width: compact ? 24 : 30, height: compact ? 24 : 30 }}>
            <Icon name="grid" size={compact ? 13 : 15} />
          </span>
        )}
        <span className={styles.switcherText}>
          <span className={styles.switcherEyebrow}>{isAll ? 'Portfolio' : 'Brand workspace'}</span>
          <span className={styles.switcherName}>{isAll ? 'All Brands' : brand?.name}</span>
        </span>
        <span className={styles.switcherChevron}><Icon name="chevron" size={14} /></span>
      </button>
    )
  }

  const renderBrandsView = () => (
    <>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.eyebrow}>Portfolio</div>
          <h1 className={styles.pageTitle}>Brands</h1>
          <p className={styles.pageSubtitle}>
            Monitor every brand, its destinations and connection health in one place. Publishing always requires an explicitly selected brand workspace.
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
          <div className={styles.statValue}>{activeBrands.length}</div>
          <div className={styles.statHint}>{brands.length} total · {brands.length - activeBrands.length} archived</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Connected accounts</span><span className={styles.statIcon}><Icon name="accounts" size={14} /></span></div>
          <div className={styles.statValue}>{allAccountsStats.connected}</div>
          <div className={styles.statHint}>{unassignedAccounts.length} unassigned · {PLATFORM_ORDER.filter(p => accounts.some(a => a.platform === p && isConnected(a))).length} platforms</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Operational destinations</span><span className={`${styles.statIcon} ${styles.statIconGood}`}><Icon name="shield" size={14} /></span></div>
          <div className={styles.statValue}>{allAccountsStats.operational}</div>
          <div className={styles.statHint}>{allAccountsStats.awaiting} awaiting live acceptance</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Pending publications</span><span className={`${styles.statIcon} ${styles.statIconAccent}`}><Icon name="queue" size={14} /></span></div>
          <div className={styles.statValue}>{pendingTotal}</div>
          <div className={styles.statHint}>Across active brands · owner approval required</div>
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
              value={brandSearch}
              onChange={event => setBrandSearch(event.target.value)}
            />
          </label>
          {brandSearch && (
            <button type="button" className={styles.btnGhost} onClick={() => setBrandSearch('')}>Clear</button>
          )}
        </div>
        <div className={styles.toolbarRight}>
          <label className={styles.checkToggle}>
            <input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />
            <span>Show archived ({brands.length - activeBrands.length})</span>
          </label>
          <div className={styles.segmented} role="group" aria-label="Brand layout">
            <button type="button" className={brandMode === 'table' ? styles.segmentedActive : ''} onClick={() => setBrandMode('table')} title="Table view">
              <Icon name="list" size={14} /> <span>Table</span>
            </button>
            <button type="button" className={brandMode === 'cards' ? styles.segmentedActive : ''} onClick={() => setBrandMode('cards')} title="Card view">
              <Icon name="grid" size={14} /> <span>Cards</span>
            </button>
          </div>
        </div>
      </div>

      {visibleBrands.length === 0 ? (
        <div className={styles.emptyState}>
          <span className={styles.emptyIcon}><Icon name="search" size={20} /></span>
          <strong>No brands found</strong>
          <p>Try a different search or include archived brands.</p>
          <button type="button" className={styles.btnSecondary} onClick={() => { setBrandSearch(''); setShowArchived(true) }}>Reset filters</button>
        </div>
      ) : brandMode === 'table' ? (
        <>
          <div className={styles.tableCard}>
            <table className={styles.brandTable}>
              <thead>
                <tr>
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
                {visibleBrands.map(brand => {
                  const stats = brandStatsByKey[brand.key] ?? computeStats([])
                  return (
                    <tr key={brand.id} className={brand.isActive ? '' : styles.archivedRow}>
                      <td>
                        <button type="button" className={styles.brandCellBtn} onClick={() => openWorkspace(brand)} title={`Open ${brand.name} workspace`}>
                          <BrandLogo brand={brand} size={34} />
                          <span className={styles.brandCellText}>
                            <span className={styles.brandNameLine}>
                              {brand.name}
                              {!brand.isActive && <span className={styles.archivedPill}>Archived</span>}
                            </span>
                            <span className={styles.brandKeyLine}>
                              {brand.key}
                              {brand.openclawLocked && <span title="Verified OpenClaw mapping"><Icon name="lock" size={11} /></span>}
                            </span>
                          </span>
                        </button>
                      </td>
                      <td>
                        {brand.website ? (
                          <span className={styles.websiteCell}><Icon name="link" size={12} />{cleanWebsite(brand.website)}</span>
                        ) : <span className={styles.muted}>No website set</span>}
                      </td>
                      <td>
                        <div className={styles.accountCell}>
                          <strong>{brand.isActive ? stats.connected : 0}</strong>
                          <span>{brand.isActive ? `${stats.operational} operational` : '—'}</span>
                        </div>
                      </td>
                      <td>
                        {brand.isActive && stats.platformList.length > 0 ? (
                          <div className={styles.platformStack} title={stats.platformList.map(p => PLATFORM_META[p].name).join(', ')}>
                            {stats.platformList.slice(0, 5).map(platform => (
                              <span key={platform} className={styles.platformMini} style={{ background: PLATFORM_META[platform].tint, color: PLATFORM_META[platform].color }}>
                                <PlatformIcon platform={platform} size={13} />
                              </span>
                            ))}
                            {stats.platformList.length > 5 && <span className={styles.platformMore}>+{stats.platformList.length - 5}</span>}
                          </div>
                        ) : <span className={styles.muted}>—</span>}
                      </td>
                      <td>
                        <span className={`${styles.healthCell} ${styles[`health_${brand.isActive ? brand.healthTone : 'muted'}`]}`}>
                          <span className={styles.healthDot} />
                          {brand.isActive ? brand.healthLabel : 'Archived'}
                        </span>
                      </td>
                      <td className={styles.alignRight}>
                        {brand.pending > 0 ? <span className={styles.pendingPill}>{brand.pending}</span> : <span className={styles.muted}>0</span>}
                      </td>
                      <td className={styles.rowActionCell}>
                        <button type="button" className={styles.rowManageBtn} onClick={() => openSettings(brand)}>
                          Manage brand <Icon name="chevronRight" size={13} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className={styles.mobileBrandList}>
            {visibleBrands.map(brand => {
              const stats = brandStatsByKey[brand.key] ?? computeStats([])
              return (
                <article key={brand.id} className={`${styles.mobileBrandCard} ${brand.isActive ? '' : styles.archivedCard}`}>
                  <div className={styles.mobileBrandHead}>
                    <BrandLogo brand={brand} size={36} />
                    <div className={styles.mobileBrandTitle}>
                      <strong>{brand.name}</strong>
                      <span>{brand.website ? cleanWebsite(brand.website) : brand.key}</span>
                    </div>
                    <span className={`${styles.healthDot} ${styles[`dot_${brand.isActive ? brand.healthTone : 'muted'}`]}`} />
                  </div>
                  <div className={styles.mobileBrandStats}>
                    <div><strong>{brand.isActive ? stats.connected : 0}</strong><span>Connected</span></div>
                    <div><strong>{brand.isActive ? stats.operational : 0}</strong><span>Operational</span></div>
                    <div><strong>{brand.pending}</strong><span>Pending</span></div>
                  </div>
                  <div className={styles.mobileBrandFoot}>
                    <span className={`${styles.healthCell} ${styles[`health_${brand.isActive ? brand.healthTone : 'muted'}`]}`}>
                      <span className={styles.healthDot} />{brand.isActive ? brand.healthLabel : 'Archived'}
                    </span>
                    <button type="button" className={styles.rowManageBtn} onClick={() => openSettings(brand)}>
                      Manage <Icon name="chevronRight" size={13} />
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        </>
      ) : (
        <div className={styles.brandCardsGrid}>
          {visibleBrands.map(brand => {
            const stats = brandStatsByKey[brand.key] ?? computeStats([])
            return (
              <article key={brand.id} className={`${styles.brandCard} ${brand.isActive ? '' : styles.archivedCard}`}>
                <div className={styles.brandCardHead}>
                  <BrandLogo brand={brand} size={40} />
                  <div className={styles.brandCardTitle}>
                    <strong>{brand.name}</strong>
                    <span>{brand.website ? cleanWebsite(brand.website) : `Key: ${brand.key}`}</span>
                  </div>
                  {!brand.isActive && <span className={styles.archivedPill}>Archived</span>}
                </div>
                <div className={styles.brandCardStats}>
                  <div><strong>{brand.isActive ? stats.connected : 0}</strong><span>Accounts</span></div>
                  <div><strong>{brand.isActive ? stats.operational : 0}</strong><span>Operational</span></div>
                  <div><strong>{brand.pending}</strong><span>Pending</span></div>
                </div>
                <div className={styles.brandCardPlatforms}>
                  {brand.isActive && stats.platformList.length > 0 ? stats.platformList.slice(0, 7).map(platform => (
                    <span key={platform} className={styles.platformMini} style={{ background: PLATFORM_META[platform].tint, color: PLATFORM_META[platform].color }}>
                      <PlatformIcon platform={platform} size={13} />
                    </span>
                  )) : <span className={styles.muted}>No connected platforms</span>}
                </div>
                <div className={styles.brandCardHealth}>
                  <span className={`${styles.healthCell} ${styles[`health_${brand.isActive ? brand.healthTone : 'muted'}`]}`}>
                    <span className={styles.healthDot} />{brand.isActive ? brand.healthLabel : 'Archived'}
                  </span>
                </div>
                <div className={styles.brandCardActions}>
                  <button type="button" className={styles.btnSecondarySm} disabled={!brand.isActive} onClick={() => openWorkspace(brand)}>Open workspace</button>
                  <button type="button" className={styles.btnGhostSm} onClick={() => openSettings(brand)}>Manage brand <Icon name="chevronRight" size={12} /></button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </>
  )

  const renderAccountRow = (account: PreviewAccount) => {
    const platform = PLATFORM_META[account.platform]
    const brand = brands.find(b => b.key === account.brandId)
    const handle = formatHandle(account)
    return (
      <div key={account.id} className={styles.accountRow}>
        <span className={styles.accountAvatar} style={{ background: platform.tint, color: platform.color }}>
          {account.avatarUrl ? <img src={account.avatarUrl} alt="" /> : initials(account.name)}
        </span>
        <div className={styles.accountMain}>
          <div className={styles.accountTitleLine}>
            <span className={styles.accountName}>{account.name}</span>
            {isAll && brand && accountTab === 'accounts' && <span className={styles.brandPill}>{brand.name}</span>}
          </div>
          <div className={styles.accountSub}>
            {handle && <span>{handle}</span>}
            {account.accountType !== 'PERSONAL' && <span>{account.accountType.charAt(0) + account.accountType.slice(1).toLowerCase()}</span>}
            {account.externalId && <span>ID {account.externalId}</span>}
          </div>
          {account.note && <div className={styles.accountNote}>{account.note}</div>}
        </div>
        <div className={styles.accountStatus}><StatusBadge status={account.status} small /></div>
        <div className={styles.accountActionCell}>
          <button
            type="button"
            className={`${styles.rowActionBtn} ${account.status === 'expired' ? styles.rowActionWarn : ''}`}
            onClick={() => showToast(`${account.name} · ${accountActionLabel(account.status)} — preview action`)}
          >
            {accountActionLabel(account.status)}
          </button>
        </div>
      </div>
    )
  }

  const renderUnassignedView = () => (
    <>
      <div className={styles.noticeCard}>
        <span className={styles.noticeIcon}><Icon name="info" size={16} /></span>
        <div>
          <strong>Unassigned accounts have no verified brand mapping.</strong>
          <p>Postify never assigns accounts by similar names. Verify ownership against the provider and an OpenClaw brand mapping before assigning an account.</p>
        </div>
      </div>
      {filteredAccounts.length === 0 ? (
        <div className={styles.emptyState}>
          <span className={styles.emptyIcon}><Icon name="accounts" size={20} /></span>
          <strong>No unassigned accounts match</strong>
          <p>Clear the search or filters to see all unassigned accounts.</p>
        </div>
      ) : (
        <div className={styles.accountsCard}>
          {filteredAccounts.map(account => {
            const platform = PLATFORM_META[account.platform]
            const handle = formatHandle(account)
            return (
              <div key={account.id} className={styles.unassignedRow}>
                <span className={styles.accountAvatar} style={{ background: platform.tint, color: platform.color }}>
                  {initials(account.name)}
                </span>
                <div className={styles.accountMain}>
                  <div className={styles.accountTitleLine}>
                    <span className={styles.accountName}>{account.name}</span>
                    <span className={styles.unassignedPill}>Unassigned</span>
                  </div>
                  <div className={styles.accountSub}>
                    <span>{platform.name}</span>
                    {handle && <span>{handle}</span>}
                    {account.externalId && <span>ID {account.externalId}</span>}
                  </div>
                  {account.note && <div className={styles.accountNote}>{account.note}</div>}
                </div>
                <div className={styles.accountStatus}><StatusBadge status={account.status} small /></div>
                <div className={styles.accountActionCell}>
                  <button
                    type="button"
                    className={styles.btnSecondarySm}
                    onClick={() => showToast(`${account.name} · verify identity before assigning to a brand — preview`)}
                  >
                    Verify &amp; assign
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </>
  )

  const renderAccountsView = () => {
    const hasFilters = Boolean(accountSearch.trim()) || platformFilter !== 'ALL' || statusFilter !== 'ALL'
    return (
      <>
        <div className={styles.pageHeader}>
          <div>
            <div className={styles.eyebrow}>{isAll ? 'Portfolio' : `${currentBrand?.name} workspace`}</div>
            <h1 className={styles.pageTitle}>Accounts</h1>
            <p className={styles.pageSubtitle}>
              {accountTab === 'unassigned'
                ? 'Accounts without a verified brand mapping. Ownership must be verified before assignment.'
                : isAll
                  ? 'Connected accounts across the portfolio. Select a brand workspace to connect accounts or publish.'
                  : `Connected destinations and publishing readiness for ${currentBrand?.name}.`}
            </p>
          </div>
          <div className={styles.headerActions}>
            <button type="button" className={styles.btnSecondary} onClick={checkConnections} disabled={healthBusy}>
              <Icon name="refresh" size={14} /> {healthBusy ? 'Checking…' : 'Check connections'}
            </button>
            <button
              type="button"
              className={styles.btnPrimary}
              disabled={isAll}
              title={isAll ? 'Select a brand workspace first' : `Add account to ${currentBrand?.name}`}
              onClick={() => showToast(`Add account · scoped to ${currentBrand?.name} — preview`)}
            >
              <Icon name="plus" size={15} /> Add account
            </button>
          </div>
        </div>

        {isAll && (
          <div className={styles.infoBanner}>
            <span className={styles.noticeIcon}><Icon name="info" size={15} /></span>
            <span><strong>All Brands is view-only for publishing.</strong> Select a brand workspace to add accounts, compose, schedule or publish.</span>
          </div>
        )}

        <div className={styles.statGrid}>
          <div className={styles.statCard}>
            <div className={styles.statTop}><span>Connected accounts</span><span className={styles.statIcon}><Icon name="accounts" size={14} /></span></div>
            <div className={styles.statValue}>{accountStats.connected}</div>
            <div className={styles.statHint}>{accountStats.platforms} platform{accountStats.platforms === 1 ? '' : 's'} connected</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statTop}><span>Operational destinations</span><span className={`${styles.statIcon} ${styles.statIconGood}`}><Icon name="shield" size={14} /></span></div>
            <div className={styles.statValue}>{accountStats.operational}</div>
            <div className={styles.statHint}>Live publishing and safeguards verified</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statTop}><span>Awaiting live acceptance</span><span className={`${styles.statIcon} ${styles.statIconAccent}`}><Icon name="sparkles" size={14} /></span></div>
            <div className={styles.statValue}>{accountStats.awaiting}</div>
            <div className={styles.statHint}>Connected &amp; verified, first live post pending</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statTop}><span>Needs attention</span><span className={`${styles.statIcon} ${styles.statIconWarn}`}><Icon name="alert" size={14} /></span></div>
            <div className={styles.statValue}>{accountStats.attention}</div>
            <div className={styles.statHint}>Action, access or setup required</div>
          </div>
        </div>

        <div className={styles.tabsRow}>
          <div className={styles.tabs}>
            <button
              type="button"
              className={`${styles.tab} ${accountTab === 'accounts' ? styles.tabActive : ''}`}
              onClick={() => { setAccountTab('accounts'); setExpandedGroups({ LINKEDIN: true }) }}
            >
              {isAll ? 'Assigned accounts' : 'Connected accounts'} <span>{currentBrandAccounts.filter(isConnected).length}</span>
            </button>
            <button
              type="button"
              className={`${styles.tab} ${accountTab === 'unassigned' ? styles.tabActive : ''}`}
              onClick={() => { setAccountTab('unassigned'); setExpandedGroups({ LINKEDIN: true }) }}
            >
              Unassigned accounts <span>{unassignedAccounts.length}</span>
            </button>
          </div>
          <span className={styles.tabHint}>OAuth connection does not imply operational status.</span>
        </div>

        <div className={styles.toolbarCard}>
          <div className={styles.toolbarLeft}>
            <label className={styles.searchBox}>
              <Icon name="search" size={15} />
              <input
                type="search"
                placeholder="Search accounts, handles or IDs…"
                aria-label="Search accounts"
                value={accountSearch}
                onChange={event => setAccountSearch(event.target.value)}
              />
            </label>
          </div>
          <div className={styles.toolbarRight}>
            <select
              className={styles.filterSelect}
              aria-label="Filter by platform"
              value={platformFilter}
              onChange={event => setPlatformFilter(event.target.value)}
            >
              <option value="ALL">All platforms</option>
              {platformOptions.map(platform => <option key={platform} value={platform}>{PLATFORM_META[platform].name}</option>)}
            </select>
            <select
              className={styles.filterSelect}
              aria-label="Filter by status"
              value={statusFilter}
              onChange={event => setStatusFilter(event.target.value)}
            >
              <option value="ALL">All statuses</option>
              <option value="operational">Operational</option>
              <option value="awaiting_live">Awaiting live acceptance</option>
              <option value="connected">Connected</option>
              <option value="attention">Needs attention</option>
            </select>
            {hasFilters && (
              <button
                type="button"
                className={styles.btnGhost}
                onClick={() => { setAccountSearch(''); setPlatformFilter('ALL'); setStatusFilter('ALL') }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {accountTab === 'unassigned' ? renderUnassignedView() : groupedAccounts.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIcon}><Icon name="search" size={20} /></span>
            <strong>No accounts match these filters</strong>
            <p>Adjust the search, platform or status filter to see more accounts.</p>
            {hasFilters && (
              <button type="button" className={styles.btnSecondary} onClick={() => { setAccountSearch(''); setPlatformFilter('ALL'); setStatusFilter('ALL') }}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className={styles.groupsList}>
            {groupedAccounts.map(group => {
              const meta = PLATFORM_META[group.platform]
              const expanded = Boolean(expandedGroups[group.platform])
              const statuses = uniqueStatuses(group.accounts)
              const connectedCount = group.accounts.filter(isConnected).length
              return (
                <article key={group.platform} className={styles.platformGroup}>
                  <button
                    type="button"
                    className={styles.groupHeader}
                    aria-expanded={expanded}
                    onClick={() => setExpandedGroups(prev => ({ ...prev, [group.platform]: !expanded }))}
                  >
                    <span className={styles.platformBadge} style={{ background: meta.tint, color: meta.color }}>
                      <PlatformIcon platform={group.platform} size={17} />
                    </span>
                    <span className={styles.groupTitle}>
                      <strong>{meta.name}</strong>
                      <small>{groupSummary(group.accounts)}</small>
                    </span>
                    <span className={styles.groupBadges}>
                      {statuses.slice(0, 2).map(status => (
                        <StatusBadge key={status} status={status} count={group.accounts.filter(a => a.status === status).length} small />
                      ))}
                    </span>
                    <span className={styles.groupCount}>{group.accounts.length}</span>
                    <span className={`${styles.groupChevron} ${expanded ? styles.groupChevronOpen : ''}`}>
                      <Icon name="chevron" size={15} />
                    </span>
                  </button>
                  {expanded && (
                    <div className={styles.groupBody}>
                      {group.accounts.map(renderAccountRow)}
                      <div className={styles.groupFooter}>
                        <span>{connectedCount} connected destination{connectedCount === 1 ? '' : 's'} in this platform group</span>
                        <button
                          type="button"
                          className={styles.groupAddBtn}
                          disabled={isAll}
                          onClick={() => showToast(`Add ${meta.name} account${isAll ? '' : ` to ${currentBrand?.name}`} — preview`)}
                        >
                          <Icon name="plus" size={13} /> Add {meta.name} account
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}

        <div className={styles.statusLegend}>
          <span className={styles.legendTitle}>Status key</span>
          {(['operational', 'awaiting_live', 'connected', 'expired', 'externally_blocked', 'setup_required', 'owner_action'] as AccountStatus[]).map(status => (
            <StatusBadge key={status} status={status} small />
          ))}
        </div>
      </>
    )
  }

  const renderSettingsView = () => {
    if (!draft) return null
    const stats = draftStats ?? computeStats([])
    const patch = (value: Partial<PreviewBrand>) => setSettingsDraft(prev => {
      const base = prev && currentBrand && prev.id === currentBrand.id ? prev : currentBrand
      return base ? { ...base, ...value } : prev
    })
    return (
      <>
        <button type="button" className={styles.backLink} onClick={() => { setBrandKey('all'); setView('brands') }}>
          <Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} /> Brands
        </button>
        <div className={styles.pageHeader}>
          <div className={styles.settingsTitleRow}>
            <BrandLogo brand={draft} size={44} />
            <div>
              <div className={styles.eyebrow}>Brand settings</div>
              <h1 className={styles.pageTitle}>Manage {draft.name}</h1>
              <p className={styles.pageSubtitle}>Identity, content sources and publishing safeguards for this brand only.</p>
            </div>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.btnSecondary}
              onClick={() => { setSettingsDraft(null); showToast('Changes discarded — preview') }}
            >
              Cancel
            </button>
            <button type="button" className={styles.btnPrimary} onClick={saveSettings}>
              <Icon name="save" size={14} /> Save changes
            </button>
          </div>
        </div>

        {!draft.isActive && (
          <div className={styles.archiveBanner}>
            <span className={styles.noticeIcon}><Icon name="archive" size={15} /></span>
            <span><strong>This brand is archived.</strong> It is hidden from the brand switcher and portfolio, while accounts, history and approvals remain preserved.</span>
          </div>
        )}

        <div className={styles.settingsGrid}>
          <div className={styles.settingsMain}>
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>Brand identity</h2>
                  <p>Shown in the brand switcher, portfolio and brand-scoped workspaces.</p>
                </div>
              </div>

              <div className={styles.logoRow}>
                <BrandLogo brand={draft} size={56} />
                <div>
                  <button type="button" className={styles.btnSecondarySm} onClick={() => showToast('Logo upload — preview only')}>
                    <Icon name="upload" size={13} /> Replace logo
                  </button>
                  <p className={styles.fieldHint}>PNG or SVG, square, at least 128 × 128 px. Original brand logo is preserved.</p>
                </div>
              </div>

              <div className={styles.formGrid2}>
                <label className={styles.field}>
                  <span>Brand name</span>
                  <input value={draft.name} onChange={event => patch({ name: event.target.value })} />
                </label>
                <label className={styles.field}>
                  <span>Brand key <em>immutable</em></span>
                  <div className={styles.inputWithIcon}>
                    <input value={draft.key} disabled />
                    <Icon name="lock" size={14} />
                  </div>
                  <small>Permanent ID used by OpenClaw mappings. Cannot be changed.</small>
                </label>
                <label className={styles.field}>
                  <span>Website</span>
                  <input value={draft.website} placeholder="https://brand.com" onChange={event => patch({ website: event.target.value })} />
                </label>
                <label className={styles.field}>
                  <span>Blog / RSS source</span>
                  <input value={draft.blogSource ?? ''} placeholder="https://blog.brand.com/feed/" onChange={event => patch({ blogSource: event.target.value })} />
                </label>
              </div>

              <div className={styles.field}>
                <span>Brand colour</span>
                <div className={styles.colorRow}>
                  {COLOR_SWATCHES.map(color => (
                    <button
                      key={color}
                      type="button"
                      className={`${styles.colorSwatch} ${draft.color.toLowerCase() === color.toLowerCase() ? styles.colorSwatchActive : ''}`}
                      style={{ background: color }}
                      aria-label={`Select colour ${color}`}
                      onClick={() => patch({ color })}
                    />
                  ))}
                  <label className={styles.colorCustom}>
                    <span className={styles.colorCustomDot} style={{ background: draft.color }} />
                    <input type="text" value={draft.color} onChange={event => patch({ color: event.target.value })} aria-label="Brand colour hex" />
                  </label>
                </div>
              </div>

              <label className={styles.field}>
                <span>Brand voice</span>
                <textarea rows={3} value={draft.voice} onChange={event => patch({ voice: event.target.value })} />
                <small>Used as brand context for caption generation. Keep it short and specific.</small>
              </label>

              <label className={styles.field}>
                <span>Default hashtags</span>
                <input
                  value={draft.hashtags.join(' ')}
                  placeholder="#Brand #Topic"
                  onChange={event => patch({ hashtags: event.target.value.split(/\s+/).map(item => item.trim()).filter(Boolean) })}
                />
                {draft.hashtags.length > 0 && (
                  <span className={styles.tagRow}>
                    {draft.hashtags.map(tag => <span key={tag} className={styles.tag}>{tag.startsWith('#') ? tag : `#${tag}`}</span>)}
                  </span>
                )}
              </label>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>Publishing &amp; safeguards</h2>
                  <p>Synced with the OpenClaw internal brand allowlist. Locked safeguards cannot be disabled here.</p>
                </div>
                <span className={styles.lockedPill}><Icon name="lock" size={11} /> OpenClaw synced</span>
              </div>
              <div className={styles.safeguardList}>
                {[
                  { title: 'Mandatory owner approval', desc: 'Every publication requires explicit approval bound to caption, media and destination.', icon: 'check' as NavIconName },
                  { title: 'Exact URL + 14-day semantic dedup', desc: 'Exact article URLs and materially similar recent captions are blocked or held for review.', icon: 'shield' as NavIconName },
                  { title: 'Stage A / Stage B verification', desc: 'Fresh provider history is checked before review and again immediately before publishing.', icon: 'refresh' as NavIconName },
                  { title: 'Hold-by-default when history is unreliable', desc: 'Missing, stale or incomplete provider history blocks publishing until coverage is restored.', icon: 'alert' as NavIconName },
                ].map(item => (
                  <div key={item.title} className={styles.safeguardRow}>
                    <span className={styles.safeguardIcon}><Icon name={item.icon} size={15} /></span>
                    <div className={styles.safeguardText}>
                      <strong>{item.title}</strong>
                      <span>{item.desc}</span>
                    </div>
                    <span className={styles.lockSwitch} aria-label="Locked on"><span /></span>
                  </div>
                ))}
              </div>
              <div className={styles.hostGrid}>
                <div>
                  <span className={styles.hostLabel}>Article hosts</span>
                  <div className={styles.hostChips}>
                    <span className={styles.hostChip}><Icon name="lock" size={10} /> {draft.key === 'applabx' ? 'blog.applabx.com' : draft.key === '9cv9' ? 'blog.9cv9.com' : cleanWebsite(draft.website || 'not-configured')}</span>
                  </div>
                </div>
                <div>
                  <span className={styles.hostLabel}>Media hosts</span>
                  <div className={styles.hostChips}>
                    <span className={styles.hostChip}>res.cloudinary.com</span>
                    <span className={styles.hostChip}>{draft.key === 'applabx' ? 'blog.applabx.com' : draft.key === '9cv9' ? 'blog.9cv9.com' : 'brand host'}</span>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <aside className={styles.settingsSide}>
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div><h2>Brand health</h2><p>Current destination readiness.</p></div>
              </div>
              <div className={styles.healthList}>
                <div><span>Connected accounts</span><strong>{stats.connected}</strong></div>
                <div><span>Operational destinations</span><strong>{stats.operational}</strong></div>
                <div><span>Awaiting live acceptance</span><strong>{stats.awaiting}</strong></div>
                <div><span>Needs attention</span><strong>{stats.attention}</strong></div>
                <div><span>Pending publications</span><strong>{draft.pending}</strong></div>
              </div>
              {stats.platformList.length > 0 && (
                <div className={styles.healthPlatforms}>
                  {stats.platformList.map(platform => (
                    <span key={platform} className={styles.healthPlatform} style={{ background: PLATFORM_META[platform].tint, color: PLATFORM_META[platform].color }}>
                      <PlatformIcon platform={platform} size={13} /> {PLATFORM_META[platform].name}
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div><h2>OpenClaw mapping</h2><p>Shared identity and publishing contract.</p></div>
              </div>
              <div className={styles.mappingList}>
                <div><span>Brand ID</span><code>{draft.key}</code></div>
                <div><span>Registry</span><span className={styles.mappingLocked}><Icon name="lock" size={11} /> {draft.openclawLocked ? 'Verified & locked' : 'Not yet mapped'}</span></div>
                <div><span>Account mappings</span><span>{stats.connected} verified</span></div>
              </div>
              <div className={styles.mappingNote}>
                <Icon name="shield" size={15} />
                <span>Changing a brand assignment never silently changes existing pending publication destinations. Approvals remain bound to their original account ID and URL.</span>
              </div>
            </section>

            <section className={`${styles.panel} ${styles.dangerPanel}`}>
              <div className={styles.panelHead}>
                <div><h2>Archive brand</h2><p>Hide from switcher and portfolio. Accounts stay connected; history and approvals are preserved.</p></div>
              </div>
              {draft.isActive ? (
                <button type="button" className={styles.btnDanger} onClick={() => setArchiveTarget(draft)}>
                  <Icon name="archive" size={14} /> Archive brand
                </button>
              ) : (
                <button type="button" className={styles.btnPrimary} onClick={() => reactivateBrand(draft)}>
                  <Icon name="refresh" size={14} /> Reactivate brand
                </button>
              )}
            </section>
          </aside>
        </div>
      </>
    )
  }

  const renderModuleView = () => {
    if (view === 'brands' || view === 'accounts' || view === 'settings') return null
    const meta = VIEW_TITLES[view]
    const brand = isAll ? null : currentBrand
    if (view === 'compose') {
      if (!brand) {
        return (
          <>
            <div className={styles.pageHeader}>
              <div>
                <div className={styles.eyebrow}>Portfolio</div>
                <h1 className={styles.pageTitle}>Compose</h1>
                <p className={styles.pageSubtitle}>Publishing requires an explicitly selected brand workspace.</p>
              </div>
            </div>
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}><Icon name="compose" size={20} /></span>
              <strong>Select a brand to compose</strong>
              <p>All Brands is for monitoring and administration only. Choose a brand from the switcher to open its scoped composer.</p>
              <button type="button" className={styles.btnPrimary} onClick={() => setSwitcherOpen(true)}>Choose a brand</button>
            </div>
          </>
        )
      }
      const stats = computeStats(accounts.filter(a => a.brandId === brand.key))
      return (
        <>
          <div className={styles.pageHeader}>
            <div>
              <div className={styles.eyebrow}>{brand.name} workspace</div>
              <h1 className={styles.pageTitle}>Compose</h1>
              <p className={styles.pageSubtitle}>Brand-scoped publishing for {brand.name}. Preview only — publishing is disabled.</p>
            </div>
          </div>
          <div className={styles.moduleTwoCol}>
            <section className={styles.panel}>
              <div className={styles.composerScope}>
                <BrandLogo brand={brand} size={26} />
                <span><strong>Publishing as {brand.name}</strong><small>{stats.connected} connected account{stats.connected === 1 ? '' : 's'} · {stats.platforms} platform{stats.platforms === 1 ? '' : 's'}</small></span>
              </div>
              <textarea className={styles.composerArea} rows={5} placeholder={`Write a ${brand.name} update…`} aria-label="Post text preview" />
              <div className={styles.composerFooter}>
                <span className={styles.composerHint}>Only destinations verified for {brand.name} can be selected.</span>
                <div className={styles.headerActions}>
                  <button type="button" className={styles.btnSecondary} onClick={() => showToast('Scheduling is disabled in the preview')}>Schedule</button>
                  <button type="button" className={styles.btnPrimary} onClick={() => showToast('Publishing is disabled in the design preview')}>Publish now</button>
                </div>
              </div>
            </section>
            <aside className={styles.panel}>
              <div className={styles.panelHead}><div><h2>Brand context</h2><p>Applied to captions and validation.</p></div></div>
              <div className={styles.contextBlock}><span>Website</span><strong>{cleanWebsite(brand.website)}</strong></div>
              <div className={styles.contextBlock}><span>Brand voice</span><p>{brand.voice}</p></div>
              <div className={styles.contextBlock}><span>Default hashtags</span><div className={styles.tagRow}>{brand.hashtags.map(tag => <span key={tag} className={styles.tag}>{tag}</span>)}</div></div>
            </aside>
          </div>
        </>
      )
    }
    const stats = isAll ? allAccountsStats : computeStats(accounts.filter(a => a.brandId === brand?.key))
    return (
      <>
        <div className={styles.pageHeader}>
          <div>
            <div className={styles.eyebrow}>{brand ? `${brand.name} workspace` : 'Portfolio'}</div>
            <h1 className={styles.pageTitle}>{meta.title}</h1>
            <p className={styles.pageSubtitle}>{meta.subtitle}</p>
          </div>
        </div>
        <div className={styles.modulePlaceholder}>
          <span className={styles.emptyIcon}><Icon name={meta.icon} size={20} /></span>
          <strong>{meta.title} is scoped to {brand ? brand.name : 'the selected brand'}</strong>
          <p>
            This preview focuses on the brand switcher, portfolio, Accounts redesign and brand settings. Existing {meta.title.toLowerCase()} functionality will read the same selected brand context and enforce brand isolation server-side.
          </p>
          <div className={styles.moduleMetricRow}>
            <span><strong>{stats.connected}</strong> connected accounts</span>
            <span><strong>{stats.operational}</strong> operational destinations</span>
            <span><strong>{stats.awaiting}</strong> awaiting live acceptance</span>
          </div>
        </div>
      </>
    )
  }

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar} aria-label="Sidebar">
        <div className={styles.sidebarBrand}>
          <span className={styles.postifyMark}>P</span>
          <span className={styles.postifyWord}>Postify</span>
        </div>
        {switcherButton()}
        <nav className={styles.nav} aria-label="Primary navigation">{renderNav()}</nav>
        <div className={styles.sidebarFooter}>
          <button type="button" className={styles.footerLink} onClick={() => showToast('Privacy policy — preview')}>
            <span className={styles.navIcon}><Icon name="privacy" size={16} /></span>
            <span className={styles.navText}>Privacy policy</span>
          </button>
          <div className={styles.userCard}>
            <span className={styles.userAvatar}>A</span>
            <div className={styles.userText}><strong>AppLabx Owner</strong><span>applabx@gmail.com</span></div>
          </div>
          <button type="button" className={styles.footerLink} onClick={() => showToast('Sign out — preview only')}>
            <span className={styles.navIcon}><Icon name="signout" size={16} /></span>
            <span className={styles.navText}>Sign out</span>
          </button>
        </div>
      </aside>

      <header className={styles.mobileTopbar}>
        <button type="button" className={styles.iconBtn} aria-label="Open navigation" onClick={() => setDrawerOpen(true)}>
          <Icon name="menu" size={20} />
        </button>
        <div className={styles.mobileBrand}><span className={styles.postifyMarkSm}>P</span><span>Postify</span></div>
        {switcherButton(true)}
      </header>

      {drawerOpen && (
        <>
          <div className={styles.drawerBackdrop} onClick={() => setDrawerOpen(false)} />
          <aside className={styles.drawer} aria-label="Mobile navigation">
            <div className={styles.drawerHead}>
              <div className={styles.sidebarBrand}><span className={styles.postifyMark}>P</span><span className={styles.postifyWord}>Postify</span></div>
              <button type="button" className={styles.iconBtn} aria-label="Close navigation" onClick={() => setDrawerOpen(false)}>
                <Icon name="close" size={19} />
              </button>
            </div>
            {switcherButton()}
            <nav className={styles.nav} aria-label="Mobile primary navigation">{renderNav(true)}</nav>
          </aside>
        </>
      )}

      {switcherOpen && (
        <>
          <div className={styles.popoverBackdrop} onClick={() => { setSwitcherOpen(false); setSwitcherQuery('') }} />
          <div className={styles.switcherPopover} role="dialog" aria-label="Switch brand">
            <div className={styles.switcherSearch}>
              <Icon name="search" size={15} />
              <input
                autoFocus
                type="search"
                placeholder="Search brands…"
                aria-label="Search brands in switcher"
                value={switcherQuery}
                onChange={event => setSwitcherQuery(event.target.value)}
              />
              <button type="button" className={styles.switcherClose} aria-label="Close brand switcher" onClick={() => { setSwitcherOpen(false); setSwitcherQuery('') }}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className={styles.switcherScroll}>
              {!switcherQuery && recentBrands.length > 0 && (
                <>
                  <div className={styles.switcherLabel}>Recently selected</div>
                  <div className={styles.recentRow}>
                    {recentBrands.map(brand => (
                      <button key={brand.key} type="button" className={`${styles.recentChip} ${brandKey === brand.key ? styles.recentChipActive : ''}`} onClick={() => chooseBrand(brand.key)}>
                        <BrandLogo brand={brand} size={18} />
                        <span>{brand.name}</span>
                      </button>
                    ))}
                  </div>
                  <div className={styles.switcherDivider} />
                </>
              )}
              <button
                type="button"
                className={`${styles.switcherItem} ${isAll ? styles.switcherItemActive : ''}`}
                onClick={() => chooseBrand('all')}
              >
                <span className={styles.allBrandIcon}><Icon name="grid" size={15} /></span>
                <span className={styles.switcherItemText}>
                  <strong>All Brands</strong>
                  <small>Portfolio view · monitoring &amp; administration</small>
                </span>
                <span className={styles.viewOnlyPill}>View only</span>
              </button>
              <div className={styles.switcherDivider} />
              <div className={styles.switcherLabel}>Brands <span>{switcherBrands.length}</span></div>
              {switcherBrands.length === 0 ? (
                <div className={styles.switcherEmpty}>No brands match “{switcherQuery}”.</div>
              ) : switcherBrands.map(brand => {
                const stats = brandStatsByKey[brand.key] ?? computeStats([])
                const active = brandKey === brand.key
                return (
                  <button key={brand.id} type="button" className={`${styles.switcherItem} ${active ? styles.switcherItemActive : ''}`} onClick={() => chooseBrand(brand.key)}>
                    <BrandLogo brand={brand} size={26} />
                    <span className={styles.switcherItemText}>
                      <strong>{brand.name}</strong>
                      <small>{stats.connected} connected · {stats.operational} operational</small>
                    </span>
                    {active && <span className={styles.switcherCheck}><Icon name="check" size={14} /></span>}
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              className={styles.switcherFooter}
              onClick={() => { setSwitcherOpen(false); setBrandKey('all'); setView('brands'); setAccountTab('accounts'); setDrawerOpen(false) }}
            >
              <Icon name="settings" size={14} /> Manage Brands <Icon name="chevronRight" size={13} style={{ marginLeft: 'auto' }} />
            </button>
          </div>
        </>
      )}

      <main className={styles.main}>
        <div className={styles.previewLine}>
          <span className={styles.previewBadge}>Design preview · sample data</span>
          <span className={styles.previewLabel}>POSTIFY-BRAND-UX-01</span>
        </div>
        {view === 'brands' && renderBrandsView()}
        {view === 'accounts' && renderAccountsView()}
        {view === 'settings' && renderSettingsView()}
        {view === 'compose' && renderModuleView()}
        {(view === 'calendar' || view === 'queue' || view === 'history' || view === 'analytics') && renderModuleView()}
      </main>

      {createOpen && (
        <CreateBrandModal
          existingKeys={brands.map(b => b.key)}
          onClose={() => setCreateOpen(false)}
          onCreate={createBrand}
        />
      )}

      {archiveTarget && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setArchiveTarget(null)}>
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="archive-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.modalIconWarn}><Icon name="archive" size={18} /></span>
              <div>
                <h2 id="archive-title">Archive {archiveTarget.name}?</h2>
                <p>The brand is hidden from the switcher and portfolio. Connected accounts remain connected; publication history, approvals and OpenClaw mappings are preserved.</p>
              </div>
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setArchiveTarget(null)}>Cancel</button>
              <button type="button" className={styles.btnDanger} onClick={() => archiveBrand(archiveTarget)}>Archive brand</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}

function CreateBrandModal({ existingKeys, onClose, onCreate }: {
  existingKeys: string[]
  onClose: () => void
  onCreate: (payload: { name: string; key: string; website: string; blogSource: string; color: string; voice: string; hashtags: string[] }) => void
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

  const effectiveKey = keyTouched ? key : (name ? slugify(name) : '')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    const normalizedKey = slugify(effectiveKey)
    if (!trimmedName) { setError('Brand name is required.'); return }
    if (!normalizedKey) { setError('Brand key is required.'); return }
    if (existingKeys.includes(normalizedKey)) { setError('That brand key already exists. Existing brand records are never duplicated.'); return }
    onCreate({
      name: trimmedName,
      key: normalizedKey,
      website: website.trim(),
      blogSource: blogSource.trim(),
      color,
      voice: voice.trim(),
      hashtags: hashtags.split(/\s+/).map(item => item.trim()).filter(Boolean),
    })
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
              <input
                value={effectiveKey}
                placeholder="brand-key"
                onChange={event => { setKeyTouched(true); setKey(slugify(event.target.value)) }}
              />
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
              {COLOR_SWATCHES.map(swatch => (
                <button
                  key={swatch}
                  type="button"
                  className={`${styles.colorSwatch} ${color === swatch ? styles.colorSwatchActive : ''}`}
                  style={{ background: swatch }}
                  aria-label={`Select colour ${swatch}`}
                  onClick={() => setColor(swatch)}
                />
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
            <button type="submit" className={styles.btnPrimary}><Icon name="plus" size={14} /> Create brand</button>
          </div>
        </form>
      </div>
    </div>
  )
}
