'use client'

import { Suspense, useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { PLATFORMS } from '@/lib/platforms'
import { Icon, PlatformIcon } from '../icons'
import styles from './accounts.module.css'

interface SocialAccount {
  id: string
  platform: string
  accountType: string
  name: string
  handle?: string
  avatarUrl?: string
  tokenExpiry?: string
  isExpired?: boolean
}

type HealthResult = {
  identity: string
  error: string | null
  reconnectRequired: boolean
  tokenExpired: boolean
  apiVersion: string | null
  videoDetail?: string | null
  publishingCapability: string
  checkedAt: string
  accountType: string
}

const CONNECT_PATHS: Record<string, string> = {
  LINKEDIN: '/api/oauth/linkedin/start',
  FACEBOOK: '/api/oauth/meta/start',
  INSTAGRAM: '/api/oauth/meta/start',
  THREADS: '/api/oauth/threads/start',
  TWITTER: '/api/oauth/twitter/start',
  BLUESKY: '/accounts/connect/bluesky',
  PINTEREST: '/api/oauth/pinterest/start',
  TUMBLR: '/api/oauth/tumblr/start',
  TELEGRAM: '/accounts/connect/telegram',
  WORDPRESS: '/accounts/connect/wordpress',
  YOUTUBE: '/api/oauth/youtube/start',
  TIKTOK: '/api/oauth/tiktok/start',
}

const PLATFORM_ORDER = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'THREADS', 'TWITTER', 'BLUESKY', 'TELEGRAM', 'YOUTUBE', 'TIKTOK', 'WORDPRESS', 'PINTEREST', 'TUMBLR']

