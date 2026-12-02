import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarisePosts } from '../lib/calendar-summary'

const row = (status: string, when: string) => ({
  status,
  scheduledAt: when,
  publishedAt: null,
  createdAt: when,
})

test('calendar summary counts by status and by day', () => {
  const summary = summarisePosts([
    row('SCHEDULED', '2026-12-01T02:00:00.000Z'),
    row('SCHEDULED', '2026-12-01T05:00:00.000Z'),
    row('PUBLISHED', '2026-12-01T09:00:00.000Z'),
    row('FAILED', '2026-12-02T01:00:00.000Z'),
  ])
  assert.equal(summary.total, 4)
  assert.deepEqual(summary.byStatus, { SCHEDULED: 2, PUBLISHED: 1, FAILED: 1 })
  assert.deepEqual(summary.byDay['2026-12-01'], { SCHEDULED: 2, PUBLISHED: 1 })
  assert.deepEqual(summary.byDay['2026-12-02'], { FAILED: 1 })
  assert.equal(summary.truncated, false)
})

test('calendar summary uses publishedAt when scheduledAt is absent and flags truncation', () => {
  const summary = summarisePosts(
    [
      { status: 'PUBLISHED', scheduledAt: null, publishedAt: '2026-12-03T10:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' },
      { status: 'DRAFT', scheduledAt: null, publishedAt: null, createdAt: '2026-12-04T10:00:00.000Z' },
    ],
    2
  )
  assert.deepEqual(summary.byDay['2026-12-03'], { PUBLISHED: 1 })
  assert.deepEqual(summary.byDay['2026-12-04'], { DRAFT: 1 })
  assert.equal(summary.truncated, true, 'hitting the cap must be reported, never silent')
})

test('calendar summary stays accurate for a large fixture (10,000 rows)', () => {
  const rows = Array.from({ length: 10000 }, (_, i) => {
    const day = String((i % 28) + 1).padStart(2, '0')
    return row(i % 3 === 0 ? 'PUBLISHED' : 'SCHEDULED', `2026-11-${day}T0${i % 10}:00:00.000Z`)
  })
  const started = Date.now()
  const summary = summarisePosts(rows)
  const elapsed = Date.now() - started
  assert.equal(summary.total, 10000)
  assert.equal(summary.byStatus.PUBLISHED, 3334)
  assert.equal(summary.byStatus.SCHEDULED, 6666)
  assert.ok(elapsed < 2000, `aggregation took ${elapsed}ms`)
  const dayTotals = Object.values(summary.byDay).reduce(
    (acc, statuses) => acc + Object.values(statuses).reduce((a, b) => a + b, 0),
    0
  )
  assert.equal(dayTotals, 10000)
})
