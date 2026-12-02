import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zonedTimeToUtc, dayKeyInZone, formatInZone, validateSchedule } from '../lib/time'

const HCM = 'Asia/Ho_Chi_Minh'
const NY = 'America/New_York'
const BERLIN = 'Europe/Berlin'

test('scheduling stores absolute UTC instants', () => {
  // UTC+7 year-round
  assert.equal(zonedTimeToUtc('2026-06-01', '09:00', HCM).toISOString(), '2026-06-01T02:00:00.000Z')
  assert.equal(zonedTimeToUtc('2026-12-31', '23:30', HCM).toISOString(), '2026-12-31T16:30:00.000Z')
})

test('DST transitions are handled on both sides', () => {
  // US spring forward 2026-03-08: 09:00 is EDT (-4) → 13:00Z
  assert.equal(zonedTimeToUtc('2026-03-08', '09:00', NY).toISOString(), '2026-03-08T13:00:00.000Z')
  // before the change: EST (-5) → 14:00Z
  assert.equal(zonedTimeToUtc('2026-03-01', '09:00', NY).toISOString(), '2026-03-01T14:00:00.000Z')
  // EU summer time: 09:00 CEST (+2)
  assert.equal(zonedTimeToUtc('2026-07-01', '09:00', BERLIN).toISOString(), '2026-07-01T07:00:00.000Z')
  // EU winter time: 09:00 CET (+1)
  assert.equal(zonedTimeToUtc('2026-01-15', '09:00', BERLIN).toISOString(), '2026-01-15T08:00:00.000Z')
})

test('day keys and formatting follow the workspace timezone', () => {
  // 2026-06-01T20:00Z is already 03:00 on 2 June in Ho Chi Minh
  assert.equal(dayKeyInZone('2026-06-01T20:00:00.000Z', HCM), '2026-06-02')
  assert.equal(dayKeyInZone('2026-06-01T20:00:00.000Z', 'UTC'), '2026-06-01')
  assert.match(formatInZone('2026-06-01T02:00:00.000Z', { timeZone: HCM }), /09:00/)
})

test('schedule validation rejects the past, garbage and absurd dates', () => {
  const now = Date.parse('2026-06-01T00:00:00.000Z')
  assert.equal(validateSchedule('2026-06-02', '09:00', now, HCM).ok, true)
  assert.equal(validateSchedule('2026-05-31', '09:00', now, HCM).ok, false)
  assert.equal(validateSchedule('not-a-date', '09:00', now, HCM).ok, false)
  assert.equal(validateSchedule('2026-06-02', '25:00', now, HCM).ok, false)
  assert.equal(validateSchedule('2099-01-01', '09:00', now, HCM).ok, false)
})

test('a schedule created in the local zone round-trips to the same wall clock', () => {
  const instant = zonedTimeToUtc('2026-11-15', '18:45', HCM)
  assert.equal(dayKeyInZone(instant, HCM), '2026-11-15')
  assert.match(formatInZone(instant, { timeZone: HCM }), /18:45/)
})