function formatBytes(bytes: number): string {
  if (!bytes) return ''
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`
  return `${Math.round(bytes / 1000)} KB`
}

function capabilitySummary(platform: string, capability: typeof PLATFORMS[keyof typeof PLATFORMS]): string {
  if (platform === 'WORDPRESS') return 'Long-form articles · featured image'
  const parts: string[] = []
  if (capability.mediaSupport.image) {
    const count = capability.mediaSupport.maxImages === 1 ? '1 image' : `up to ${capability.mediaSupport.maxImages} images`
    parts.push(`${count} (${capability.mediaSupport.imageFormats.join('/').toUpperCase()}, ${formatBytes(capability.mediaSupport.maxImageSizeBytes)} each)`)
  }
  if ('video' in capability.mediaSupport && capability.mediaSupport.video) {
    const formats = 'videoFormats' in capability.mediaSupport ? capability.mediaSupport.videoFormats.join('/').toUpperCase() : 'MP4'
    const max = 'maxVideoSizeBytes' in capability.mediaSupport ? capability.mediaSupport.maxVideoSizeBytes : 0
    parts.push(`video (${formats}, ${formatBytes(max)} Postify cap)`)
  }
  if (!parts.length) parts.push('text only')
  const caption = 'mediaCaptionLimit' in capability ? ` · ${capability.mediaCaptionLimit.toLocaleString()} caption chars with media` : ''
  return `${capability.charLimit.toLocaleString()} characters${caption} · ${parts.join(' · ')}`
}

export default function AccountsPage() {
  return (
    <Suspense fallback={<div className={styles.page}>Loading accounts...</div>}>
      <AccountsContent />
    </Suspense>
  )
}

function AccountsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [accounts, setAccounts] = useState<Record<string, SocialAccount[]>>({})
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState('')
  const [disconnecting, setDisconnecting] = useState<string | null>(null)
  const [health, setHealth] = useState<Record<string, HealthResult>>({})
  const [healthBusy, setHealthBusy] = useState(false)
  const [healthAt, setHealthAt] = useState<string | null>(null)
  const [healthError, setHealthError] = useState('')
  const [healthOpen, setHealthOpen] = useState(false)
  const [platformConfig, setPlatformConfig] = useState<Record<string, { configured: boolean; missing: string[] }>>({})
  const [mediaConfig, setMediaConfig] = useState<{ cloudinaryConfigured: boolean; missing: string[] } | null>(null)

  const checkHealth = async () => {
    setHealthBusy(true)
    setHealthError('')
    try {
      const res = await fetch('/api/accounts/health')
      const data = await res.json()
      if (!res.ok) {
        setHealthError(data.error || 'Could not check connections')
        return
      }
      const map: Record<string, HealthResult> = {}
      for (const result of data.results || []) map[result.accountId] = result as HealthResult
      setHealth(map)
      setHealthAt(data.checkedAt || new Date().toISOString())
      setHealthOpen(true)
    } catch {
      setHealthError('Could not check connections')
    } finally {
      setHealthBusy(false)
    }
  }

  useEffect(() => {
    const success = searchParams.get('success')
    const error = searchParams.get('error')
    if (success) {
      if (success === 'linkedin_personal') {
        showToast('LinkedIn personal account connected. Page publishing still needs organization approval.')
      } else {
        const names: Record<string, string> = { linkedin: 'LinkedIn', meta: 'Meta (Facebook/Instagram/Threads)', twitter: 'X (Twitter)', bluesky: 'Bluesky', pinterest: 'Pinterest', tumblr: 'Tumblr', telegram: 'Telegram channel', wordpress: 'WordPress site', youtube: 'YouTube channel', tiktok: 'TikTok account', threads: 'Threads account' }
        showToast(`${names[success] || success} connected`)
      }
    }
    if (error) {
      const messages: Record<string, string> = {
        linkedin_denied: 'LinkedIn connection was cancelled.',
        linkedin_state_mismatch: 'LinkedIn authorization expired. Try again.',
        linkedin_pages_permissions_required: 'LinkedIn Page permissions are missing for this app. Personal LinkedIn publishing is unaffected.',
        linkedin_failed: 'LinkedIn connection failed. Try again.',
        meta_denied: 'Meta connection was cancelled.',
        meta_state_mismatch: 'Meta authorization expired. Try again.',
        meta_failed: 'Meta connection failed. Try again.',
        twitter_denied: 'X connection was cancelled.',
        twitter_state_mismatch: 'X authorization expired. Try again.',
        twitter_no_verifier: 'X authorization expired. Try again.',
        twitter_failed: 'X connection failed. Try again.',
        pinterest_denied: 'Pinterest connection was cancelled.',
        pinterest_state_mismatch: 'Pinterest authorization expired. Try again.',
        pinterest_failed: 'Pinterest connection failed. Try again.',
        tumblr_denied: 'Tumblr connection was cancelled.',
        tumblr_state_mismatch: 'Tumblr authorization expired. Try again.',
        tumblr_init_failed: 'Tumblr connection failed. Try again later.',
        tumblr_failed: 'Tumblr connection failed. Try again.',
        bluesky_failed: 'Bluesky connection failed. Check the handle and app password.',
        telegram_failed: 'Telegram connection failed. Check the bot token and channel permissions.',
        wordpress_failed: 'WordPress connection failed. Check the site URL and application password.',
        youtube_denied: 'YouTube connection was cancelled.',
        youtube_state_mismatch: 'YouTube authorization expired. Try again.',
        youtube_no_channel: 'This Google account has no YouTube channel. Create a channel, then connect again.',
        youtube_config: 'YouTube is not configured on this server yet.',
        youtube_failed: 'YouTube connection failed. Check the Google project and API access.',
        tiktok_denied: 'TikTok connection was cancelled.',
        tiktok_state_mismatch: 'TikTok authorization expired. Try again.',
        tiktok_config: 'TikTok is not configured on this server yet.',
        tiktok_failed: 'TikTok connection failed. Check the app review and scopes.',
        threads_denied: 'Threads connection was cancelled.',
        threads_state_mismatch: 'Threads authorization expired. Try again.',
        threads_config: 'Threads is not configured on this server yet.',
        threads_failed: 'Threads connection failed. Check the app product and review status.',
      }
      showToast(messages[error] || `Connection failed: ${error}`, true)
    }
  }, [searchParams])

  useEffect(() => { loadAccounts() }, [])

  async function loadAccounts() {
    setLoading(true)
    try {
      const res = await fetch('/api/accounts?includeReconnect=true')
      const data = await res.json()
      setAccounts(data.grouped || {})
      setPlatformConfig(data.platforms || {})
      setMediaConfig(data.media || null)
    } catch {
      showToast('Failed to load accounts', true)
    } finally {
      setLoading(false)
    }
  }

  const disconnect = async (account: SocialAccount) => {
    if (!confirm(`Disconnect ${account.name}? Scheduled posts targeting it will fail.`)) return
    setDisconnecting(account.id)
    try {
      await fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })
      await loadAccounts()
      showToast('Account disconnected')
    } catch {
      showToast('Failed to disconnect', true)
    } finally {
      setDisconnecting(null)
    }
  }

  function showToast(message: string, isError = false) {
    setToast(isError ? `✕ ${message}` : message)
    setTimeout(() => setToast(''), 4500)
  }

  function openConnect(platformId: string) {
    const path = CONNECT_PATHS[platformId]
    if (!path) return
    if (platformId === 'BLUESKY' || platformId === 'TELEGRAM' || platformId === 'WORDPRESS') router.push(path)
    else window.location.href = path
  }

  const allAccounts = Object.values(accounts).flat()
  const connectedCount = allAccounts.length
  const platformCount = PLATFORM_ORDER.filter(id => (accounts[id] || []).length > 0).length
  const setupCount = PLATFORM_ORDER.filter(id => platformConfig[id] && !platformConfig[id].configured).length
  const healthEntries = allAccounts.filter(account => health[account.id])
  const healthyCount = healthEntries.filter(account => health[account.id].identity === 'confirmed').length
  const healthIssueCount = healthEntries.length - healthyCount

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Connected Accounts</h1>
          <p className={styles.subtitle}>
            Connect the accounts you publish from. Connected means the account authorized; provider approval may still limit publishing.
          </p>
        </div>
        <div className={styles.headerActions}>
          <button className={`${styles.button} ${styles.buttonPrimary}`} onClick={checkHealth} disabled={healthBusy}>
            <Icon name="check" size={15} />
            {healthBusy ? 'Checking…' : healthAt ? 'Re-check' : 'Check connections'}
          </button>
        </div>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.stats}>
          <span className={`${styles.chip} ${connectedCount ? styles.chipGood : styles.chipMuted}`}>
            {connectedCount} account{connectedCount === 1 ? '' : 's'}
          </span>
          <span className={styles.chip}>{platformCount} platform{platformCount === 1 ? '' : 's'}</span>
          {setupCount > 0
            ? <span className={`${styles.chip} ${styles.chipAmber}`}>{setupCount} setup required</span>
            : <span className={`${styles.chip} ${styles.chipMuted}`}>All platforms configured</span>}
          {healthAt && (
            <span className={`${styles.chip} ${healthIssueCount ? styles.chipAmber : styles.chipGood}`}>
              {healthyCount}/{healthEntries.length} healthy
            </span>
          )}
        </div>
        <div className={styles.toolbarActions}>
          {healthAt && (
            <button className={styles.button} onClick={() => setHealthOpen(open => !open)}>
              {healthOpen ? 'Hide health' : 'View health'}
            </button>
          )}
        </div>
      </div>

      {mediaConfig && !mediaConfig.cloudinaryConfigured && (
        <div className={styles.mediaBanner}>
          <Icon name="alert" size={16} style={{ marginTop: 1 }} />
          <span><strong>Media uploads are disabled.</strong> Cloudinary is not configured on this server. Text-only publishing still works.</span>
        </div>
      )}

      {healthOpen && (
        <section className={styles.healthPanel} aria-label="Connection health">
          {healthError ? (
            <div className={styles.healthEmpty}>{healthError}</div>
          ) : healthEntries.length === 0 ? (
            <div className={styles.healthEmpty}>No connected accounts to check yet.</div>
          ) : (
            <div className={styles.healthGrid}>
              {healthEntries.map(account => {
                const result = health[account.id]
                const label = result.identity === 'confirmed' ? 'Healthy'
                  : result.reconnectRequired ? 'Reconnect required'
                    : result.identity === 'failed' ? 'Check failed' : 'Unverified'
                const tone = result.identity === 'confirmed' ? styles.healthGood
                  : result.reconnectRequired ? styles.healthWarn : styles.healthBad
                return (
                  <div key={account.id} className={styles.healthRow}>
                    <span className={styles.healthName}>{account.name}</span>
                    <span className={tone}>{label}</span>
                    {(result.error || result.videoDetail) && (
                      <span className={styles.healthDetail}>· {result.error || result.videoDetail}</span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {healthAt && <div className={styles.healthEmpty} style={{ marginTop: 8 }}>Last checked {new Date(healthAt).toLocaleString('en-GB')}. Identity checks do not prove publishing permission.</div>}
        </section>
      )}

      {loading ? (
        <div className={styles.healthEmpty} style={{ padding: '32px 0', textAlign: 'center' }}>Loading accounts...</div>
      ) : (
        <div className={styles.grid}>
          {PLATFORM_ORDER.map(platformId => {
            const capability = PLATFORMS[platformId as keyof typeof PLATFORMS]
            if (!capability) return null
            const platformAccounts = accounts[platformId] || []
            const config = platformConfig[platformId]
            const needsConfig = Boolean(config && !config.configured)
            const platformHealth = platformAccounts.map(account => health[account.id]).filter(Boolean)
            const reconnectRequired = !needsConfig && (platformAccounts.some(account => account.isExpired) || platformHealth.some(result => result.reconnectRequired))
            const checkFailed = !needsConfig && !reconnectRequired && platformHealth.some(result => result.identity === 'failed')
            const status = needsConfig
              ? { label: 'Setup required', className: styles.statusSetup }
              : reconnectRequired
                ? { label: 'Reconnect', className: styles.statusReconnect }
                : checkFailed
                  ? { label: 'Check failed', className: styles.statusFailed }
                  : platformAccounts.length > 0
                    ? { label: 'Connected', className: styles.statusConnected }
                    : { label: 'Ready to connect', className: styles.statusReady }
            const tint = `${capability.color}18`
            const note = 'note' in capability ? capability.note : null
            return (
              <article key={platformId} className={styles.card} style={{ '--platform-color': capability.color, '--platform-tint': tint } as React.CSSProperties}>
                <div className={styles.cardHead}>
                  <span className={styles.platformBadge}><PlatformIcon platform={platformId} size={19} /></span>
                  <div className={styles.cardTitle}>
                    <h3>{capability.name}</h3>
                    <span>{platformAccounts.length} connected</span>
                  </div>
                  <span className={`${styles.status} ${status.className}`}>{status.label}</span>
                </div>

                <div className={styles.accountList}>
                  {platformAccounts.length === 0 ? (
                    <div className={styles.empty}>{needsConfig ? 'Connect after server setup' : 'No account connected'}</div>
                  ) : platformAccounts.map(account => (
                    <div key={account.id} className={styles.accountRow}>
                      <span className={styles.avatar}>
                        {account.avatarUrl ? <img src={account.avatarUrl} alt="" /> : account.name.charAt(0).toUpperCase()}
                      </span>
                      <div className={styles.accountMeta}>
                        <div className={styles.accountName}>{account.name}</div>
                        {account.handle && <div className={styles.accountHandle}>{account.handle}</div>}
                      </div>
                      {account.isExpired
                        ? <span className={`${styles.dot} ${styles.dotWarn}`} title="Reconnect required" />
                        : <span className={`${styles.dot} ${styles.dotGood}`} title="Connected" />}
                      <button
                        className={styles.iconButton}
                        onClick={() => disconnect(account)}
                        disabled={disconnecting === account.id}
                        title={`Disconnect ${account.name}`}
                        aria-label={`Disconnect ${account.name}`}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  ))}
                </div>

                <div className={styles.actions}>
                  {reconnectRequired && !needsConfig && (
                    <button className={styles.reconnect} onClick={() => openConnect(platformId)}>Reconnect</button>
                  )}
                  <button
                    className={styles.connect}
                    disabled={needsConfig}
                    onClick={() => openConnect(platformId)}
                    title={needsConfig ? 'Server setup is required first' : undefined}
                  >
                    {needsConfig ? 'Setup required' : platformAccounts.length > 0 ? '+ Add account' : '+ Connect account'}
                  </button>
                </div>

                <details className={styles.details}>
                  <summary>
                    {needsConfig ? 'Setup' : 'Details'}
                    <Icon name="chevron" size={12} />
                  </summary>
                  <div className={styles.detailsBody}>
                    <div className={styles.capability}>{capabilitySummary(platformId, capability)}</div>
                    {needsConfig && (
                      <div className={styles.setup}>
                        <strong>Server setup required.</strong> Add <code>{config?.missing.join(', ')}</code> to the server environment, then restart Postify. This is configuration, not a connection failure.
                      </div>
                    )}
                    {note && <p className={styles.note}>{note}</p>}
                    {capability.docsUrl && (
                      <a className={styles.docs} href={capability.docsUrl} target="_blank" rel="noreferrer">
                        Provider documentation <Icon name="link" size={12} />
                      </a>
                    )}
                  </div>
                </details>
              </article>
            )
          })}
        </div>
      )}

      {toast && <div className={styles.toast} role="status">{toast}</div>}
    </div>
  )
}
