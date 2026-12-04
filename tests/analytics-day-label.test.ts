import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatDayLabel } from '../lib/day-label'

test('analytics day labels use the SQL-resolved calendar day verbatim', () => {
  assert.equal(formatDayLabel('2026-12-05'), '5 Dec')
  assert.equal(formatDayLabel('2026-01-01'), '1 Jan')
  assert.equal(formatDayLabel('2026-11-30'), '30 Nov')
  assert.equal(formatDayLabel('not-a-day'), 'not-a-day')
})
