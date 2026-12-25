'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Icon, PlatformIcon } from '../icons'
import { useBrand } from '../brand-ui/brand-context'
import { PLATFORM_ORDER, PlatformBadge, StatusBadge, formatAccountHandle, initials, platformMeta } from '../brand-ui/ui'
import type { AccountsResponse, BrandInventoryCandidate, BrandPortfolioAccount } from '../brand-ui/types'
import styles from '../brand-ui/brand-ui.module.css'

const CONNECT_PATHS: Record<string, { path: string; internal: boolean }> = {
  LINKEDIN: { path: '/api/oauth/linkedin/start', internal: false },
  FACEBOOK: { path: '/api/oauth/meta/start', internal: false },
  INSTAGRAM: { path: '/api/oauth/meta/start', internal: false },
  THREADS: { path: '/api/oauth/threads/start', internal: false },
  TWITTER: { path: '/api/oauth/twitter/start', internal: false },
  BLUESKY: { path: '/accounts/connect/bluesky', internal: true },
  PINTEREST: { path: '/api/oauth/pinterest/start', internal: false },
  TUMBLR: { path: '/api/oauth/tumblr/start', internal: false },
  TELEGRAM: { path: '/accounts/connect/telegram', internal: true },
  WORDPRESS: { path: '/accounts/connect/wordpress', internal: true },
  YOUTUBE: { path: '/api/oauth/youtube/start', internal: false },
  TIKTOK: { path: '/api/oauth/tiktok/start', internal: false },
}

const ERROR_MESSAGES: Record<string, string> = {
  linkedin_denied: 'LinkedIn connection was cancelled.',
  linkedin_state_mismatch: 'LinkedIn authorization expired. Try again.',
  linkedin_failed: 'LinkedIn connection failed. Try again.',
  meta_denied: 'Meta connection was cancelled.',
  meta_state_mismatch: 'Meta authorization expired. Try again.',
  meta_failed: 'Meta connection failed. Try again.',
  threads_denied: 'Threads connection was cancelled.',
  threads_config: 'Threads is not configured on this server yet.',
  threads_failed: 'Threads connection failed. Check the app product and review status.',
  bluesky_failed: 'Bluesky connection failed. Check the handle and app password.',
  telegram_failed: 'Telegram connection failed. Check the bot token and channel permissions.',
  wordpress_failed: 'WordPress connection failed. Check the site URL and application password.',
  pinterest_failed: 'Pinterest connection failed.',
  tumblr_failed: 'Tumblr connection failed.',
  twitter_failed: 'X connection failed.',
  youtube_failed: 'YouTube connection failed.',
  tiktok_failed: 'TikTok connection failed.',
}

function rememberConnectIntent(brandKey: string) {
  document.cookie = `postify_connect_brand=${encodeURIComponent(brandKey)}; path=/; max-age=600; SameSite=Lax`
}

function beginExternalConnect(path: string) {
  window.location.href = path
}

const ACTIONABLE_CANDIDATE_STATUSES = new Set(['owner_action', 'connect_available'])
const BLOCKED_CANDIDATE_STATUSES = new Set(['externally_blocked', 'setup_required', 'deferred'])

type InfoTarget =
  | { kind: 'candidate'; candidate: BrandInventoryCandidate }
  | { kind: 'blocked'; title: string; platform: string; status: string; message: string; handle?: string | null }
  | { kind: 'account'; account: BrandPortfolioAccount }

function computeVisibleStats(accounts: BrandPortfolioAccount[], candidates: BrandInventoryCandidate[]) {
  const connected = accounts.filter(account => account.isActive).length
  const operational = accounts.filter(account => account.status === 'operational').length
  const awaiting = accounts.filter(account => account.status === 'awaiting_live').length
  const expired = accounts.filter(account => account.status === 'expired').length
  const attentionCandidates = candidates.filter(candidate => ['externally_blocked', 'setup_required', 'owner_action'].includes(candidate.connectionStatus)).length
  const platforms = new Set(accounts.filter(account => account.isActive).map(account => account.platform))
  return { connected, operational, awaiting, attention: expired + attentionCandidates, expired, platforms: platforms.size }
}

function groupAccounts(accounts: BrandPortfolioAccount[]) {
  const map = new Map<string, BrandPortfolioAccount[]>()
  for (const account of accounts) {
    const list = map.get(account.platform) ?? []
    list.push(account)
    map.set(account.platform, list)
  }
  return [...map.entries()]
    .map(([platform, items]) => ({ platform, accounts: items }))
    .sort((a, b) => {
      const rank = (items: BrandPortfolioAccount[]) => {
        if (items.some(account => account.status === 'operational')) return 0
        if (items.some(account => account.status === 'awaiting_live')) return 1
        if (items.some(account => account.status === 'connected')) return 2
        return 3
      }
      const diff = rank(a.accounts) - rank(b.accounts)
      if (diff !== 0) return diff
      return PLATFORM_ORDER.indexOf(a.platform as typeof PLATFORM_ORDER[number]) - PLATFORM_ORDER.indexOf(b.platform as typeof PLATFORM_ORDER[number])
    })
}

