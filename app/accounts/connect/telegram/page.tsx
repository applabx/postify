'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function TelegramConnectPage() {
  const router = useRouter()
  const [botToken, setBotToken] = useState('')
  const [channel, setChannel] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleConnect = async () => {
    if (!botToken.trim() || !channel.trim()) {
      setError('Enter the bot token and the channel @username or -100… ID.')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/oauth/telegram/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken: botToken.trim(), channel: channel.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Connection failed')
      router.push('/accounts?success=telegram')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect. Check the token and channel.')
      setLoading(false)
    }
  }

  return (
    <div style={s.wrap}>
      <div style={s.card}>
        <div style={s.header}>
          <div style={s.icon}>✈</div>
          <div>
            <h2 style={s.title}>Connect Telegram</h2>
            <p style={s.sub}>Publish to one channel through your own bot</p>
          </div>
        </div>

        <div style={s.divider} />

        <div style={s.infoBox}>
          <strong style={{ color: '#f0f0f2' }}>Setup (once per bot)</strong>
          <ol style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" style={s.link}>@BotFather</a>, send <code>/newbot</code>, and copy the token (it looks like <code>123456789:AA…</code>).</li>
            <li>In Telegram, open your channel → Administrators → Add Administrator → choose the bot.</li>
            <li>Enable <strong>Post Messages</strong> for the bot, then save.</li>
            <li>Paste the token and the channel below. Repeat for each channel.</li>
          </ol>
        </div>

        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={s.label}>Bot token</label>
            <input
              style={s.input}
              type="password"
              placeholder="123456789:AA..."
              value={botToken}
              onChange={e => setBotToken(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div>
            <label style={s.label}>Channel @username or -100… ID</label>
            <input
              style={s.input}
              type="text"
              placeholder="@mychannel or -1001234567890"
              value={channel}
              onChange={e => setChannel(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleConnect()}
              spellCheck={false}
            />
            <div style={{ fontSize: 11, color: '#8888a0', marginTop: 6 }}>
              Private channels have no public link; use the channel ID instead. The bot must already be an administrator.
            </div>
          </div>
        </div>

        {error && <div style={s.errorBox} role="alert">{error}</div>}

        <div style={s.divider} />

        <div style={s.footer}>
          <button style={s.btnSecondary} onClick={() => router.push('/accounts')}>Cancel</button>
          <button style={{ ...s.btnPrimary, opacity: loading ? 0.6 : 1 }} onClick={handleConnect} disabled={loading}>
            {loading ? 'Verifying…' : 'Connect channel'}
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
  icon: { width: 44, height: 44, background: '#229ed9', borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: 20, flexShrink: 0 },
  title: { fontSize: 18, fontWeight: 600, color: '#f0f0f2', margin: 0 },
  sub: { fontSize: 13, color: '#9999aa', margin: '3px 0 0' },
  divider: { height: 1, background: 'rgba(255,255,255,0.07)', margin: '20px 0' },
  infoBox: { padding: '14px 16px', background: 'rgba(34,158,217,0.07)', border: '1px solid rgba(34,158,217,0.22)', borderRadius: 10, fontSize: 13, color: '#b9b9c6', lineHeight: 1.7 },
  link: { color: '#3aa9e0' },
  label: { display: 'block', fontSize: 12, color: '#9999aa', marginBottom: 6 },
  input: { width: '100%', background: '#1e1e22', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#f0f0f2', fontSize: 14, padding: '10px 12px', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' },
  errorBox: { marginTop: 14, padding: '10px 14px', background: 'rgba(255,95,95,0.08)', border: '1px solid rgba(255,95,95,0.25)', borderRadius: 8, fontSize: 13, color: '#ff8f8f', lineHeight: 1.6 },
  footer: { display: 'flex', justifyContent: 'flex-end', gap: 10 },
  btnPrimary: { padding: '10px 20px', background: '#229ed9', border: 'none', borderRadius: 8, color: 'white', fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' },
  btnSecondary: { padding: '10px 16px', background: 'transparent', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, color: '#9999aa', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
}
