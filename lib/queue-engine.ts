/**
 * Recurring publishing queue engine.
 *
 * A queue owns a timezone, allowed weekdays and one or more daily slots. The
 * next free slot is computed in the queue's timezone (DST-safe) and reserved
 * atomically by the caller via a unique (queueId, slotAt) constraint, so two
 * concurrent submissions can never claim the same slot.
 */
import { dayKeyInZone, zonedTimeToUtc } from './time'

export interface QueueConfig {
  timezone: string
  weekdays: string // "1,2,3,4,5" (0 = Sunday)
  slots: string // "09:00,13:30"
  isPaused: boolean
}

export interface ReservedSlot {
  slotAt: Date
}

function parseDays(value: string): Set<number> {
  return new Set(
    value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
  )
}

function parseSlots(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s))
    .sort()
}

/** Next free slot after `now`, skipping reserved instants and paused queues. */
export function nextAvailableSlot(
  queue: QueueConfig,
  reserved: ReservedSlot[],
  now: Date = new Date()
): Date | null {
  if (queue.isPaused) return null
  const days = parseDays(queue.weekdays)
  const slots = parseSlots(queue.slots)
  if (days.size === 0 || slots.length === 0) return null

  const taken = new Set(reserved.map((r) => r.slotAt.getTime()))
  const horizonDays = 60

  for (let offset = 0; offset <= horizonDays; offset++) {
    const probe = new Date(now.getTime() + offset * 86_400_000)
    const dayKey = dayKeyInZone(probe, queue.timezone)
    const weekday = new Date(`${dayKey}T00:00:00Z`).getUTCDay()
    if (!days.has(weekday)) continue
    for (const slot of slots) {
      const instant = zonedTimeToUtc(dayKey, slot, queue.timezone)
      if (instant.getTime() <= now.getTime() + 60_000) continue
      if (taken.has(instant.getTime())) continue
      return instant
    }
  }
  return null
}
