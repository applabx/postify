import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeLoginEmail } from '../lib/auth'

test('login email is normalised before lookup and rate limiting', () => {
  assert.equal(normalizeLoginEmail('prod@test.com'), 'prod@test.com')
  assert.equal(normalizeLoginEmail('  PROD@Test.COM '), 'prod@test.com')
  assert.equal(normalizeLoginEmail('Prod@test.com'), 'prod@test.com')
})
