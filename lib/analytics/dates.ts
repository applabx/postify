const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export const DAY_MS = 24 * 60 * 60 * 1000

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function todayUtc(now: Date = new Date()): string {
  return isoDate(now)
}

export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function dateAtUtcMidnight(value: string): Date {
  if (!isValidIsoDate(value)) throw new Error(`Invalid ISO date: ${value}`)
  const [year, month, day] = value.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

export function addDaysIso(value: string, days: number): string {
  const base = dateAtUtcMidnight(value)
  return isoDate(new Date(base.getTime() + days * DAY_MS))
}

export function daysInclusive(start: string, end: string): number {
  const a = dateAtUtcMidnight(start).getTime()
  const b = dateAtUtcMidnight(end).getTime()
  if (b < a) return 0
  return Math.floor((b - a) / DAY_MS) + 1
}

/** Epoch milliseconds from provider timestamps (seconds or ms) to UTC date. */
export function isoDateFromProviderTimestamp(value: unknown): string | null {
  const raw = typeof value === 'string' ? Number(value) : value
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null
  const ms = raw > 10_000_000_000 ? raw : raw * 1000
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? isoDate(date) : null
}

/** Parse provider date strings/timestamps; returns YYYY-MM-DD or null. */
export function isoDateFromProviderValue(value: unknown): string | null {
  if (typeof value === 'string') {
    const datePart = value.slice(0, 10)
    if (isValidIsoDate(datePart)) return datePart
  }
  return isoDateFromProviderTimestamp(value)
}

export function clampWindowToRetention(windowStart: string, windowEnd: string, maxBackfillDays: number | null, now: Date = new Date()): { startDate: string; endDate: string } {
  const today = isoDate(now)
  const endDate = windowEnd > today ? today : windowEnd
  let startDate = windowStart
  if (maxBackfillDays !== null && maxBackfillDays >= 0) {
    const earliest = addDaysIso(today, -maxBackfillDays)
    if (startDate < earliest) startDate = earliest
  }
  if (startDate > endDate) startDate = endDate
  return { startDate, endDate }
}
