// Local stand-in for Google OAuth + the YouTube Data API v3, used by the
// browser acceptance run when no real Google project is available.
// Implements consent, token exchange/refresh, channel/category/playlist reads,
// resumable uploads (including one forced 308 resume), status, thumbnail and
// playlist insertion.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_YOUTUBE_PORT || 4340)
const LOG = process.env.FAKE_YOUTUBE_LOG || '/tmp/opencode/fake-youtube.log'
writeFileSync(LOG, '')

const ACCESS_TOKEN = 'fixture-access-token'
let accessToken = ACCESS_TOKEN
const REFRESH_TOKEN = 'fixture-refresh-token'
const CHANNEL_ID = 'UCfixture0000000000000000'
const SECOND_CHANNEL_ID = 'UCfixture2222222222222222'

let sessionCounter = 0
let videoCounter = 0
const sessions = new Map()
const videos = new Map()

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(
    typeof body === 'string' ? body : JSON.stringify(body),
  )
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

function authorized(req) {
  // Fixture: accept any Bearer token so seeded accounts survive token refresh.
  return String(req.headers.authorization || '').startsWith('Bearer ')
}

function quotaError(res) {
  return reply(res, 403, { error: { code: 403, message: 'The request cannot be completed because you have exceeded your quota.', errors: [{ reason: 'quotaExceeded' }] } })
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '')
  return Object.fromEntries(header.split(';').map(part => part.trim().split('=')).filter(pair => pair.length === 2))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)

  // ─── OAuth consent ────────────────────────────────────────────────────────
  if (url.pathname === '/o/oauth2/v2/auth') {
    const state = url.searchParams.get('state') || ''
    const redirectUri = url.searchParams.get('redirect_uri') || ''
    const scopes = url.searchParams.get('scope') || ''
    const hasYoutubeAccount = parseCookies(req).yt_second === '1'
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html><body style="font-family:sans-serif;max-width:520px;margin:40px auto">
      <h1>Google — fixture consent</h1>
      <p>Postify is requesting access to your YouTube account.</p>
      <p><small>Scopes: ${scopes.replace(/ /g, ', ')}</small></p>
      <p><small>Redirect: ${redirectUri}</small></p>
      <p><a id="allow" href="/o/oauth2/approve?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&account=${hasYoutubeAccount ? 'second' : 'first'}">Allow</a>
         · <a id="deny" href="/o/oauth2/approve?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&deny=1">Deny</a>
         · <a id="allow-second" href="/o/oauth2/approve?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&account=second">Allow (brand account)</a></p>
    </body></html>`)
    return
  }
  if (url.pathname === '/o/oauth2/approve') {
    const redirectUri = url.searchParams.get('redirect_uri') || ''
    const target = new URL(redirectUri)
    target.searchParams.set('state', url.searchParams.get('state') || '')
    if (url.searchParams.get('deny') === '1') target.searchParams.set('error', 'access_denied')
    else target.searchParams.set('code', 'fixture-code')
    if (url.searchParams.get('account') === 'second') {
      res.writeHead(302, { location: target.toString(), 'set-cookie': 'yt_second=1; Path=/; Max-Age=600' })
      res.end()
      return
    }
    res.writeHead(302, { location: target.toString() })
    res.end()
    return
  }

  // ─── Token endpoint ───────────────────────────────────────────────────────
  if (url.pathname === '/token' && req.method === 'POST') {
    const body = new URLSearchParams((await readBody(req)).toString())
    const grant = body.get('grant_type')
    record({ kind: 'token', grant })
    if (grant === 'refresh_token') {
      if (body.get('refresh_token') !== REFRESH_TOKEN) return reply(res, 400, { error: 'invalid_grant' })
      accessToken = `fixture-access-${Date.now()}`
      return reply(res, 200, { access_token: accessToken, expires_in: 3600, token_type: 'Bearer' })
    }
    return reply(res, 200, {
      access_token: accessToken,
      refresh_token: REFRESH_TOKEN,
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl',
    })
  }

  if (!url.pathname.startsWith('/youtube/v3/') && !url.pathname.startsWith('/upload/')) {
    return reply(res, 404, { error: { message: 'Not found' } })
  }
  // Resumable session URIs are pre-authorized by Google; the client does not
  // send the Bearer token on the byte PUTs.
  const isSessionPut = url.pathname.startsWith('/upload/session/')
  if (!isSessionPut && !authorized(req)) {
    return reply(res, 401, { error: { code: 401, message: 'Invalid Credentials' } })
  }

  // ─── Reads ────────────────────────────────────────────────────────────────
  if (url.pathname === '/youtube/v3/channels' && req.method === 'GET') {
    return reply(res, 200, {
      items: [
        {
          id: CHANNEL_ID,
          snippet: { title: 'Postify YouTube', customUrl: '@postify_yt', country: 'US', thumbnails: { high: { url: `http://127.0.0.1:${PORT}/avatar.png` } } },
        },
        {
          id: SECOND_CHANNEL_ID,
          snippet: { title: 'Second YouTube', customUrl: '@second_yt', country: 'US', thumbnails: { default: { url: `http://127.0.0.1:${PORT}/avatar2.png` } } },
        },
      ],
    })
  }
  if (url.pathname === '/youtube/v3/videoCategories') {
    return reply(res, 200, {
      items: [
        { id: '22', snippet: { title: 'People & Blogs', assignable: true } },
        { id: '27', snippet: { title: 'Education', assignable: true } },
      ],
    })
  }
  if (url.pathname === '/youtube/v3/playlists') {
    return reply(res, 200, { items: [{ id: 'PLfixture123456', snippet: { title: 'Uploads' }, contentDetails: { itemCount: 3 } }] })
  }
  if (url.pathname === '/youtube/v3/videos' && req.method === 'GET') {
    const id = url.searchParams.get('id') || ''
    const video = videos.get(id)
    if (!video) return reply(res, 404, { error: { code: 404, message: 'Video not found' } })
    const processing = String(video.title || '').includes('#processing')
    return reply(res, 200, {
      items: [{
        id,
        snippet: { title: video.title },
        status: { privacyStatus: video.privacy, uploadStatus: 'uploaded' },
        processingDetails: { processingStatus: processing ? 'processing' : 'succeeded' },
      }],
    })
  }

  // ─── Resumable upload ─────────────────────────────────────────────────────
  if (url.pathname === '/upload/youtube/v3/videos' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
    if (String(body.snippet?.title || '').includes('#quota')) return quotaError(res)
    if (String(body.snippet?.title || '').includes('#broken')) {
      return reply(res, 400, { error: { code: 400, message: 'Invalid video metadata', errors: [{ reason: 'invalidTitle' }] } })
    }
    const sessionId = `s${++sessionCounter}`
    sessions.set(sessionId, { metadata: body, bytes: 0, firstPut: true, total: Number(req.headers['x-upload-content-length']) || 0 })
    record({ kind: 'upload-init', sessionId, snippet: body.snippet, status: body.status })
    return reply(res, 200, '', { location: `http://127.0.0.1:${PORT}/upload/session/${sessionId}` })
  }
  if (url.pathname.startsWith('/upload/session/') && req.method === 'PUT') {
    const sessionId = url.pathname.split('/').pop()
    const session = sessions.get(sessionId)
    if (!session) return reply(res, 404, { error: { message: 'Unknown session' } })
    const bytes = await readBody(req)
    const range = String(req.headers['content-range'] || '')
    if (range.startsWith('bytes */')) {
      return reply(res, 308, '', session.bytes > 0 ? { range: `bytes=0-${session.bytes - 1}` } : {})
    }
    record({ kind: 'upload-put', sessionId, range, bytes: bytes.length })
    // Force one resumable resume on the first PUT.
    if (session.firstPut && session.total > 1) {
      session.firstPut = false
      const half = Math.floor(session.total / 2)
      session.bytes = half
      return reply(res, 308, '', { range: `bytes=0-${half - 1}` })
    }
    session.bytes += bytes.length
    if (session.bytes < session.total) {
      return reply(res, 308, '', { range: `bytes=0-${session.bytes - 1}` })
    }
    const id = `V${String(++videoCounter).padStart(10, '0')}`
    videos.set(id, {
      title: session.metadata.snippet?.title || '',
      privacy: session.metadata.status?.privacyStatus || 'private',
    })
    record({ kind: 'upload-complete', sessionId, id, privacy: videos.get(id).privacy, bytes: session.bytes })
    return reply(res, 200, { id, status: { privacyStatus: videos.get(id).privacy, uploadStatus: 'uploaded' } })
  }

  if (url.pathname === '/upload/youtube/v3/thumbnails/set' && req.method === 'POST') {
    const videoId = url.searchParams.get('videoId') || ''
    const bytes = await readBody(req)
    record({ kind: 'thumbnail', videoId, bytes: bytes.length })
    return reply(res, 200, {})
  }
  if (url.pathname === '/youtube/v3/playlistItems' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
    record({ kind: 'playlist-item', playlistId: body.snippet?.playlistId, videoId: body.snippet?.resourceId?.videoId })
    return reply(res, 200, { id: 'PLItem1' })
  }

  return reply(res, 404, { error: { message: 'Not found' } })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake youtube listening on http://127.0.0.1:${PORT}`)
})
