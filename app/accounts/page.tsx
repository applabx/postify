'use client'

import { Suspense, useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { PLATFORMS } from '@/lib/platforms'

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

export default function AccountsPage() {
  return (
    <Suspense fallback={<div style={s.page}>Loading accounts...</div>}>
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
  // Connection health diagnostics (owner-scoped, sanitized, non-destructive)
  const [health, setHealth] = useState<Record<string, {
    identity: string; error: string | null; reconnectRequired: boolean; tokenExpired: boolean;
    apiVersion: string | null; videoDetail?: string | null; publishingCapability: string; checkedAt: string; accountType: string;
  }>>({})
  const [healthBusy, setHealthBusy] = useState(false)
  const [healthAt, setHealthAt] = useState<string | null>(null)
  const [healthError, setHealthError] = useState('')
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
      const map: Record<string, any> = {}
      for (const r of data.results || []) map[r.accountId] = r
      setHealth(map)
      setHealthAt(data.checkedAt || new Date().toISOString())
    } catch {
      setHealthError('Could not check connections')
    } finally {
      setHealthBusy(false)
    }
  }

  useEffect(() => {
    // Show success/error toasts from OAuth callbacks
    const success = searchParams.get('success')
    const error = searchParams.get('error')
    if (success) {
      if (success === 'linkedin_personal') {
        showToast('✓ LinkedIn personal account connected. Page connection requires additional LinkedIn org permissions.')
      } else {
        const names: Record<string, string> = { linkedin: 'LinkedIn', meta: 'Meta (Facebook/Instagram/Threads)', twitter: 'X (Twitter)', bluesky: 'Bluesky', pinterest: 'Pinterest', tumblr: 'Tumblr', telegram: 'Telegram channel', wordpress: 'WordPress site', youtube: 'YouTube channel', tiktok: 'TikTok account', threads: 'Threads account' }
        showToast(`✓ ${names[success] || success} connected successfully`)
      }
    }
    if (error) {
      const msgs: Record<string, string> = {
        linkedin_denied: 'LinkedIn connection was cancelled.',
        linkedin_state_mismatch: 'LinkedIn auth failed — session expired. Please try again.',
        linkedin_pages_permissions_required: 'LinkedIn Page permissions are missing on your app. Request/enable r_organization_admin and w_organization_social in LinkedIn Developer Portal.',
        linkedin_failed: 'LinkedIn connection failed. Please try again.',
        meta_denied: 'Meta connection was cancelled.',
        meta_state_mismatch: 'Meta auth failed — session expired. Please try again.',
        meta_failed: 'Meta connection failed. Please try again.',
        twitter_denied: 'Twitter connection was cancelled.',
        twitter_state_mismatch: 'Twitter auth failed (state mismatch). Please try again.',
        twitter_no_verifier: 'Twitter auth failed — session expired. Please try again.',
        twitter_failed: 'Twitter connection failed. Please try again.',
        pinterest_denied: 'Pinterest connection was cancelled.',
        pinterest_state_mismatch: 'Pinterest auth failed — session expired. Please try again.',
        pinterest_failed: 'Pinterest connection failed. Please try again.',
        tumblr_denied: 'Tumblr connection was cancelled.',
        tumblr_state_mismatch: 'Tumblr auth failed — session expired. Please try again.',
        tumblr_init_failed: 'Tumblr connection failed. Please try again later.',
        tumblr_failed: 'Tumblr connection failed. Please try again.',
        bluesky_failed: 'Bluesky connection failed. Check your handle and app password.',
        telegram_failed: 'Telegram connection failed. Check the bot token and channel permissions.',
        wordpress_failed: 'WordPress connection failed. Check the site URL and Application Password.',
        youtube_denied: 'YouTube connection was cancelled.',
        youtube_state_mismatch: 'YouTube authorization failed (state mismatch). Please try again.',
        youtube_no_channel: 'This Google account has no YouTube channel. Create a channel, then connect again.',
        youtube_config: 'YouTube is not configured on this server yet (missing Google client credentials).',
        youtube_failed: 'YouTube connection failed. Check that the Google project has the YouTube Data API enabled.',
        tiktok_denied: 'TikTok connection was cancelled.',
        tiktok_state_mismatch: 'TikTok authorization failed (state mismatch). Please try again.',
        tiktok_config: 'TikTok is not configured on this server yet (missing client key/secret).',
        tiktok_failed: 'TikTok connection failed. Check the app scopes and review status in the TikTok developer portal.',
        threads_denied: 'Threads connection was cancelled.',
        threads_state_mismatch: 'Threads authorization failed (state mismatch). Please try again.',
        threads_config: 'Threads is not configured on this server yet (missing Threads/Meta app credentials).',
        threads_failed: 'Threads connection failed. Check the Threads API product, scopes and app review status.',
      }
      showToast(msgs[error] || `Connection failed: ${error}`, true)
    }
  }, [searchParams])

  useEffect(() => {
    loadAccounts()
  }, [])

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

  const disconnect = async (accountId: string) => {
    if (!confirm('Disconnect this account? Scheduled posts targeting it will fail.')) return
    setDisconnecting(accountId)
    try {
      await fetch(`/api/accounts/${accountId}`, { method: 'DELETE' })
      await loadAccounts()
      showToast('Account disconnected')
    } catch {
      showToast('Failed to disconnect', true)
    } finally {
      setDisconnecting(null)
    }
  }

  function showToast(msg: string, isError = false) {
    setToast(isError ? `✕ ${msg}` : msg)
    setTimeout(() => setToast(''), 4000)
  }

  const platformOrder = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'THREADS', 'TWITTER', 'BLUESKY', 'TELEGRAM', 'YOUTUBE', 'TIKTOK', 'WORDPRESS', 'PINTEREST', 'TUMBLR']

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div>
          <h1 style={s.h1}>Connected Accounts</h1>
          <p style={s.sub}>Manage your social media connections. Each connected account can be targeted individually when publishing.</p>
        </div>
      </div>

      {loading ? (
        <div style={{ color: '#777790', fontSize: 14, padding: 40, textAlign: 'center' }}>Loading accounts...</div>
      ) : (
        <>
        {mediaConfig && !mediaConfig.cloudinaryConfigured && (
          <div style={s.warnBanner}>
            <strong>Media uploads unavailable.</strong> Cloudinary is not configured on this server
            {mediaConfig.missing.length > 0 && ` (missing ${mediaConfig.missing.join(', ')})`}. Text-only publishing still works.
          </div>
        )}
        <div style={s.grid}>
          {/* Connection health */}
          <div style={{ border: '1px solid #ececf3', borderRadius: 12, padding: 14, marginBottom: 16, background: '#fff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#1c1c2e' }}>Connection health</div>
                <div style={{ fontSize: 11, color: '#8888a0' }}>
                  Non-destructive identity checks. Publishing permission is not inferred from identity alone.
                  {healthAt && ` Last checked ${new Date(healthAt).toLocaleTimeString('en-GB')}.`}
                </div>
              </div>
              <button onClick={checkHealth} disabled={healthBusy} style={{ padding: '8px 14px', minHeight: 38, borderRadius: 8, border: '1px solid #7c6eff', background: '#7c6eff', color: '#fff', cursor: 'pointer', fontSize: 12 }}>
                {healthBusy ? 'Checking…' : 'Check all connections'}
              </button>
            </div>
            {healthError && <div style={{ marginTop: 8, fontSize: 12, color: '#d94040' }}>{healthError}</div>}
            {Object.keys(health).length > 0 && (
              <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
                {Object.values(accounts).flat().filter((a) => health[a.id]).map((a) => {
                  const h = health[a.id]
                  const label = h.identity === 'confirmed' ? 'Healthy' : h.reconnectRequired ? 'Reconnect required' : h.identity === 'failed' ? 'Check failed' : 'Unverified'
                  const color = h.identity === 'confirmed' ? '#1a9e65' : h.reconnectRequired ? '#d94040' : '#b26a00'
                  return (
                    <div key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600, color: '#2a2a3e' }}>{a.name}</span>
                      <span style={{ color }}>{label}</span>
                      {h.error && <span style={{ color: '#8888a0' }}>· {h.error}</span>}
                      {h.videoDetail && <span style={{ color: '#8888a0' }}>· {h.videoDetail}</span>}
                    </div>
                  )
                })}
              </div>
            )}
            {!healthBusy && healthAt && Object.values(health).every((h) => h.identity === 'confirmed') && (
              <div style={{ marginTop: 8, fontSize: 12, color: '#1a9e65' }}>All connected accounts answered their identity check.</div>
            )}
          </div>

          {platformOrder.map(platformId => {
            const p = PLATFORMS[platformId as keyof typeof PLATFORMS] as any
            if (!p) return null
            const platformAccounts = accounts[platformId] || []
            const connectPath = CONNECT_PATHS[platformId]
            const config = platformConfig[platformId]
            const needsConfig = Boolean(config && !config.configured)
            const platformHealth = platformAccounts.map(account => health[account.id]).filter(Boolean)
            const reconnectRequired = platformAccounts.some(account => account.isExpired) ||
              platformHealth.some(result => result.reconnectRequired)
            const checkFailed = !reconnectRequired && platformHealth.some(result => result.identity === 'failed')
            const statusLabel = reconnectRequired ? 'Reconnect required'
              : checkFailed ? 'Connection check failed'
                : platformAccounts.length > 0 ? 'Connected'
                  : needsConfig ? 'Configuration required' : 'Ready to connect'
            const statusColor = reconnectRequired || checkFailed ? '#d94040'
              : platformAccounts.length > 0 ? '#1a9e65'
                : needsConfig ? '#b26a00' : '#777790'

            return (
              <div key={platformId} style={s.card}>
                {/* Card header */}
                <div style={s.cardHeader}>
                  <div style={{ width: 34, height: 34, borderRadius: 8, background: p.color + '22', color: p.color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, flexShrink: 0 }}>
                    {p.icon}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={s.platformName}>{p.name}</div>
                    <div style={s.platformSub}>{platformAccounts.length} connected</div>
                  </div>
                  <span style={{ fontSize: 10, fontWeight: 600, color: statusColor, background: statusColor + '14', border: `1px solid ${statusColor}33`, borderRadius: 20, padding: '3px 8px', whiteSpace: 'nowrap' }}>
                    {statusLabel}
                  </span>
                </div>

                {/* Account list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                  {platformAccounts.length === 0 ? (
                    <div style={s.emptySlot}>No accounts connected</div>
                  ) : (
                    platformAccounts.map(acc => (
                      <div key={acc.id} style={s.accountRow}>
                        <div style={{ width: 26, height: 26, borderRadius: '50%', background: p.color + '33', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, color: p.color, flexShrink: 0, overflow: 'hidden' }}>
                          {acc.avatarUrl
                            ? <img src={acc.avatarUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            : acc.name.charAt(0).toUpperCase()
                          }
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, color: '#2a2a3e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{acc.name}</div>
                          {acc.handle && <div style={{ fontSize: 11, color: '#888899' }}>{acc.handle}</div>}
                          {acc.isExpired && <div style={{ fontSize: 10, color: '#d94040' }}>Reconnect required</div>}
                        </div>
                        <div style={{ width: 7, height: 7, borderRadius: '50%', background: acc.isExpired ? '#d94040' : '#1a9e65', flexShrink: 0 }} />
                        <button
                          style={s.disconnectBtn}
                          onClick={() => disconnect(acc.id)}
                          disabled={disconnecting === acc.id}
                          title="Disconnect"
                        >
                          {disconnecting === acc.id ? '...' : '✕'}
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {/* Connect button */}
                <button
                  style={{ ...s.connectBtn, ...(needsConfig ? { opacity: 0.55, cursor: 'not-allowed' } : {}) }}
                  disabled={needsConfig}
                  title={needsConfig ? `Server setup required: ${config?.missing.join(', ')}` : undefined}
                  onClick={() => {
                    if (needsConfig) return
                    // Token-based platforms go to a form; the rest trigger an OAuth redirect
                    if (platformId === 'BLUESKY' || platformId === 'TELEGRAM' || platformId === 'WORDPRESS') router.push(connectPath)
                    else window.location.href = connectPath
                  }}
                >
                  {needsConfig ? 'Application configuration required' : `+ Connect ${platformAccounts.length > 0 ? 'another' : 'an'} account`}
                </button>

                {needsConfig && (
                  <div style={s.configBox}>
                    Server setup required: set {config?.missing.join(', ')} in the environment. See env.example.
                  </div>
                )}

                {/* Notes */}
                {p.note && (
                  <div style={s.noteBox}>{p.note}</div>
                )}
              </div>
            )
          })}
        </div>
        </>
      )}

      {/* Toast */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24,
          background: '#ffffff', border: '1px solid rgba(0,0,0,0.12)',
          borderRadius: 10, padding: '12px 16px', fontSize: 13, color: '#1a1a2e',
          zIndex: 9999, maxWidth: 320,
        }}>
          {toast}
        </div>
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  page: { padding: 24, minHeight: '100vh', background: '#f5f5f8' },
  header: { marginBottom: 24 },
  h1: { fontSize: 22, fontWeight: 600, color: '#1a1a2e', margin: '0 0 4px' },
  sub: { fontSize: 13, color: '#777790', margin: 0 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14 },
  card: { background: '#ffffff', border: '1px solid rgba(0,0,0,0.08)', borderRadius: 12, padding: 18 },
  cardHeader: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 },
  platformName: { fontSize: 14, fontWeight: 600, color: '#1a1a2e' },
  platformSub: { fontSize: 11, color: '#888899', marginTop: 1 },
  accountRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, background: '#f0f0f5', border: '1px solid rgba(0,0,0,0.07)' },
  emptySlot: { padding: '10px 12px', borderRadius: 8, background: '#f5f5f8', border: '1px dashed rgba(0,0,0,0.09)', fontSize: 12, color: '#aaaabc', textAlign: 'center' },
  disconnectBtn: { background: 'none', border: 'none', color: '#aaaabc', cursor: 'pointer', fontSize: 12, padding: '2px 4px', borderRadius: 3, transition: 'color 0.15s', flexShrink: 0 },
  connectBtn: { width: '100%', padding: '8px', background: 'none', border: '1px dashed rgba(0,0,0,0.12)', borderRadius: 8, color: '#888899', fontSize: 12, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', transition: 'all 0.15s' },
  noteBox: { marginTop: 8, padding: '8px 10px', background: 'rgba(196,125,0,0.05)', border: '1px solid rgba(196,125,0,0.15)', borderRadius: 7, fontSize: 11, color: '#886644' },
  configBox: { marginTop: 8, padding: '8px 10px', background: 'rgba(217,64,64,0.05)', border: '1px solid rgba(217,64,64,0.18)', borderRadius: 7, fontSize: 11, color: '#a33a3a' },
  warnBanner: { marginBottom: 14, padding: '10px 14px', background: 'rgba(196,125,0,0.08)', border: '1px solid rgba(196,125,0,0.22)', borderRadius: 8, fontSize: 12, color: '#7a5200' },
}
