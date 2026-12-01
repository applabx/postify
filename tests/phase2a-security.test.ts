import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  storeOAuthData,
  peekOAuthData,
  consumeOAuthData,
  __clearOAuthTempStore,
} from '../lib/oauth-temp-store'
import { redactOAuthPending } from '../lib/oauth-pending-view'
import { getClientIp, proxyHeadersTrusted } from '../lib/client-ip'
import {
  LOCKOUT_THRESHOLD,
  LOCKOUT_DURATION_MS,
  isLocked,
  nextLockoutState,
  shouldResetAttempts,
} from '../lib/login-lockout'
import { safeError, sanitizeForLog } from '../lib/safe-error'
import { authorizeCron, extractBearer, constantTimeEquals } from '../lib/cron-auth'

function headers(map: Record<string, string>) {
  return { get: (name: string) => map[name] ?? null }
}

// ─── OAuth pending store ────────────────────────────────────────────────────
test('pending store binds entries to the authenticated user', () => {
  __clearOAuthTempStore()
  const key = storeOAuthData({ accessToken: 'secret-token', pages: [{ id: 'p1' }] }, 'user-A')

  assert.equal(peekOAuthData(key, 'user-B'), null, 'other user cannot read the entry')
  const data = peekOAuthData<{ accessToken: string }>(key, 'user-A')
  assert.equal(data?.accessToken, 'secret-token')
})

test('pending store is single-use (replay rejected) and wipes the payload', () => {
  __clearOAuthTempStore()
  const key = storeOAuthData({ accessToken: 'tok' }, 'user-A')

  assert.deepEqual(consumeOAuthData(key, 'user-A'), { accessToken: 'tok' })
  assert.equal(consumeOAuthData(key, 'user-A'), null, 'second consume rejected')
  assert.equal(peekOAuthData(key, 'user-A'), null, 'consumed entry is not readable')
})

test('pending store expires entries', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  __clearOAuthTempStore()
  const key = storeOAuthData({ accessToken: 'tok' }, 'user-A')
  t.mock.timers.tick(5 * 60 * 1000 + 1)
  assert.equal(peekOAuthData(key, 'user-A'), null, 'entry expired after 5 minutes')
  assert.equal(consumeOAuthData(key, 'user-A'), null)
})

test('wrong-owner access never consumes or destroys the legitimate entry', () => {
  __clearOAuthTempStore()
  const key = storeOAuthData({ accessToken: 'tok' }, 'user-A')
  for (let i = 0; i < 10; i++) {
    assert.equal(peekOAuthData(key, 'attacker'), null)
    assert.equal(consumeOAuthData(key, 'attacker'), null)
  }
  assert.deepEqual(peekOAuthData(key, 'user-A'), { accessToken: 'tok' }, 'owner entry intact')
  assert.deepEqual(consumeOAuthData(key, 'user-A'), { accessToken: 'tok' }, 'owner can still consume')
})

test('concurrent consumption yields the payload exactly once', async () => {
  __clearOAuthTempStore()
  const key = storeOAuthData({ accessToken: 'tok' }, 'user-A')
  const results = await Promise.all(
    Array.from({ length: 8 }, async () => consumeOAuthData<{ accessToken: string }>(key, 'user-A'))
  )
  assert.equal(results.filter(Boolean).length, 1, 'only one consumer wins')
})

test('storeOAuthData refuses an anonymous owner', () => {
  assert.throws(() => storeOAuthData({}, ''))
})

// ─── Pending display view ───────────────────────────────────────────────────
test('redactOAuthPending strips provider credentials recursively', () => {
  const redacted = redactOAuthPending({
    accessToken: 'at',
    refreshToken: 'rt',
    tokenExpiry: '2026-01-01',
    pages: [
      {
        id: 'page-1',
        name: 'My Page',
        pageAccessToken: 'pat',
        instagramAccountId: 'ig-1',
      },
    ],
    nested: { accessTokenSecret: 'ats', boards: [{ id: 'b1', name: 'Board' }] },
  }) as Record<string, any>

  assert.equal(redacted.accessToken, undefined)
  assert.equal(redacted.refreshToken, undefined)
  assert.equal(redacted.tokenExpiry, undefined, 'expiry metadata is not exposed either')
  assert.equal(redacted.pages[0].pageAccessToken, undefined)
  assert.equal(redacted.pages[0].name, 'My Page')
  assert.equal(redacted.pages[0].instagramAccountId, 'ig-1')
  assert.equal(redacted.nested.accessTokenSecret, undefined)
  assert.equal(redacted.nested.boards[0].name, 'Board')
})

// ─── Trusted proxy / client IP ──────────────────────────────────────────────
test('proxy headers are trusted only when configured', () => {
  assert.equal(proxyHeadersTrusted({ NODE_ENV: 'production' } as NodeJS.ProcessEnv), true)
  assert.equal(
    proxyHeadersTrusted({ NODE_ENV: 'production', TRUST_PROXY: 'false' } as NodeJS.ProcessEnv),
    false
  )
  assert.equal(proxyHeadersTrusted({ NODE_ENV: 'development' } as NodeJS.ProcessEnv), false)
})

