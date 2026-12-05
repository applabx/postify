'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function WordPressConnectPage() {
  const router = useRouter()
  const [siteUrl, setSiteUrl] = useState('')
  const [username, setUsername] = useState('')
  const [applicationPassword, setApplicationPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleConnect = async () => {
    if (!siteUrl.trim() || !username.trim() || !applicationPassword.trim()) {
      setError('Enter the site URL, the WordPress username and the Application Password.')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/oauth/wordpress/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteUrl: siteUrl.trim(), username: username.trim(), applicationPassword: applicationPassword.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Connection failed')
      router.push('/accounts?success=wordpress')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect. Check the site URL and credentials.')
      setLoading(false)
    }
  }

  return (
    <div style={s.wrap}>
      <div style={s.card}>
        <div style={s.header}>
          <div style={s.icon}>W</div>
          <div>
            <h2 style={s.title}>Connect WordPress</h2>
            <p style={s.sub}>Self-hosted site · Application Password</p>
          </div>
        </div>

        <div style={s.divider} />

        <div style={s.infoBox}>
          <strong style={{ color: '#f0f0f2' }}>Create an Application Password</strong>
          <ol style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Log in to your WordPress admin and open <strong>Users → Profile</strong>.</li>
            <li>Scroll to <strong>Application Passwords</strong>, name it “Postify” and click <strong>Add New</strong>.</li>
            <li>Copy the generated password (it contains spaces — paste it as shown).</li>
            <li>Use your normal username but <strong>never your login password</strong>. The site must be served over HTTPS.</li>
          </ol>
        </div>

        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={s.label}>Site URL</label>
            <input
              style={s.input}
              type="url"
              placeholder="https://your-site.com"
              value={siteUrl}
              onChange={e => setSiteUrl(e.target.value)}
              spellCheck={false}
            />
          </div>
          <div>
            <label style={s.label}>WordPress username</label>
            <input
              style={s.input}
              type="text"
              placeholder="editor"
              value={username}
              onChange={e => setUsername(e.target.value)}
              autoComplete="username"
              spellCheck={false}
            />
          </div>
          <div>
            <label style={s.label}>Application Password</label>
            <input
              style={s.input}
              type="password"
              placeholder="xxxx xxxx xxxx xxxx xxxx xxxx"
              value={applicationPassword}
              onChange={e => setApplicationPassword(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleConnect()}
              autoComplete="off"
              spellCheck={false}
            />
            <div style={{ fontSize: 11, color: '#8888a0', marginTop: 6 }}>
              The site is verified before it is saved: identity, REST API and publishing permission. Connecting again updates the credentials.
            </div>
          </div>
        </div>

        {error && <div style={s.errorBox} role="alert">{error}</div>}

        <div style={s.divider} />

        <div style={s.footer}>
          <button style={s.btnSecondary} onClick={() => router.push('/accounts')}>Cancel</button>
          <button style={{ ...s.btnPrimary, opacity: loading ? 0.6 : 1 }} onClick={handleConnect} disabled={loading}>
            {loading ? 'Verifying…' : 'Connect site'}
          </button>
        </div>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  wrap: { minHeight: '100vh', background: '#0f0f11', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { background: '#17171a', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 500 },
  header: { display: 'flex', alignItems: 'center', gap: 14, marginBottom: 20 },
  icon: { width: 44, height: 44, background: '#21759b', borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: 20, fontWeight: 700, flexShrink: 0 },
  title: { fontSize: 18, fontWeight: 600, color: '#f0f0f2', margin: 0 },
  sub: { fontSize: 13, color: '#9999aa', margin: '3px 0 0' },
  divider: { height: 1, background: 'rgba(255,255,255,0.07)', margin: '20px 0' },
  infoBox: { padding: '14px 16px', background: 'rgba(33,117,155,0.10)', border: '1px solid rgba(33,117,155,0.28)', borderRadius: 10, fontSize: 13, color: '#b9b9c6', lineHeight: 1.7 },
  label: { display: 'block', fontSize: 12, color: '#9999aa', marginBottom: 6 },
  input: { width: '100%', background: '#1e1e22', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#f0f0f2', fontSize: 14, padding: '10px 12px', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' },
  errorBox: { marginTop: 14, padding: '10px 14px', background: 'rgba(255,95,95,0.08)', border: '1px solid rgba(255,95,95,0.25)', borderRadius: 8, fontSize: 13, color: '#ff8f8f', lineHeight: 1.6 },
  footer: { display: 'flex', justifyContent: 'flex-end', gap: 10 },
  btnPrimary: { padding: '10px 20px', background: '#21759b', border: 'none', borderRadius: 8, color: 'white', fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' },
  btnSecondary: { padding: '10px 16px', background: 'transparent', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, color: '#9999aa', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
}
