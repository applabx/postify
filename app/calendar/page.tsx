'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { APP_TZ, APP_TZ_LABEL, dayKeyInZone, formatInZone, zonedTimeToUtc } from '@/lib/time'
import { PLATFORMS } from '@/lib/platforms'
import { useBrand } from '../brand-ui/brand-context'

interface CalendarPost {
  id: string
  text: string
  status: string
  scheduledAt: string | null
  updatedAt: string
  publishedAt: string | null
  createdAt: string
  targets: Array<{
    id: string
    status: string
    errorMessage?: string | null
    articleTitle?: string | null
    youtubeTitle?: string | null
    socialAccount: { id: string; platform: string; name: string }
  }>
}

const STATUS_COLOR: Record<string, string> = {
  SCHEDULED: '#7c6eff',
  PUBLISHING: '#f5a623',
  PUBLISHED: '#1a9e65',
  PARTIAL: '#f5a623',
  FAILED: '#ff5f5f',
  CANCELLED: '#75758a',
  DRAFT: '#8888a0',
}

function monthKey(year: number, month: number) {
  return `${year}-${String(month + 1).padStart(2, '0')}`
}

function gridDays(year: number, month: number): string[] {
  const firstUtc = Date.UTC(year, month, 1)
  const firstWeekday = new Date(firstUtc).getUTCDay() // 0 = Sunday
  const start = new Date(firstUtc - firstWeekday * 86400000)
  const days: string[] = []
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getTime() + i * 86400000)
    days.push(d.toISOString().slice(0, 10))
  }
  return days
}

