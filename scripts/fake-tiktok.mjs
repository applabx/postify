// Local stand-in for TikTok Login Kit + Content Posting API (fixture only).
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_TIKTOK_PORT || 4360)
const LOG = process.env.FAKE_TIKTOK_LOG || '/tmp/opencode/fake-tiktok.log'
writeFileSync(LOG, '')

const ACCESS_TOKEN = 'act.fixture-tiktok-token'
const OPEN_ID = 'open-tiktok-1'
const USERNAME = 'postify_tt'
const PUBLISH_PRIVACY = ['PUBLIC_TO_EVERYONE', 'SELF_ONLY']

let counter = 0
const publishes = new Map()

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

function ok(data) {
  return { data, error: { code: 'ok', message: '' } }
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? raw : ''
}

function parseJson(raw) {
  try { return JSON.parse(raw) } catch { return {} }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)

  if (url.pathname === '/authorize') {
    const state = url.searchParams.get('state') || ''
    const redirectUri = url.searchParams.get('redirect_uri') || ''
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html><body style="font-family:sans-serif;max-width:520px;margin:40px auto">
      <h1>TikTok — fixture authorization</h1>
      <p>Scopes: ${url.searchParams.get('scope') || ''}</p>
      <p><a id="allow" href="/approve?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}">Allow</a>
      · <a id="deny" href="/approve?deny=1&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}">Deny</a></p>
    </body></html>`)
    return
  }
  if (url.pathname === '/approve') {
    const target = new URL(url.searchParams.get('redirect_uri') || '')
    target.searchParams.set('state', url.searchParams.get('state') || '')
    if (url.searchParams.get('deny') === '1') target.searchParams.set('error', 'access_denied')
    else target.searchParams.set('code', 'fixture-tiktok-code')
    res.writeHead(302, { location: target.toString() })
    res.end()
    return
  }

  if (url.pathname === '/v2/oauth/token/' && req.method === 'POST') {
    const form = new URLSearchParams(await readBody(req))
    record({ kind: 'token', grant: form.get('grant_type') })
    if (form.get('grant_type') === 'refresh_token') {
      return reply(res, 200, { access_token: `${ACCESS_TOKEN}-refreshed`, refresh_token: 'refresh-fixture', expires_in: 3600 })
    }
    return reply(res, 200, {
      access_token: ACCESS_TOKEN,
      refresh_token: 'refresh-fixture',
      expires_in: 3600,
      open_id: OPEN_ID,
      scope: 'user.info.basic,user.info.profile,video.upload,video.publish',
      token_type: 'Bearer',
    })
  }

  if (!url.pathname.startsWith('/v2/') && !url.pathname.startsWith('/upload/')) return reply(res, 404, ok({}))
  if (!url.pathname.startsWith('/upload/') && !String(req.headers.authorization || '').startsWith('Bearer ')) {
    return reply(res, 401, { error: { code: 'access_token_invalid', message: 'invalid token' } })
  }

  if (url.pathname.startsWith('/v2/user/info/')) {
    record({ kind: 'user-info' })
    return reply(res, 200, ok({
      user: { open_id: OPEN_ID, display_name: 'Postify Creator', username: USERNAME, avatar_url: `http://127.0.0.1:${PORT}/avatar.png` },
    }))
  }

  if (url.pathname === '/v2/post/publish/creator_info/query/' && req.method === 'POST') {
    record({ kind: 'creator-info' })
    return reply(res, 200, ok({
      creator_nickname: 'Postify Creator',
      creator_username: USERNAME,
      creator_avatar_url: `http://127.0.0.1:${PORT}/avatar.png`,
      privacy_level_options: PUBLISH_PRIVACY,
      comment_disabled: false,
      duet_disabled: true,
      stitch_disabled: false,
      max_video_post_duration_sec: 180,
    }))
  }

  if (url.pathname === '/v2/post/publish/video/init/' && req.method === 'POST') {
    const body = parseJson(await readBody(req))
    const title = String(body.post_info?.title || '')
    if (title.includes('#fail')) {
      record({ kind: 'direct-init-rejected', title })
      return reply(res, 200, { error: { code: 'spam_risk_too_many_posts', message: 'too many posts' } })
    }
    const privacy = String(body.post_info?.privacy_level || '')
    if (!PUBLISH_PRIVACY.includes(privacy)) {
      return reply(res, 200, { error: { code: 'invalid_params', message: 'privacy_level invalid' } })
    }
    const publishId = `v_pub_direct_${++counter}`
    publishes.set(publishId, { mode: 'direct', checks: 0, uploaded: 0, title, postInfo: body.post_info, sourceInfo: body.source_info })
    record({ kind: 'direct-init', publishId, title, privacy, postInfo: body.post_info, sourceInfo: body.source_info })
    return reply(res, 200, ok({ publish_id: publishId, upload_url: `http://127.0.0.1:${PORT}/upload/${publishId}` }))
  }

  if (url.pathname === '/v2/post/publish/inbox/video/init/' && req.method === 'POST') {
    const body = parseJson(await readBody(req))
    const publishId = `v_pub_inbox_${++counter}`
    publishes.set(publishId, { mode: 'inbox', checks: 0, uploaded: 0, sourceInfo: body.source_info })
    record({ kind: 'inbox-init', publishId, sourceInfo: body.source_info })
    return reply(res, 200, ok({ publish_id: publishId, upload_url: `http://127.0.0.1:${PORT}/upload/${publishId}` }))
  }

  if (url.pathname.startsWith('/upload/') && req.method === 'PUT') {
    const publishId = url.pathname.split('/').pop()
    const publish = publishes.get(publishId)
    if (!publish) return reply(res, 404, {})
    const raw = Buffer.from(await readBody(req))
    const range = String(req.headers['content-range'] || '')
    const match = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)
    const offset = match ? Number(match[1]) : 0
    const bytes = match ? Number(match[2]) - offset + 1 : raw.length
    publish.uploadAttempts = (publish.uploadAttempts || 0) + 1
    record({ kind: 'upload', publishId, range, bytes, attempt: publish.uploadAttempts })
    if (publish.uploadAttempts === 1) {
      publish.uploaded = Math.floor((match ? Number(match[3]) : raw.length) / 2)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'internal_error', message: 'interrupted' } }))
      return
    }
    publish.uploaded = match ? Number(match[3]) : raw.length
    res.writeHead(206, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }

  if (url.pathname === '/v2/post/publish/status/fetch/' && req.method === 'POST') {
    const body = parseJson(await readBody(req))
    const publishId = String(body.publish_id || '')
    const publish = publishes.get(publishId)
    if (!publish) return reply(res, 200, { error: { code: 'invalid_params', message: 'unknown publish id' } })
    publish.checks++
    record({ kind: 'status', publishId, mode: publish.mode, checks: publish.checks })
    if (publish.mode === 'inbox') return reply(res, 200, ok({ status: 'SEND_TO_USER_INBOX', uploaded_bytes: publish.uploaded }))
    if (publish.checks < 2) return reply(res, 200, ok({ status: 'PROCESSING_UPLOAD', uploaded_bytes: publish.uploaded }))
    return reply(res, 200, ok({
      status: 'PUBLISH_COMPLETE',
      uploaded_bytes: publish.uploaded,
      publically_available_post_id: ['7351234567890123456'],
    }))
  }

  return reply(res, 404, ok({}))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake tiktok listening on http://127.0.0.1:${PORT}`)
})
