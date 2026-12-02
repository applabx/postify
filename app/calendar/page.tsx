'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { APP_TZ_LABEL, dayKeyInZone, formatInZone, zonedTimeToUtc } from '@/lib/time'
import { PLATFORMS } from '@/lib/platforms'

interface CalendarPost {
  id: string
  text: string
  status: string
  scheduledAt: string | null
  publishedAt: string | null
  createdAt: string
  targets: Array<{
    id: string
    status: string
    errorMessage?: string | null
    socialAccount: { id: string; platform: string; name: string }
  }>
}

const STATUS_COLOR: Record<string, string> = {
  SCHEDULED: '#7c6eff',
  PUBLISHING: '#f5a623',
  PUBLISHED: '#1a9e65',
  PARTIAL: '#f5a623',
  FAILED: '#ff5f5f',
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
  const todayKey = dayKeyInZone(new Date())
  const [cursor, setCursor] = useState(() => {
    const [y, m] = todayKey.split('-').map(Number)
    return { year: y, month: m - 1 }
  })
  const [summary, setSummary] = useState<{ byDay: Record<string, Record<string, number>>; byStatus: Record<string, number>; total: number; truncated: boolean }>({ byDay: {}, byStatus: {}, total: 0, truncated: false })
  const [dayPosts, setDayPosts] = useState<CalendarPost[]>([])
  const [dayLoading, setDayLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [platformFilter, setPlatformFilter] = useState('')
  const [selectedDay, setSelectedDay] = useState(todayKey)

  const days = useMemo(() => gridDays(cursor.year, cursor.month), [cursor])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const from = zonedTimeToUtc(days[0], '00:00').toISOString()
      const to = zonedTimeToUtc(days[days.length - 1], '23:59').toISOString()
      const qs = new URLSearchParams({ from, to })
      if (statusFilter) qs.set('status', statusFilter)
      if (platformFilter) qs.set('platform', platformFilter)
      const res = await fetch(`/api/posts/summary?${qs.toString()}`)
      if (!res.ok) throw new Error('Could not load the calendar')
      setSummary(await res.json())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the calendar')
    } finally {
      setLoading(false)
    }
  }, [days, statusFilter, platformFilter])

  // Day details are loaded on demand so thousands of posts never ship to the browser.
  useEffect(() => {
    let cancelled = false
    setDayLoading(true)
    const qs = new URLSearchParams({
      from: zonedTimeToUtc(selectedDay, '00:00').toISOString(),
      to: zonedTimeToUtc(selectedDay, '23:59').toISOString(),
      limit: '100',
    })
    if (statusFilter) qs.set('status', statusFilter)
    if (platformFilter) qs.set('platform', platformFilter)
    fetch(`/api/posts?${qs.toString()}`)
      .then(r => (r.ok ? r.json() : { posts: [] }))
      .then(d => { if (!cancelled) setDayPosts(d.posts || []) })
      .catch(() => { if (!cancelled) setDayPosts([]) })
      .finally(() => { if (!cancelled) setDayLoading(false) })
    return () => { cancelled = true }
  }, [selectedDay, statusFilter, platformFilter])

  useEffect(() => { load() }, [load])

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
          <p style={s.sub}>{APP_TZ_LABEL} · click a day to see its posts · drag-free rescheduling via the post editor</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button style={s.btn} onClick={() => move(-1)} aria-label="Previous month">‹</button>
          <strong style={{ minWidth: 150, textAlign: 'center', fontSize: 14 }}>{monthLabel}</strong>
          <button style={s.btn} onClick={() => move(1)} aria-label="Next month">›</button>
          <button style={s.btn} onClick={goToday}>Today</button>
          <Link href={`/compose?date=${selectedDay}`} style={{ ...s.btn, textDecoration: 'none', background: '#7c6eff', color: '#fff', borderColor: '#7c6eff' }}>
            + New post
          </Link>
        </div>
      </div>

      <div style={s.filters}>
        <select style={s.select} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {['DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIAL', 'FAILED'].map((st) => (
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
        {dayPosts.map((p) => (
          <div key={p.id} style={s.postRow}>
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              {[...new Set(p.targets.map((t) => t.socialAccount.platform))].slice(0, 5).map((pid) => (
                <span key={pid} style={{ fontSize: 10, fontWeight: 700, color: PLATFORMS[pid as keyof typeof PLATFORMS]?.color || '#666' }}>
                  {PLATFORMS[pid as keyof typeof PLATFORMS]?.icon || '?'}
                </span>
              ))}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: '#2a2a3e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.text || '(no text)'}
              </div>
              <div style={{ fontSize: 11, color: '#888899' }}>
                {(p.scheduledAt || p.publishedAt) ? formatInZone(p.scheduledAt || p.publishedAt!) : ''} · {p.status.toLowerCase()}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  wrap: { padding: 24, maxWidth: 1100, margin: '0 auto' },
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
