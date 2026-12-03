import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextAvailableSlot } from '../lib/queue-engine'

const base = {
  timezone: 'Asia/Ho_Chi_Minh',
  weekdays: '1,2,3,4,5',
  slots: '09:00,13:30',
  isPaused: false,
}

test('next slot picks the first upcoming weekday slot in the queue timezone', () => {
  // Friday 2026-12-04 10:00 HCM (03:00Z) -> next is 13:30 HCM the same day
  const now = new Date('2026-12-04T03:00:00.000Z')
  const slot = nextAvailableSlot(base, [], now)
  assert.equal(slot?.toISOString(), '2026-12-04T06:30:00.000Z')
})

test('weekends are skipped and the next Monday slot is chosen', () => {
  // Friday 2026-12-04 14:00 HCM -> Monday 2026-12-07 09:00 HCM
  const now = new Date('2026-12-04T07:00:00.000Z')
  const slot = nextAvailableSlot(base, [], now)
  assert.equal(slot?.toISOString(), '2026-12-07T02:00:00.000Z')
})

test('reserved slots are skipped, and paused queues never assign', () => {
  const now = new Date('2026-12-04T03:00:00.000Z')
  const taken = [{ slotAt: new Date('2026-12-04T06:30:00.000Z') }]
  assert.equal(nextAvailableSlot(base, taken, now)?.toISOString(), '2026-12-07T02:00:00.000Z')
  assert.equal(nextAvailableSlot({ ...base, isPaused: true }, [], now), null)
})

test('DST zones advance correctly across a transition', () => {
  // New York: 2026-03-08 is the spring-forward day; 09:00 is EDT (-4)
  const ny = { timezone: 'America/New_York', weekdays: '0,1,2,3,4,5,6', slots: '09:00', isPaused: false }
  const slot = nextAvailableSlot(ny, [], new Date('2026-03-07T18:00:00.000Z'))
  assert.equal(slot?.toISOString(), '2026-03-08T13:00:00.000Z')
})

test('invalid configuration yields no slot instead of a wrong time', () => {
  assert.equal(nextAvailableSlot({ ...base, slots: 'nope' }, [], new Date()), null)
  assert.equal(nextAvailableSlot({ ...base, weekdays: '' }, [], new Date()), null)
})
