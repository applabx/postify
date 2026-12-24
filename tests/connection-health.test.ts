import { test } from 'node:test'
import assert from 'node:assert/strict'

import { baseHealth, probeIdentity, type AccountLike } from '../lib/connection-health'

process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

function account(overrides: Partial<AccountLike> = {}): AccountLike {
  return {
    id: 'acc-1', platform: 'BLUESKY', accountType: 'PERSONAL', name: 'Bluesky',
    externalId: 'did:plc:test', accessToken: 'enc:v1:invalid', isActive: true,
    tokenExpiry: new Date(Date.now() + 86_400_000), ...overrides,
  }
}

test('diagnostics never call a provider for disconnected or expired accounts', async () => {
  const { http } = await import('../lib/oauth/http')
  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('must not be called') }) as any
  try {
    const inactive = await probeIdentity(account({ isActive: false }))
    assert.equal(inactive.identity, 'failed')
    assert.equal(inactive.reconnectRequired, true)
    const expired = await probeIdentity(account({ tokenExpiry: new Date(Date.now() - 1000) }))
    assert.equal(expired.identity, 'failed')
    assert.equal(expired.tokenExpired, true)
    assert.equal(calls, 0)
  } finally {
    http.defaults.adapter = original
  }
})

test('diagnostics sanitize provider failures (no body, header or token)', async () => {
  const { http } = await import('../lib/oauth/http')
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => {
    const err: any = new Error('Request failed with status code 401')
    err.response = { status: 401, data: { access_token: 'LEAKED-SECRET' }, headers: { authorization: 'Bearer LEAKED' } }
    throw err
  }) as any
  try {
    const result = await probeIdentity(account())
    const serialized = JSON.stringify(result)
    assert.equal(result.identity, 'failed')
    assert.equal(result.reconnectRequired, true, 'auth failure requires reconnect')
    assert.match(String(result.error), /HTTP 401/)
    assert.ok(!serialized.includes('LEAKED'), 'no provider body or token may leak')
    assert.ok(!serialized.includes('enc:v1'), 'no ciphertext may leak')
  } finally {
    http.defaults.adapter = original
  }
})

test('baseHealth reports capabilities and expiry without provider calls', () => {
  const h = baseHealth(account({ platform: 'LINKEDIN', tokenExpiry: null }))
  assert.equal(h.publishingCapability, 'implemented')
  assert.equal(h.tokenExpired, false)
  const t = baseHealth(account({ platform: 'THREADS' }))
  assert.equal(t.publishingCapability, 'implemented')
  const u = baseHealth(account({ platform: 'MASTODON' }))
  assert.equal(u.publishingCapability, 'unsupported')
})

test('LinkedIn Page health uses supported organization admin API, not /v2/userinfo', async () => {
  const { http } = await import('../lib/oauth/http')
  const original = http.defaults.adapter
  const calls: string[] = []
  http.defaults.adapter = (async (config: any) => {
    calls.push(String(config.url))
    if (String(config.url).includes('/rest/organizationAcls')) {
      return { data: { elements: [{ organization: 'urn:li:organization:13250249', role: 'ADMINISTRATOR', state: 'APPROVED' }] }, status: 200, headers: {}, config }
    }
    if (String(config.url).includes('/rest/organizations/13250249')) {
      return { data: { localizedName: '9cv9 | Vietnam Number One Career Platform' }, status: 200, headers: {}, config }
    }
    throw new Error(`unexpected URL ${config.url}`)
  }) as any
  try {
    const result = await probeIdentity(account({
      platform: 'LINKEDIN', accountType: 'PAGE', externalId: '13250249', accessToken: 'enc:v1:invalid', tokenExpiry: null,
    }))
    assert.equal(result.identity, 'confirmed')
    assert.equal(result.identityDetail, '9cv9 | Vietnam Number One Career Platform')
    assert.ok(calls.every(url => !url.includes('/v2/userinfo')))
    assert.ok(calls.some(url => url.includes('/rest/organizationAcls')))
  } finally { http.defaults.adapter = original }
})
