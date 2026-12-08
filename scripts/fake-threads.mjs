// Local stand-in for the official Threads API (OAuth + publishing).
// Used by the browser acceptance run when no real Threads app is available.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_THREADS_PORT || 4380)
const LOG = process.env.FAKE_THREADS_LOG || '/tmp/opencode/fake-threads.log'
const USER_ID = process.env.FAKE_THREADS_USER_ID || '17841400000000001'
const USERNAME = process.env.FAKE_THREADS_USERNAME || 'postify'
const NAME = process.env.FAKE_THREADS_NAME || 'Postify Threads'

writeFileSync(LOG, '')

let containerCounter = 0
let mediaCounter = 0
const containers = new Map()
const publications = new Map()

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

async function readRaw(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function readBody(req) {
  const raw = await readRaw(req)
  if (!raw) return {}
  const type = String(req.headers['content-type'] || '')
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw))
  }
  try {
    return JSON.parse(raw)
  } catch {
    return Object.fromEntries(new URLSearchParams(raw))
  }
}

function finishAfter(text) {
  if (/#error\b/i.test(text)) return -1
  if (/#processing\b/i.test(text)) return 2
  return 0
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)

  // ─── OAuth ──────────────────────────────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/oauth/authorize') {
    const state = url.searchParams.get('state') || ''
    const redirectUri = url.searchParams.get('redirect_uri') || ''
    const scopes = url.searchParams.get('scope') || ''
    record({ kind: 'authorize', clientId: url.searchParams.get('client_id'), redirectUri, scopes, state: Boolean(state) })
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html><body style="font-family:sans-serif;max-width:520px;margin:40px auto">
      <h1>Threads - fixture authorization</h1>
      <p>Scopes: ${scopes}</p>
      <p><a id="allow" href="/approve?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}">Allow</a>
      · <a id="deny" href="/approve?deny=1&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}">Deny</a></p>
    </body></html>`)
    return
  }

  if (req.method === 'GET' && url.pathname === '/approve') {
    const target = new URL(url.searchParams.get('redirect_uri') || '')
    target.searchParams.set('state', url.searchParams.get('state') || '')
    if (url.searchParams.get('deny') === '1') target.searchParams.set('error', 'access_denied')
    else target.searchParams.set('code', 'fixture-threads-code')
    res.writeHead(302, { location: target.toString() })
    res.end()
    return
  }

  if (req.method === 'POST' && url.pathname === '/oauth/access_token') {
    const body = await readBody(req)
    record({ kind: 'oauth-token', grant: body.grant_type, clientId: body.client_id })
    if (body.grant_type !== 'authorization_code' || body.code !== 'fixture-threads-code') {
      return reply(res, 400, { error: { message: 'Invalid authorization code', type: 'OAuthException', code: 100 } })
    }
    return reply(res, 200, { access_token: 'fixture-threads-short', user_id: USER_ID })
  }

  if (req.method === 'GET' && url.pathname === '/access_token') {
    record({ kind: 'exchange-long-lived', grant: url.searchParams.get('grant_type') })
    if (url.searchParams.get('grant_type') !== 'th_exchange_token') {
      return reply(res, 400, { error: { message: 'Invalid grant type', type: 'OAuthException', code: 100 } })
    }
    return reply(res, 200, { access_token: 'fixture-threads-long', token_type: 'bearer', expires_in: 5_184_000 })
  }

  if (req.method === 'GET' && url.pathname === '/refresh_access_token') {
    record({ kind: 'refresh', grant: url.searchParams.get('grant_type') })
    return reply(res, 200, { access_token: 'fixture-threads-refreshed', token_type: 'bearer', expires_in: 5_184_000 })
  }

  // ─── Graph resources ────────────────────────────────────────────────────
  if (!url.pathname.startsWith('/v1.0/')) return reply(res, 404, { error: { message: 'Unknown endpoint', code: 803 } })
  const parts = url.pathname.split('/').filter(Boolean) // v1.0 / id / action
  const id = parts[1]
  const action = parts[2]

  if (req.method === 'GET' && id === 'me') {
    record({ kind: 'me', fields: url.searchParams.get('fields') })
    return reply(res, 200, {
      id: USER_ID,
      username: USERNAME,
      name: NAME,
      threads_profile_picture_url: `http://127.0.0.1:${PORT}/avatar.jpg`,
    })
  }

  if (req.method === 'POST' && id === USER_ID && action === 'threads') {
    const body = await readBody(req)
    const containerId = String(1789000000000000 + (++containerCounter))
    const text = String(body.text || '')
    const isChild = body.is_carousel_item === true || body.is_carousel_item === 'true'
    const mediaType = String(body.media_type || '')
    const entry = {
      containerId,
      mediaType,
      text,
      isCarouselItem: isChild,
      children: typeof body.children === 'string' ? body.children : Array.isArray(body.children) ? body.children.join(',') : '',
      imageUrl: body.image_url || null,
      videoUrl: body.video_url || null,
      replyControl: body.reply_control || null,
      topicTag: body.topic_tag || null,
      checks: 0,
      finishAfter: finishAfter(text),
    }
    containers.set(containerId, entry)
    record({ kind: 'container', ...entry })
    return reply(res, 200, { id: containerId })
  }

  if (req.method === 'POST' && id === USER_ID && action === 'threads_publish') {
    const body = await readBody(req)
    const containerId = String(body.creation_id || '')
    if (!containers.has(containerId)) {
      return reply(res, 400, { error: { message: 'Invalid creation_id', type: 'GraphMethodException', code: 100 } })
    }
    const mediaId = String(1790000000000000 + (++mediaCounter))
    publications.set(mediaId, containerId)
    record({ kind: 'publish', containerId, mediaId })
    return reply(res, 200, { id: mediaId })
  }

  if (req.method === 'GET' && containers.has(id)) {
    const container = containers.get(id)
    if (url.searchParams.get('fields') === 'permalink') {
      const permalink = `https://www.threads.net/@${USERNAME}/post/${id}`
      record({ kind: 'permalink', mediaId: id, permalink })
      return reply(res, 200, { permalink })
    }
    container.checks++
    const status = container.finishAfter < 0
      ? 'ERROR'
      : container.checks > container.finishAfter ? 'FINISHED' : 'IN_PROGRESS'
    record({ kind: 'status', containerId: id, status, check: container.checks, errorMessage: status === 'ERROR' ? 'fixture processing failure' : null })
    return reply(res, 200, status === 'ERROR'
      ? { status, error_message: 'fixture processing failure' }
      : { status })
  }

  if (req.method === 'GET' && publications.has(id)) {
    const mediaId = id
    const permalink = `https://www.threads.net/@${USERNAME}/post/${mediaId}`
    record({ kind: 'permalink', mediaId, permalink })
    return reply(res, 200, { permalink })
  }

  return reply(res, 404, { error: { message: 'Unknown resource', code: 803 } })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake threads api on http://127.0.0.1:${PORT}`)
})