export default function CalendarPage() {
  const { selectedBrandKey, selectedBrand, isAllBrands } = useBrand()
  const brandQuery = !isAllBrands && selectedBrandKey !== 'all' ? selectedBrandKey : null
  const todayKey = dayKeyInZone(new Date())
  const [cursor, setCursor] = useState(() => {
    const [y, m] = todayKey.split('-').map(Number)
    return { year: y, month: m - 1 }
  })
  const [summary, setSummary] = useState<{ byDay: Record<string, Record<string, number>>; byStatus: Record<string, number>; total: number; truncated: boolean }>({ byDay: {}, byStatus: {}, total: 0, truncated: false })
  const [dayPosts, setDayPosts] = useState<CalendarPost[]>([])
  const [dayLoading, setDayLoading] = useState(false)
  const [dayPage, setDayPage] = useState(1)
  const [hasMoreDay, setHasMoreDay] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [moveDate, setMoveDate] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [platformFilter, setPlatformFilter] = useState('')
  const [selectedDay, setSelectedDay] = useState(todayKey)

  const days = useMemo(() => gridDays(cursor.year, cursor.month), [cursor])

  const summarySeq = useRef(0)
  const load = useCallback(async () => {
    const seq = ++summarySeq.current
    setLoading(true)
    setError('')
    try {
      const from = zonedTimeToUtc(days[0], '00:00').toISOString()
      const to = zonedTimeToUtc(days[days.length - 1], '23:59').toISOString()
      const qs = new URLSearchParams({ from, to })
      if (statusFilter) qs.set('status', statusFilter)
      if (platformFilter) qs.set('platform', platformFilter)
      if (brandQuery) qs.set('brand', brandQuery)
      const res = await fetch(`/api/posts/summary?${qs.toString()}`)
      if (!res.ok) throw new Error('Could not load the calendar')
      const data = await res.json()
      if (seq !== summarySeq.current) return
      setSummary(data)
    } catch (e) {
      if (seq !== summarySeq.current) return
      setError(e instanceof Error ? e.message : 'Could not load the calendar')
    } finally {
      if (seq === summarySeq.current) setLoading(false)
    }
  }, [days, statusFilter, platformFilter, brandQuery])

  // Day details are loaded on demand so thousands of posts never ship to the browser.
  useEffect(() => {
    let cancelled = false
    setDayLoading(true)
    const qs = new URLSearchParams({
      from: zonedTimeToUtc(selectedDay, '00:00').toISOString(),
      to: zonedTimeToUtc(selectedDay, '23:59').toISOString(),
      limit: '100',
      page: String(dayPage),
    })
    if (statusFilter) qs.set('status', statusFilter)
    if (platformFilter) qs.set('platform', platformFilter)
    if (brandQuery) qs.set('brand', brandQuery)
    fetch(`/api/posts?${qs.toString()}`)
      .then(r => (r.ok ? r.json() : { posts: [] }))
      .then(d => {
        if (cancelled) return
        const list = d.posts || []
        setDayPosts(prev => (dayPage === 1 ? list : [...prev, ...list]))
        setHasMoreDay(list.length === 100)
      })
      .catch(() => { if (!cancelled) setDayPosts([]) })
      .finally(() => { if (!cancelled) setDayLoading(false) })
    return () => { cancelled = true }
  }, [selectedDay, statusFilter, platformFilter, dayPage, brandQuery])

  useEffect(() => { setDayPage(1) }, [selectedDay, statusFilter, platformFilter, brandQuery])

  useEffect(() => { load() }, [load])

  // Keep statuses fresh: a scheduled post that executes should not stay
  // "scheduled" on the calendar until a manual reload. Lightweight: refresh on
  // focus and once a minute (no websockets, no polling storm).
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') load() }
    const timer = setInterval(tick, 60_000)
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [load])

  const reschedule = async (postId: string, targetDay: string) => {
    const post = dayPosts.find((x) => x.id === postId)
    if (!post?.scheduledAt || post.status !== 'SCHEDULED') { setNotice({ kind: 'err', text: 'Only scheduled posts can be moved' }); return }
    // Preserve the wall-clock time of day, move the date.
    const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(post.scheduledAt))
    const when = zonedTimeToUtc(targetDay, hhmm).toISOString()
    const previous = dayPosts
    setBusyId(postId)
    setDayPosts(prev => prev.map(x => (x.id === postId ? { ...x, scheduledAt: when } : x)))
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduledAt: when, expectedUpdatedAt: post.updatedAt, ...(brandQuery && { brand: brandQuery }) }),
      })
      const result = await res.json().catch(() => null)
      if (!res.ok) throw new Error(result?.error || 'Reschedule failed')
      setDayPosts(prev => prev.map(x => (x.id === postId ? { ...x, updatedAt: result.post.updatedAt } : x)))
      setNotice({ kind: 'ok', text: `Moved to ${targetDay}` })
      await load()
    } catch (e) {
      setDayPosts(previous) // restore the previous UI state
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Reschedule failed' })
    } finally {
      setBusyId(null)
    }
  }

  const cancelPost = async (postId: string) => {
    const previous = dayPosts
    setBusyId(postId)
    setDayPosts(prev => statusFilter
      ? prev.filter(x => x.id !== postId)
      : prev.map(x => (x.id === postId ? { ...x, status: 'CANCELLED' } : x)))
    try {
      const res = await fetch(`/api/posts/${postId}${brandQuery ? `?brand=${encodeURIComponent(brandQuery)}` : ''}`, { method: 'DELETE' })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Cancel failed')
      setNotice({ kind: 'ok', text: 'Post cancelled' })
      await load()
    } catch (e) {
      setDayPosts(previous)
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Cancel failed' })
    } finally {
      setBusyId(null)
    }
  }

  const move = (delta: number) => {
    setCursor((c) => {
      const d = new Date(Date.UTC(c.year, c.month + delta, 1))
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() }
    })
  }
  const goToday = () => {
    const [y, m] = todayKey.split('-').map(Number)
    setCursor({ year: y, month: m - 1 })
    setSelectedDay(todayKey)
  }

  const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(cursor.year, cursor.month, 1)))

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <div>
          <h1 style={s.title}>Calendar</h1>
          <p style={s.sub}>{selectedBrand ? `${selectedBrand.name} workspace · ` : 'All Brands portfolio · '}{APP_TZ_LABEL} · click a day to see its posts · drag-free rescheduling via the post editor</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button style={s.btn} onClick={() => move(-1)} aria-label="Previous month">‹</button>
          <strong style={{ minWidth: 150, textAlign: 'center', fontSize: 14 }}>{monthLabel}</strong>
          <button style={s.btn} onClick={() => move(1)} aria-label="Next month">›</button>
          <button style={s.btn} onClick={goToday}>Today</button>
          <Link href={`/compose?date=${selectedDay}${brandQuery ? `&brand=${encodeURIComponent(brandQuery)}` : ''}`} style={{ ...s.btn, textDecoration: 'none', background: '#7c6eff', color: '#fff', borderColor: '#7c6eff' }}>
            + New post
          </Link>
        </div>
      </div>

      <div style={s.filters}>
        <select style={s.select} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {['DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIAL', 'FAILED', 'CANCELLED'].map((st) => (
            <option key={st} value={st}>{st}</option>
          ))}
        </select>
        <select style={s.select} value={platformFilter} onChange={(e) => setPlatformFilter(e.target.value)} aria-label="Filter by platform">
          <option value="">All platforms</option>
          {Object.entries(PLATFORMS).map(([id, p]) => (
            <option key={id} value={id}>{p.name}</option>
          ))}
        </select>
        <span style={s.count}>
          {loading ? 'Loading…' : `${summary.total} post${summary.total === 1 ? '' : 's'} in view${summary.truncated ? ' (showing the newest 20,000)' : ''}`}
        </span>
      </div>

      {error && <div style={s.error}>{error}</div>}

      <div style={s.grid}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
          <div key={d} style={s.weekday}>{d}</div>
        ))}
        {days.map((day) => {
          const counts = summary.byDay[day] || {}
          const count = Object.values(counts).reduce((a, b) => a + b, 0)
          const inMonth = day.startsWith(monthKey(cursor.year, cursor.month))
          const isToday = day === todayKey
          const selected = day === selectedDay
          return (
            <button
              key={day}
              onClick={() => setSelectedDay(day)}
              style={{
                ...s.cell,
                opacity: inMonth ? 1 : 0.45,
                borderColor: selected ? '#7c6eff' : '#ececf3',
                background: isToday ? '#f3f1ff' : '#fff',
              }}
              aria-label={`${day}, ${count} posts`}
              onDragOver={(e) => { e.preventDefault() }}
              onDrop={(e) => {
                e.preventDefault()
                const id = e.dataTransfer.getData('text/postify-id') || dragId
                setDragId(null)
                if (id) reschedule(id, day)
              }}
            >
              <div style={s.cellTop}>
                <span style={{ fontWeight: isToday ? 700 : 500 }}>{Number(day.slice(-2))}</span>
                {count > 0 && <span style={s.badge}>{count}</span>}
              </div>
              <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 4 }}>
                {Object.entries(counts).slice(0, 4).map(([st, n]) => (
                  <span key={st} title={`${st}: ${n}`} style={{ width: 8, height: 8, borderRadius: 4, background: STATUS_COLOR[st] || '#999' }} />
                ))}
              </div>
            </button>
          )
        })}
      </div>

      <div style={s.dayPanel}>
        <h2 style={s.dayTitle}>{selectedDay} · {dayLoading ? 'loading…' : `${dayPosts.length} post${dayPosts.length === 1 ? '' : 's'}`}</h2>
        {dayPosts.length === 0 && !dayLoading && (
          <p style={s.empty}>Nothing on this day. <Link href={`/compose?date=${selectedDay}`} style={{ color: '#7c6eff' }}>Create a post →</Link></p>
        )}
        {hasMoreDay && (
          <button style={{ ...s.btn, marginBottom: 8 }} onClick={() => setDayPage(p => p + 1)} disabled={dayLoading}>
            {dayLoading ? 'Loading…' : 'Load more'}
          </button>
        )}
        {notice && (
          <div style={{ fontSize: 12, color: notice.kind === 'ok' ? '#1a9e65' : '#d94040', marginBottom: 6 }}>{notice.text}</div>
        )}
        {dayPosts.map((p) => (
          <div
            key={p.id}
            style={{ ...s.postRow, opacity: busyId === p.id ? 0.5 : 1 }}
            draggable={p.status === 'SCHEDULED'}
            onDragStart={(e) => { e.dataTransfer.setData('text/postify-id', p.id); setDragId(p.id) }}
            onDragEnd={() => setDragId(null)}
          >
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              {[...new Set(p.targets.map((t) => t.socialAccount.platform))].slice(0, 5).map((pid) => (
                <span key={pid} style={{ fontSize: 10, fontWeight: 700, color: PLATFORMS[pid as keyof typeof PLATFORMS]?.color || '#666' }}>
                  {PLATFORMS[pid as keyof typeof PLATFORMS]?.icon || '?'}
                </span>
              ))}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: '#2a2a3e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.text?.trim()
                  || p.targets.find(target => target.articleTitle)?.articleTitle
                  || p.targets.find(target => target.youtubeTitle)?.youtubeTitle
                  || '(no text)'}
              </div>
              <div style={{ fontSize: 11, color: '#888899' }}>
                {(p.scheduledAt || p.publishedAt) ? formatInZone(p.scheduledAt || p.publishedAt!) : ''} · {p.status.toLowerCase()}
              </div>
              {p.status === 'SCHEDULED' && (
                <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="date"
                    aria-label={`Move post to date`}
                    value={moveDate}
                    onChange={(e) => setMoveDate(e.target.value)}
                    style={{ ...s.select, padding: '4px 8px' }}
                  />
                  <button
                    style={{ ...s.btn, padding: '4px 10px', minHeight: 34 }}
                    disabled={!moveDate || busyId === p.id}
                    onClick={() => moveDate && reschedule(p.id, moveDate)}
                  >
                    Move
                  </button>
                  <button
                    style={{ ...s.btn, padding: '4px 10px', minHeight: 34 }}
                    disabled={busyId === p.id}
                    onClick={() => cancelPost(p.id)}
                  >
                    Cancel post
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  wrap: { maxWidth: 1100, margin: 0 },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 14 },
  title: { fontSize: 20, margin: 0, color: '#1c1c2e' },
  sub: { fontSize: 12, color: '#8888a0', margin: '4px 0 0' },
  btn: { padding: '6px 12px', borderRadius: 7, border: '1px solid #e2e2ec', background: '#fff', cursor: 'pointer', fontSize: 12, color: '#33334d' },
  filters: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' },
  select: { padding: '6px 10px', borderRadius: 7, border: '1px solid #e2e2ec', fontSize: 12, background: '#fff' },
  count: { fontSize: 11, color: '#8888a0' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 },
  weekday: { fontSize: 11, color: '#8888a0', textAlign: 'center', paddingBottom: 2 },
  cell: { minHeight: 64, border: '1px solid #ececf3', borderRadius: 8, padding: 6, textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column' },
  cellTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: '#33334d' },
  badge: { fontSize: 10, background: '#7c6eff22', color: '#5a4fd8', borderRadius: 6, padding: '0 5px' },
  dayPanel: { marginTop: 20, border: '1px solid #ececf3', borderRadius: 10, padding: 14, background: '#fff' },
  dayTitle: { fontSize: 13, margin: '0 0 10px', color: '#33334d' },
  empty: { fontSize: 12, color: '#8888a0' },
  postRow: { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid #f3f3f8' },
  error: { background: '#fff1f1', color: '#c33', padding: '8px 10px', borderRadius: 8, fontSize: 12, marginBottom: 10 },
}