test('getClientIp prefers Cloudflare and validates addresses', () => {
  const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv
  assert.equal(
    getClientIp(headers({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1' }), prod),
    '203.0.113.9'
  )
  // right-most XFF entry is the peer the reverse proxy saw
  assert.equal(getClientIp(headers({ 'x-forwarded-for': '6.6.6.6, 198.51.100.4' }), prod), '198.51.100.4')
  // spoofed / malformed values are ignored entirely
  assert.equal(getClientIp(headers({ 'x-forwarded-for': '<script>' }), prod), 'unknown')
  assert.equal(getClientIp(headers({ 'x-real-ip': '203.0.113.7:443' }), prod), '203.0.113.7')
  // proxy headers ignored when trust is disabled
  assert.equal(
    getClientIp(headers({ 'cf-connecting-ip': '203.0.113.9' }), {
      NODE_ENV: 'production',
      TRUST_PROXY: 'false',
    } as NodeJS.ProcessEnv),
    'local'
  )
})

// ─── Lockout policy ─────────────────────────────────────────────────────────
test('lockout is bounded and cannot be made permanent', () => {
  let attempts = 0
  for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i++) {
    const s = nextLockoutState(attempts)
    attempts = s.failedLoginAttempts
    assert.equal(s.lockedUntil, null)
  }
  const locked = nextLockoutState(attempts, 1_000)
  assert.equal(locked.failedLoginAttempts, LOCKOUT_THRESHOLD)
  assert.equal(locked.lockedUntil?.getTime(), 1_000 + LOCKOUT_DURATION_MS)
  assert.equal(isLocked(locked.lockedUntil, 1_000), true)
  assert.equal(isLocked(locked.lockedUntil, 1_000 + LOCKOUT_DURATION_MS + 1), false)
  assert.equal(shouldResetAttempts(locked.lockedUntil, 1_000 + LOCKOUT_DURATION_MS + 1), true)
  // After expiry the counter restarts, so the lock is never extended forever.
  assert.equal(shouldResetAttempts(locked.lockedUntil, 1_000), false)
})

// ─── Error redaction ────────────────────────────────────────────────────────
test('safeError removes credentials from messages, URLs and responses', () => {
  const axiosLike = {
    message: 'Request failed with status code 400',
    response: {
      status: 400,
      data: { error: 'invalid', access_token: 'EAAB-secret-token', refresh_token: 'rt-secret' },
    },
    config: {
      method: 'post',
      url: 'https://graph.facebook.com/v20/me?access_token=EAAB-secret&secret=abc123',
    },
  }
  const text = safeError(axiosLike)
  assert.ok(!text.includes('EAAB-secret'), text)
  assert.ok(!text.includes('abc123'), text)
  assert.ok(!text.includes('rt-secret'), text)
  assert.ok(text.includes('status=400'))
  assert.ok(text.includes('[REDACTED]'))
})

test('safeError and sanitizeForLog redact bearer tokens and basic auth URLs', () => {
  assert.ok(!safeError(new Error('Authorization: Bearer abc.def.ghi')).includes('abc.def.ghi'))
  assert.ok(!sanitizeForLog('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig').includes('eyJhbGciOiJIUzI1NiJ9'))
  assert.ok(!sanitizeForLog('https://user:supersecret@api.example.com/x').includes('supersecret'))
  assert.ok(sanitizeForLog('x'.repeat(2000)).length <= 501)
})

// ─── Cron auth ─────────────────────────────────────────────────────────────
test('cron auth requires a bearer header (query secrets rejected)', () => {
  assert.equal(extractBearer('Bearer s3cret'), 's3cret')
  assert.equal(extractBearer('bearer s3cret'), 's3cret')
  assert.equal(extractBearer('s3cret'), null)
  assert.equal(extractBearer(null), null)

  assert.deepEqual(authorizeCron({ authorization: null, expectedSecret: 's3cret' }), { ok: false, status: 401 })
  assert.deepEqual(authorizeCron({ authorization: 'Bearer wrong', expectedSecret: 's3cret' }), { ok: false, status: 401 })
  assert.deepEqual(authorizeCron({ authorization: 'Bearer s3cret', expectedSecret: 's3cret' }), { ok: true, via: 'header' })
  assert.deepEqual(authorizeCron({ authorization: 'Bearer s3cret', expectedSecret: undefined }), { ok: false, status: 503 })
  assert.deepEqual(authorizeCron({ authorization: 'Bearer s3cret', expectedSecret: '' }), { ok: false, status: 503 })

  // Query secrets are rejected unless the migration flag is explicitly on.
  assert.deepEqual(
    authorizeCron({ authorization: null, querySecret: 's3cret', expectedSecret: 's3cret' }),
    { ok: false, status: 401 }
  )
  assert.deepEqual(
    authorizeCron({
      authorization: null,
      querySecret: 's3cret',
      expectedSecret: 's3cret',
      allowLegacyQuery: true,
    }),
    { ok: true, via: 'query-legacy' }
  )
  assert.deepEqual(
    authorizeCron({
      authorization: null,
      querySecret: 'wrong',
      expectedSecret: 's3cret',
      allowLegacyQuery: true,
    }),
    { ok: false, status: 401 }
  )
  assert.equal(constantTimeEquals('abc', 'abc'), true)
  assert.equal(constantTimeEquals('abc', 'abcd'), false)
})
