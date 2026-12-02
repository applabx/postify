/**
 * Timezone helpers for scheduling.
 *
 * Rules:
 *  - the database always stores absolute instants (UTC) — `new Date().toISOString()`
 *  - the UI collects a wall-clock date/time in the workspace timezone
 *  - conversion must survive DST transitions in zones that observe them
 *
 * No external date library: Intl gives the zone offset, and a two-pass
 * conversion resolves the ambiguous hour around a DST change.
 */

export const APP_TZ = process.env.NEXT_PUBLIC_APP_TZ || 'Asia/Ho_Chi_Minh'

export const APP_TZ_LABEL = APP_TZ.split('/').pop()?.replace(/_/g, ' ') ?? APP_TZ

/** Offset (ms) that `tz` had from UTC at the given instant. */
function zoneOffsetMs(instant: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0')
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return asUtc - instant.getTime()
}

/**
 * Convert a wall-clock date (`YYYY-MM-DD`) + time (`HH:mm`) in `tz` to the
 * corresponding absolute instant. Handles DST by re-evaluating the offset at
 * the first guess (the second pass lands on the correct side of a transition).
 */
export function zonedTimeToUtc(dateStr: string, timeStr: string, tz: string = APP_TZ): Date {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const tm = /^(\d{2}):(\d{2})$/.exec(timeStr)
  if (!dm || !tm) throw new Error(`Invalid date/time: ${dateStr} ${timeStr}`)

  const [, y, mo, d] = dm.map(Number)
  const [, h, mi] = tm.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) {
    throw new Error(`Invalid date/time: ${dateStr} ${timeStr}`)
  }

  const utcGuess = Date.UTC(y, mo - 1, d, h, mi, 0)
  const firstPass = utcGuess - zoneOffsetMs(new Date(utcGuess), tz)
  const secondPass = utcGuess - zoneOffsetMs(new Date(firstPass), tz)
  return new Date(secondPass)
}

/** Format an instant in the workspace timezone. */
export function formatInZone(instant: string | Date, opts: Intl.DateTimeFormatOptions = {}): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TZ,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...opts,
  }).format(date)
}

/** Calendar-day key (`YYYY-MM-DD`) for an instant in the workspace timezone. */
export function dayKeyInZone(instant: string | Date, tz: string = APP_TZ): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export interface ScheduleValidation {
  ok: boolean
  error?: string
  instant?: Date
}

/** Validate a requested schedule: parseable, in the future, within 5 years. */
export function validateSchedule(
  dateStr: string,
  timeStr: string,
  now: number = Date.now(),
  tz: string = APP_TZ
): ScheduleValidation {
  let instant: Date
  try {
    instant = zonedTimeToUtc(dateStr, timeStr, tz)
  } catch {
    return { ok: false, error: 'Invalid date or time' }
  }
  if (Number.isNaN(instant.getTime())) return { ok: false, error: 'Invalid date or time' }
  if (instant.getTime() <= now + 30_000) return { ok: false, error: 'Scheduled time must be in the future' }
  if (instant.getTime() > now + 5 * 365 * 24 * 3600 * 1000) {
    return { ok: false, error: 'Scheduled time is too far in the future' }
  }
  return { ok: true, instant }
}
