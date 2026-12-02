import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

// /api/metrics must not be publicly readable, and must stay usable for real
// scrapers (bearer token, or an IP allowlist for agents that cannot set headers).
process.env.TRUST_PROXY = 'true'

function req(headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/metrics', { headers })
}

beforeEach(() => {
  delete process.env.METRICS_TOKEN
  delete process.env.METRICS_ALLOW_IPS
})

test('metrics is hidden (404) when neither token nor allowlist is configured', async () => {
  const { GET } = await import('../app/api/metrics/route')
  const res = await GET(req())
  assert.equal(res.status, 404)
})

test('metrics requires the bearer token when configured', async () => {
  process.env.METRICS_TOKEN = 'metrics-secret'
  const { GET } = await import('../app/api/metrics/route')

  assert.equal((await GET(req())).status, 401)
  assert.equal((await GET(req({ authorization: 'Bearer wrong' }))).status, 401)
  assert.equal((await GET(req({ authorization: 'metrics-secret' }))).status, 401, 'bare secret not accepted')

  const ok = await GET(req({ authorization: 'Bearer metrics-secret' }))
  assert.equal(ok.status, 200)
  assert.match(String(ok.headers.get('content-type')), /text\/plain/)
  const body = await ok.text()
  assert.match(body, /postify_/, 'exposes prometheus metrics to the authorised caller')
})

test('metrics allows scrapers from an explicit IP allowlist', async () => {
  process.env.METRICS_ALLOW_IPS = '203.0.113.7, 198.51.100.9'
  const { GET } = await import('../app/api/metrics/route')

  assert.equal((await GET(req({ 'cf-connecting-ip': '192.0.2.1' }))).status, 401)
  assert.equal((await GET(req({ 'cf-connecting-ip': '203.0.113.7' }))).status, 200)
})

test('metrics rejects an allowlisted header spoof when proxy trust is off', async () => {
  process.env.METRICS_ALLOW_IPS = '203.0.113.7'
  process.env.TRUST_PROXY = 'false'
  const { GET } = await import('../app/api/metrics/route')
  // With proxy trust disabled the client IP is "local", so the spoofed header
  // cannot unlock the endpoint.
  assert.equal((await GET(req({ 'cf-connecting-ip': '203.0.113.7' }))).status, 401)
  process.env.TRUST_PROXY = 'true'
})