function groupSummary(items: BrandPortfolioAccount[]): string {
  const operational = items.filter(a => a.status === 'operational').length
  const awaiting = items.filter(a => a.status === 'awaiting_live').length
  const expired = items.filter(a => a.status === 'expired').length
  const parts: string[] = []
  if (operational) parts.push(`${operational} operational`)
  if (awaiting) parts.push(`${awaiting} awaiting live acceptance`)
  if (expired) parts.push(`${expired} expired`)
  if (parts.length === 0) parts.push(`${items.length} connected`)
  return parts.join(' · ')
}

function AccountsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { selectedBrandKey, selectedBrand, isAllBrands, loaded: brandsLoaded, refresh: refreshBrands } = useBrand()
  const [data, setData] = useState<AccountsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [expansion, setExpansion] = useState<{ scope: string; groups: Record<string, boolean> }>({ scope: '', groups: { LINKEDIN: true } })
  const [healthBusy, setHealthBusy] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [info, setInfo] = useState<InfoTarget | null>(null)
  const [toast, setToast] = useState('')
  const [connectIntent, setConnectIntent] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const loadSeq = useRef(0)

  const showToast = (message: string) => {
    setToast(message)
    setTimeout(() => setToast(''), 3500)
  }

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoading(true)
    setLoadError('')
    try {
      const qs = new URLSearchParams()
      if (!isAllBrands && selectedBrandKey !== 'all') qs.set('brand', selectedBrandKey)
      const res = await fetch(`/api/accounts${qs.toString() ? `?${qs.toString()}` : ''}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not load accounts.')
      // Ignore stale responses (e.g. the unscoped initial request resolving
      // after the brand-scoped request during brand context hydration).
      if (seq !== loadSeq.current) return
      setData(json as AccountsResponse)
    } catch (error) {
      if (seq !== loadSeq.current) return
      setLoadError(error instanceof Error ? error.message : 'Could not load accounts.')
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [isAllBrands, selectedBrandKey])

  // Wait until the brand portfolio/context has hydrated so the first request is
  // already scoped to the URL-selected brand.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load() is an async fetch wrapper; state updates happen after the request
  useEffect(() => { if (brandsLoaded) void load() }, [load, brandsLoaded])

  /* eslint-disable react-hooks/set-state-in-effect -- one-time OAuth redirect callback: surface result toast and intended-brand cookie after navigation */
  useEffect(() => {
    const success = searchParams.get('success')
    const error = searchParams.get('error')
    if (success) {
      const label = success === 'linkedin_personal' ? 'LinkedIn personal account connected' : `${success.charAt(0).toUpperCase() + success.slice(1)} connection started`
      setToast(`${label}. New connections require identity verification before brand assignment.`)
    } else if (error) {
      setToast(ERROR_MESSAGES[error] || `Connection failed: ${error}`)
    }
    if (typeof document !== 'undefined') {
      const match = document.cookie.match(/(?:^|; )postify_connect_brand=([^;]+)/)
      if (match) {
        try {
          setConnectIntent(decodeURIComponent(match[1]))
        } catch { /* ignore malformed cookie */ }
      }
    }
  }, [searchParams])
  /* eslint-enable react-hooks/set-state-in-effect */

  const allAccounts = useMemo(() => {
    const list = data?.accounts ?? []
    if (!isAllBrands) return list
    return list.filter(account => Boolean(account.brandKey))
  }, [data, isAllBrands])
  const candidates = useMemo(() => {
    const list = data?.candidates ?? []
    if (!isAllBrands) return list
    return list.filter(candidate => Boolean(candidate.brandKey))
  }, [data, isAllBrands])
  const stats = useMemo(() => computeVisibleStats(allAccounts, candidates), [allAccounts, candidates])

  const platformOptions = useMemo(() => {
    const platforms = new Set<string>()
    for (const account of allAccounts) platforms.add(account.platform)
    for (const candidate of candidates) platforms.add(candidate.platform)
    return PLATFORM_ORDER.filter(platform => platforms.has(platform))
  }, [allAccounts, candidates])

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return allAccounts.filter(account => {
      if (platformFilter !== 'ALL' && account.platform !== platformFilter) return false
      if (statusFilter === 'attention') {
        if (!['expired', 'awaiting_live'].includes(account.status)) return false
      } else if (statusFilter !== 'ALL' && account.status !== statusFilter) return false
      if (q) {
        const haystack = [account.name, account.handle ?? '', account.externalId, account.brandName ?? '', platformMeta(account.platform).name].join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [allAccounts, search, platformFilter, statusFilter])

  const groups = useMemo(() => groupAccounts(filteredAccounts), [filteredAccounts])
  const scopeId = `${selectedBrandKey}:${platformFilter}:${statusFilter}:${search.trim().toLowerCase()}`
  const expandedGroups = expansion.scope === scopeId ? expansion.groups : { LINKEDIN: true }
  const toggleGroup = (platform: string) => {
    setExpansion(prev => {
      const base = prev.scope === scopeId ? prev.groups : { LINKEDIN: true }
      return { scope: scopeId, groups: { ...base, [platform]: !base[platform] } }
    })
  }

  const accountFilterAllowsOnboarding = !search.trim() && (statusFilter === 'ALL' || statusFilter === 'attention')
  const accountFilterAllowsBlocked = !search.trim() && statusFilter === 'ALL'
  const actionableCandidates = useMemo(() => candidates.filter(candidate => ACTIONABLE_CANDIDATE_STATUSES.has(candidate.connectionStatus) && (platformFilter === 'ALL' || candidate.platform === platformFilter)), [candidates, platformFilter])
  const blockedCandidates = useMemo(() => candidates.filter(candidate => BLOCKED_CANDIDATE_STATUSES.has(candidate.connectionStatus) && (platformFilter === 'ALL' || candidate.platform === platformFilter)), [candidates, platformFilter])
  const connectedPlatforms = useMemo(() => new Set(allAccounts.map(account => account.platform)), [allAccounts])
  const candidatePlatforms = useMemo(() => new Set(candidates.map(candidate => candidate.platform)), [candidates])
  const platformConfig = useMemo(() => data?.platforms ?? {}, [data])
  const connectOpportunities = useMemo(() => {
    if (!data || isAllBrands) return [] as string[]
    return PLATFORM_ORDER.filter(platform => {
      const config = platformConfig[platform]
      return Boolean(config?.configured) && !connectedPlatforms.has(platform) && !candidatePlatforms.has(platform)
    })
  }, [data, isAllBrands, platformConfig, connectedPlatforms, candidatePlatforms])
  const serverSetupBlocked = useMemo(() => {
    if (!data) return [] as Array<{ platform: string; missing: string[] }>
    return PLATFORM_ORDER.filter(platform => {
      const config = platformConfig[platform]
      return Boolean(config && !config.configured) && !candidatePlatforms.has(platform) && !connectedPlatforms.has(platform)
    }).map(platform => ({ platform, missing: platformConfig[platform]?.missing ?? [] }))
  }, [data, platformConfig, candidatePlatforms, connectedPlatforms])

  const startConnect = (platform: string) => {
    if (isAllBrands || !selectedBrand) { showToast('Select a brand workspace before connecting an account.'); return }
    const entry = CONNECT_PATHS[platform]
    if (!entry) { showToast(`${platformMeta(platform).name} connection is not available.`); return }
    rememberConnectIntent(selectedBrand.key)
    setConnectOpen(false)
    setInfo(null)
    if (entry.internal) router.push(entry.path)
    else beginExternalConnect(entry.path)
  }

  const checkHealth = () => {
    setHealthBusy(true)
    setTimeout(() => {
      setHealthBusy(false)
      void load()
      void refreshBrands()
      showToast('Connection status refreshed. OAuth connection does not prove publishing permission.')
    }, 600)
  }

  const disconnectAccount = async (account: BrandPortfolioAccount) => {
    if (!confirm(`Disconnect ${account.name}? Scheduled posts targeting it will fail.`)) return
    setDisconnecting(true)
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('Disconnect failed')
      setInfo(null)
      await load()
      await refreshBrands()
      showToast(`${account.name} disconnected`)
    } catch {
      showToast('Could not disconnect account.')
    } finally {
      setDisconnecting(false)
    }
  }

  const accountAction = (account: BrandPortfolioAccount) => {
    if (account.status === 'expired') return 'Reconnect'
    if (account.status === 'awaiting_live') return 'Manage'
    return 'Manage'
  }

  const safeConnectAfterInfo = info?.kind === 'candidate' ? () => startConnect(info.candidate.platform) : null

  if (!brandsLoaded && loading) {
    return <div className={styles.shell}><div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="accounts" size={20} /></span><strong>Loading accounts…</strong></div></div>
  }

  return (
    <div className={styles.shell}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.eyebrow}>{isAllBrands ? 'Portfolio' : `${selectedBrand?.name} workspace`}</div>
          <h1 className={styles.pageTitle}>Accounts</h1>
          <p className={styles.pageSubtitle}>
            {isAllBrands
              ? 'Connected accounts across the portfolio. Select a brand workspace to connect accounts or publish.'
              : `Connected destinations, onboarding actions and blockers for ${selectedBrand?.name}.`}
          </p>
        </div>
        <div className={styles.headerActions}>
          <Link href="/accounts/unassigned" className={styles.btnSecondary}>
            <Icon name="accounts" size={14} /> Unassigned ({data?.portfolioSummary.unassignedAccounts ?? 0})
          </Link>
          <button type="button" className={styles.btnSecondary} onClick={checkHealth} disabled={healthBusy}>
            <Icon name="refresh" size={14} /> {healthBusy ? 'Checking…' : 'Check connections'}
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={isAllBrands}
            title={isAllBrands ? 'Select a brand workspace first' : `Add account to ${selectedBrand?.name}`}
            onClick={() => setConnectOpen(true)}
          >
            <Icon name="plus" size={15} /> Add account
          </button>
        </div>
      </div>

      {isAllBrands && (
        <div className={styles.infoBanner}>
          <span className={styles.noticeIcon}><Icon name="info" size={15} /></span>
          <span><strong>All Brands is view-only for publishing.</strong> Select a brand workspace to add accounts, publish or resolve onboarding blockers.</span>
        </div>
      )}
      {connectIntent && (
        <div className={styles.infoBanner}>
          <span className={styles.noticeIcon}><Icon name="shield" size={15} /></span>
          <span><strong>New connection started for {connectIntent}.</strong> Newly connected accounts stay unassigned until you verify ownership in the Unassigned Accounts view. <Link href={`/accounts/unassigned?brand=${encodeURIComponent(connectIntent)}`} style={{ textDecoration: 'underline', fontWeight: 600 }}>Verify &amp; assign →</Link></span>
        </div>
      )}

      <div className={styles.statGrid}>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Connected accounts</span><span className={styles.statIcon}><Icon name="accounts" size={14} /></span></div>
          <div className={styles.statValue}>{stats.connected}</div>
          <div className={styles.statHint}>{stats.platforms} platform{stats.platforms === 1 ? '' : 's'} connected</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Operational destinations</span><span className={`${styles.statIcon} ${styles.statIconGood}`}><Icon name="shield" size={14} /></span></div>
          <div className={styles.statValue}>{stats.operational}</div>
          <div className={styles.statHint}>Live publishing verified</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Awaiting live acceptance</span><span className={`${styles.statIcon} ${styles.statIconAccent}`}><Icon name="sparkles" size={14} /></span></div>
          <div className={styles.statValue}>{stats.awaiting}</div>
          <div className={styles.statHint}>Connected &amp; verified, first live post pending</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statTop}><span>Needs attention</span><span className={`${styles.statIcon} ${styles.statIconWarn}`}><Icon name="alert" size={14} /></span></div>
          <div className={styles.statValue}>{stats.attention}</div>
          <div className={styles.statHint}>Expired, blocked or setup actions</div>
        </div>
      </div>

      <div className={styles.toolbarCard}>
        <div className={styles.toolbarLeft}>
          <label className={styles.searchBox}>
            <Icon name="search" size={15} />
            <input type="search" placeholder="Search accounts, handles or IDs…" aria-label="Search accounts" value={search} onChange={event => setSearch(event.target.value)} />
          </label>
        </div>
        <div className={styles.toolbarRight}>
          <select className={styles.filterSelect} aria-label="Filter by platform" value={platformFilter} onChange={event => setPlatformFilter(event.target.value)}>
            <option value="ALL">All platforms</option>
            {platformOptions.map(platform => <option key={platform} value={platform}>{platformMeta(platform).name}</option>)}
          </select>
          <select className={styles.filterSelect} aria-label="Filter by status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="ALL">All statuses</option>
            <option value="operational">Operational</option>
            <option value="awaiting_live">Awaiting live acceptance</option>
            <option value="connected">Connected</option>
            <option value="attention">Needs attention</option>
          </select>
          {(search || platformFilter !== 'ALL' || statusFilter !== 'ALL') && (
            <button type="button" className={styles.btnGhost} onClick={() => { setSearch(''); setPlatformFilter('ALL'); setStatusFilter('ALL') }}>Clear</button>
          )}
        </div>
      </div>

      {loadError && <div className={styles.formError} role="alert">{loadError}</div>}
      {loading && !data ? (
        <div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="accounts" size={20} /></span><strong>Loading accounts…</strong></div>
      ) : (
        <>
          <div className={styles.sectionBlock}>
            <div className={styles.sectionHeading}>
              <h2>Connected accounts <span>{filteredAccounts.length}</span></h2>
              <p>Operational and connected destinations appear first. Expand a platform to manage accounts.</p>
            </div>
            {groups.length === 0 ? (
              <div className={styles.sectionEmpty}>
                {isAllBrands ? 'No assigned accounts match these filters. Select a brand workspace or check Unassigned Accounts.' : 'No connected accounts match these filters. Use Add account to connect one.'}
              </div>
            ) : (
              <div className={styles.groupsList}>
                {groups.map(group => {
                  const meta = platformMeta(group.platform)
                  const expanded = Boolean(expandedGroups[group.platform])
                  const statuses = [...new Set(group.accounts.map(account => account.status))]
                  return (
                    <article key={group.platform} className={styles.platformGroup}>
                      <button type="button" className={styles.groupHeader} aria-expanded={expanded} onClick={() => toggleGroup(group.platform)}>
                        <span className={styles.platformBadge} style={{ background: meta.tint, color: meta.color }}>
                          <span style={{ display: 'inline-flex', width: 17, height: 17 }}><PlatformIcon platform={group.platform} size={17} /></span>
                        </span>
                        <span className={styles.groupTitle}>
                          <strong>{meta.name}</strong>
                          <small>{groupSummary(group.accounts)}</small>
                        </span>
                        <span className={styles.groupBadges}>
                          {statuses.slice(0, 2).map(status => (
                            <StatusBadge key={status} status={status} label={status === 'awaiting_live' ? 'Awaiting live acceptance' : undefined} count={group.accounts.filter(account => account.status === status).length} small />
                          ))}
                        </span>
                        <span className={styles.groupCount}>{group.accounts.length}</span>
                        <span className={`${styles.groupChevron} ${expanded ? styles.groupChevronOpen : ''}`}><Icon name="chevron" size={15} /></span>
                      </button>
                      {expanded && (
                        <div className={styles.groupBody}>
                          {group.accounts.map(account => {
                            const pmeta = platformMeta(account.platform)
                            const handle = formatAccountHandle(account.platform, account.handle)
                            const brandLabel = isAllBrands ? account.brandName : null
                            return (
                              <div key={account.id} className={styles.accountRow}>
                                <span className={styles.accountAvatar} style={{ background: pmeta.tint, color: pmeta.color }}>
                                  {/* eslint-disable-next-line @next/next/no-img-element -- remote provider avatar URL */}
                                  {account.avatarUrl ? <img src={account.avatarUrl} alt="" /> : initials(account.name)}
                                </span>
                                <div className={styles.accountMain}>
                                  <div className={styles.accountTitleLine}>
                                    <span className={styles.accountName}>{account.name}</span>
                                    {brandLabel && <span className={styles.brandPill}>{brandLabel}</span>}
                                  </div>
                                  <div className={styles.accountSub}>
                                    {handle && <span>{handle}</span>}
                                    {account.accountType && <span>{account.accountType.charAt(0) + account.accountType.slice(1).toLowerCase()}</span>}
                                    {account.externalId && <span>ID {account.externalId}</span>}
                                  </div>
                                  {account.status === 'expired' && <div className={styles.accountNote}>Connection expired or inactive. Reconnect to restore publishing access.</div>}
                                  {account.status === 'awaiting_live' && <div className={styles.accountNote}>Connected and verified; first owner-approved live publication is still required before this destination is operational.</div>}
                                </div>
                                <div className={styles.accountStatus}><StatusBadge status={account.status} small /></div>
                                <div className={styles.accountActions}>
                                  {account.status === 'expired' && (
                                    <button type="button" className={`${styles.accountActionBtn} ${styles.accountActionWarn}`} onClick={() => startConnect(account.platform)}>Reconnect</button>
                                  )}
                                  <button type="button" className={`${styles.accountActionBtn} ${account.status === 'expired' ? '' : styles.accountActionPrimary}`} onClick={() => setInfo({ kind: 'account', account })}>{accountAction(account)}</button>
                                </div>
                              </div>
                            )
                          })}
                          <div className={styles.groupFooter}>
                            <span>{group.accounts.length} account{group.accounts.length === 1 ? '' : 's'} in this platform group</span>
                            <button type="button" className={styles.groupAddBtn} disabled={isAllBrands} onClick={() => startConnect(group.platform)}>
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
          </div>

          {!isAllBrands && accountFilterAllowsOnboarding && (
            <div className={styles.sectionBlock}>
              <div className={styles.sectionHeading}>
                <h2>Actionable onboarding <span>{actionableCandidates.length + connectOpportunities.length}</span></h2>
                <p>Immediate owner actions and platforms ready to connect for {selectedBrand?.name}.</p>
              </div>
              {actionableCandidates.length === 0 && connectOpportunities.length === 0 ? (
                <div className={styles.sectionEmpty}>No immediate onboarding actions. All configured platforms for this brand are connected or shown below.</div>
              ) : (
                <div className={styles.candidateList}>
                  {actionableCandidates.map(candidate => (
                    <div key={candidate.id} className={styles.candidateRow}>
                      <PlatformBadge platform={candidate.platform} size={30} />
                      <div className={styles.candidateMain}>
                        <div className={styles.candidateNameLine}>
                          <strong>{candidate.displayName}</strong>
                          <span className={styles.brandPill}>{platformMeta(candidate.platform).name}</span>
                          {candidate.handle && <span className={styles.muted}>{candidate.handle}</span>}
                        </div>
                        {candidate.blockerMessage && <div className={styles.candidateBlocker}>{candidate.blockerMessage}</div>}
                      </div>
                      <div className={styles.accountStatus}><StatusBadge status={candidate.connectionStatus} small /></div>
                      <div className={styles.accountActions}>
                        <button type="button" className={`${styles.accountActionBtn} ${styles.accountActionPrimary}`} onClick={() => setInfo({ kind: 'candidate', candidate })}>
                          {candidate.connectionStatus === 'owner_action' ? 'Resolve' : 'Connect'}
                        </button>
                      </div>
                    </div>
                  ))}
                  {connectOpportunities.map(platform => (
                    <div key={`opportunity-${platform}`} className={styles.candidateRow}>
                      <PlatformBadge platform={platform} size={30} />
                      <div className={styles.candidateMain}>
                        <div className={styles.candidateNameLine}><strong>Connect a {platformMeta(platform).name} account</strong></div>
                        <div className={styles.candidateBlocker}>Platform credentials are configured. Connect the official {selectedBrand?.name} account; it will stay unassigned until ownership is verified.</div>
                      </div>
                      <div className={styles.accountStatus}><StatusBadge status="connect_available" small /></div>
                      <div className={styles.accountActions}>
                        <button type="button" className={`${styles.accountActionBtn} ${styles.accountActionPrimary}`} onClick={() => startConnect(platform)}>Connect</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(blockedCandidates.length > 0 || serverSetupBlocked.length > 0) && accountFilterAllowsBlocked && (
            <div className={styles.sectionBlock}>
              <details className={styles.blockedDetails}>
                <summary>
                  <Icon name="lock" size={14} />
                  Blocked, setup &amp; deferred platforms
                  <span className={styles.blockedSummaryMeta}>{blockedCandidates.length + serverSetupBlocked.length} collapsed by default</span>
                  <span className={styles.blockedDetailsChevron}><Icon name="chevron" size={15} /></span>
                </summary>
                <div className={styles.blockedBody}>
                  {blockedCandidates.map(candidate => (
                    <div key={candidate.id} className={styles.candidateRow}>
                      <PlatformBadge platform={candidate.platform} size={30} />
                      <div className={styles.candidateMain}>
                        <div className={styles.candidateNameLine}>
                          <strong>{candidate.displayName}</strong>
                          <span className={styles.brandPill}>{platformMeta(candidate.platform).name}</span>
                          {candidate.handle && <span className={styles.muted}>{candidate.handle}</span>}
                        </div>
                        {candidate.blockerMessage && <div className={styles.candidateBlocker}>{candidate.blockerMessage}</div>}
                      </div>
                      <div className={styles.accountStatus}><StatusBadge status={candidate.connectionStatus} small /></div>
                      <div className={styles.accountActions}>
                        <button type="button" className={styles.accountActionBtn} onClick={() => setInfo({ kind: 'candidate', candidate })}>Details</button>
                      </div>
                    </div>
                  ))}
                  {serverSetupBlocked.map(item => (
                    <div key={`server-${item.platform}`} className={styles.candidateRow}>
                      <PlatformBadge platform={item.platform} size={30} />
                      <div className={styles.candidateMain}>
                        <div className={styles.candidateNameLine}><strong>{platformMeta(item.platform).name}</strong><span className={styles.brandPill}>Server setup</span></div>
                        <div className={styles.candidateBlocker}>Server setup required before this connector can be used. Missing configuration: {item.missing.join(', ') || 'provider credentials'}.</div>
                      </div>
                      <div className={styles.accountStatus}><StatusBadge status="setup_required" small /></div>
                      <div className={styles.accountActions}>
                        <button type="button" className={styles.accountActionBtn} onClick={() => setInfo({ kind: 'blocked', title: `${platformMeta(item.platform).name} setup required`, platform: item.platform, status: 'setup_required', message: `Server setup required before connecting. Missing configuration: ${item.missing.join(', ') || 'provider credentials'}.` })}>Details</button>
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )}

          <div className={styles.statusLegend}>
            <span className={styles.legendTitle}>Status key</span>
            {['operational', 'awaiting_live', 'connected', 'expired', 'externally_blocked', 'setup_required', 'owner_action'].map(status => <StatusBadge key={status} status={status} small />)}
          </div>
        </>
      )}

      {connectOpen && selectedBrand && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setConnectOpen(false)}>
          <div className={`${styles.modal} ${styles.modalWide}`} role="dialog" aria-modal="true" aria-labelledby="connect-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.modalIcon}><Icon name="plus" size={18} /></span>
              <div>
                <h2 id="connect-title">Add account to {selectedBrand.name}</h2>
                <p>Connections started here are recorded for this brand, but new accounts remain unassigned until you verify ownership.</p>
              </div>
              <button type="button" className={styles.modalClose} aria-label="Close" onClick={() => setConnectOpen(false)}><Icon name="close" size={16} /></button>
            </div>
            <div className={styles.platformConnectGrid}>
              {PLATFORM_ORDER.map(platform => {
                const config = platformConfig[platform]
                const configured = Boolean(config?.configured)
                const entry = CONNECT_PATHS[platform]
                return (
                  <button key={platform} type="button" className={styles.platformConnectBtn} disabled={!configured || !entry} onClick={() => startConnect(platform)}>
                    <PlatformBadge platform={platform} size={26} />
                    <span>{platformMeta(platform).name}<small>{configured ? 'Connect official account' : `Setup required${config?.missing.length ? ` · missing ${config.missing.join(', ')}` : ''}`}</small></span>
                  </button>
                )
              })}
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setConnectOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {info?.kind === 'candidate' && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setInfo(null)}>
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="candidate-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <PlatformBadge platform={info.candidate.platform} size={34} />
              <div>
                <h2 id="candidate-title">{info.candidate.displayName}</h2>
                <p>{platformMeta(info.candidate.platform).name} · {statusLabel(info.candidate.connectionStatus)}</p>
              </div>
              <button type="button" className={styles.modalClose} aria-label="Close" onClick={() => setInfo(null)}><Icon name="close" size={16} /></button>
            </div>
            {info.candidate.blockerMessage && (
              <div className={`${styles.blockerBox} ${info.candidate.connectionStatus === 'externally_blocked' ? styles.blockerBoxBad : info.candidate.connectionStatus === 'owner_action' ? '' : styles.blockerBoxInfo}`}>
                <Icon name={info.candidate.connectionStatus === 'externally_blocked' ? 'lock' : 'info'} size={16} />
                <span>{info.candidate.blockerMessage}</span>
              </div>
            )}
            <div className={styles.detailList}>
              <div className={styles.detailRow}><span>Platform</span><span>{platformMeta(info.candidate.platform).name}</span></div>
              {info.candidate.handle && <div className={styles.detailRow}><span>Handle / ID</span><span>{info.candidate.handle}</span></div>}
              {info.candidate.providerAccountId && <div className={styles.detailRow}><span>Provider ID</span><code>{info.candidate.providerAccountId}</code></div>}
              <div className={styles.detailRow}><span>Onboarding status</span><span>{statusLabel(info.candidate.connectionStatus)}</span></div>
              {info.candidate.notes && <div className={styles.detailRow}><span>Notes</span><span>{info.candidate.notes}</span></div>}
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setInfo(null)}>Close</button>
              {safeConnectAfterInfo && (info.candidate.connectionStatus === 'owner_action' || info.candidate.connectionStatus === 'connect_available') && (
                <button type="button" className={styles.btnPrimary} onClick={safeConnectAfterInfo}>
                  {info.candidate.connectionStatus === 'owner_action' ? 'Open connection flow' : 'Connect'}
                </button>
              )}
              {info.candidate.connectionStatus === 'externally_blocked' && !isAllBrands && (
                <Link href="/accounts/unassigned" className={styles.btnSecondary} onClick={() => setInfo(null)}>Unassigned admin</Link>
              )}
            </div>
          </div>
        </div>
      )}

      {info?.kind === 'blocked' && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setInfo(null)}>
          <div className={styles.modal} role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.modalIconWarn}><Icon name="alert" size={18} /></span>
              <div><h2>{info.title}</h2><p>{platformMeta(info.platform).name} · {statusLabel(info.status)}</p></div>
              <button type="button" className={styles.modalClose} aria-label="Close" onClick={() => setInfo(null)}><Icon name="close" size={16} /></button>
            </div>
            <div className={`${styles.blockerBox} ${info.status === 'externally_blocked' ? styles.blockerBoxBad : ''}`}><Icon name="info" size={16} /><span>{info.message}</span></div>
            <div className={styles.modalActions}><button type="button" className={styles.btnSecondary} onClick={() => setInfo(null)}>Close</button></div>
          </div>
        </div>
      )}

      {info?.kind === 'account' && (
        <div className={styles.modalBackdrop} role="presentation" onClick={() => setInfo(null)}>
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="account-title" onClick={event => event.stopPropagation()}>
            <div className={styles.modalHead}>
              <span className={styles.platformBadge} style={{ background: platformMeta(info.account.platform).tint, color: platformMeta(info.account.platform).color }}>
                <span style={{ display: 'inline-flex', width: 17, height: 17 }}><PlatformIcon platform={info.account.platform} size={17} /></span>
              </span>
              <div>
                <h2 id="account-title">{info.account.name}</h2>
                <p>{platformMeta(info.account.platform).name} · {statusLabel(info.account.status)}</p>
              </div>
              <button type="button" className={styles.modalClose} aria-label="Close" onClick={() => setInfo(null)}><Icon name="close" size={16} /></button>
            </div>
            <div className={styles.detailList}>
              <div className={styles.detailRow}><span>Brand</span><span>{info.account.brandName ?? 'Unassigned'}{info.account.openclawBrandKeys.length ? ` · OpenClaw ${info.account.openclawBrandKeys.join(', ')}` : ''}</span></div>
              {info.account.handle && <div className={styles.detailRow}><span>Handle</span><span>{formatAccountHandle(info.account.platform, info.account.handle)}</span></div>}
              <div className={styles.detailRow}><span>Provider account ID</span><code>{info.account.externalId}</code></div>
              <div className={styles.detailRow}><span>Account type</span><span>{info.account.accountType}</span></div>
              <div className={styles.detailRow}><span>Status</span><span><StatusBadge status={info.account.status} small /></span></div>
              <div className={styles.detailRow}><span>Verified live publications</span><span>{info.account.successfulPublications}{info.account.lastPublishedAt ? ` · last ${new Date(info.account.lastPublishedAt).toLocaleDateString('en-GB')}` : ''}</span></div>
              {info.account.tokenExpiry && <div className={styles.detailRow}><span>Token expiry</span><span>{new Date(info.account.tokenExpiry).toLocaleString('en-GB')}</span></div>}
              <div className={styles.detailRow}><span>OpenClaw lock</span><span>{info.account.assignmentLocked ? 'Locked to verified mapping' : 'Not locked'}</span></div>
            </div>
            {info.account.status === 'awaiting_live' && <div className={`${styles.blockerBox} ${styles.blockerBoxInfo}`}><Icon name="info" size={16} /><span>This destination is connected but not yet operational. It becomes operational only after an owner-approved live publication is independently verified.</span></div>}
            {info.account.status === 'expired' && <div className={styles.blockerBox}><Icon name="alert" size={16} /><span>Reconnect this account to restore publishing access. Existing history and mappings are preserved.</span></div>}
            <div className={styles.modalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setInfo(null)}>Close</button>
              {info.account.status !== 'expired' && (
                <button type="button" className={styles.btnSecondary} onClick={() => startConnect(info.account.platform)}>Reconnect</button>
              )}
              {info.account.status === 'expired' && (
                <button type="button" className={styles.btnPrimary} onClick={() => startConnect(info.account.platform)}>Reconnect</button>
              )}
              <button type="button" className={styles.btnDanger} disabled={disconnecting} onClick={() => void disconnectAccount(info.account)}>
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    operational: 'Operational', awaiting_live: 'Awaiting live acceptance', connected: 'Connected',
    expired: 'Expired · Reconnect', externally_blocked: 'Externally blocked', setup_required: 'Setup required',
    owner_action: 'Owner action', connect_available: 'Ready to connect', deferred: 'Deferred · FREE_ONLY',
  }
  return labels[status] ?? status
}


export default function AccountsPage() {
  return (
    <Suspense fallback={<div className={styles.shell}><div className={styles.emptyState}><span className={styles.emptyIcon}><Icon name="accounts" size={20} /></span><strong>Loading accounts…</strong></div></div>}>
      <AccountsContent />
    </Suspense>
  )
}
