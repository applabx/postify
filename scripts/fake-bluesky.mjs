// Local stand-in for the official Bluesky PDS + video service endpoints.
// Used by the browser acceptance run when no real Bluesky account is available.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_BLUESKY_PORT || 4390)
const LOG = process.env.FAKE_BLUESKY_LOG || '/tmp/opencode/fake-bluesky.log'
const DID = process.env.FAKE_BLUESKY_DID || 'did:plc:postifytest'
const HANDLE = process.env.FAKE_BLUESKY_HANDLE || 'postify.bsky.social'
const NAME = process.env.FAKE_BLUESKY_NAME || 'Postify Bluesky'
const CAN_UPLOAD = process.env.FAKE_BLUESKY_CAN_UPLOAD !== 'false'
const EMAIL_CONFIRMED = process.env.FAKE_BLUESKY_EMAIL_CONFIRMED !== 'false'

writeFileSync(LOG, '')

let recordCounter = 0
let jobCounter = 0
const jobs = new Map()

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

async function readRaw(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function readJson(req) {
  const raw = (await readRaw(req)).toString('utf8')
  if (!raw) return {}
  try { return JSON.parse(raw) } catch { return Object.fromEntries(new URLSearchParams(raw)) }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const path = url.pathname

  // ─── PDS session ────────────────────────────────────────────────────────
  if (path === '/xrpc/com.atproto.server.createSession' && req.method === 'POST') {
    const body = await readJson(req)
    record({ kind: 'createSession', identifier: body.identifier })
    if (!body.identifier || !body.password) {
      return reply(res, 401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' })
    }
    return reply(res, 200, {
      did: DID,
      handle: HANDLE,
      displayName: NAME,
      accessJwt: `fixture-access-${Date.now()}`,
      refreshJwt: `fixture-refresh-${Date.now()}`,
    })
  }

  if (path === '/xrpc/com.atproto.server.refreshSession' && req.method === 'POST') {
    record({ kind: 'refreshSession' })
    return reply(res, 200, {
      did: DID,
      handle: HANDLE,
      accessJwt: `fixture-access-${Date.now()}`,
      refreshJwt: `fixture-refresh-${Date.now()}`,
    })
  }

  if (path === '/xrpc/com.atproto.server.getSession' && req.method === 'GET') {
    record({ kind: 'getSession', auth: Boolean(req.headers.authorization) })
    return reply(res, 200, {
      did: DID,
      handle: HANDLE,
      email: 'fixture@example.test',
      emailConfirmed: EMAIL_CONFIRMED,
      active: true,
      didDoc: { service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: `http://127.0.0.1:${PORT}` }] },
    })
  }

  if (path === '/xrpc/com.atproto.server.getServiceAuth' && req.method === 'GET') {
    record({
      kind: 'serviceAuth',
      aud: url.searchParams.get('aud'),
      lxm: url.searchParams.get('lxm'),
      exp: url.searchParams.get('exp'),
    })
    return reply(res, 200, { token: `fixture-service-${url.searchParams.get('lxm')}` })
  }

  // ─── Video service ──────────────────────────────────────────────────────
  if (path === '/xrpc/app.bsky.video.getUploadLimits' && req.method === 'GET') {
    record({ kind: 'limits', auth: Boolean(req.headers.authorization) })
    return reply(res, 200, {
      canUpload: CAN_UPLOAD,
      remainingDailyVideos: CAN_UPLOAD ? 100 : 0,
      remainingDailyBytes: CAN_UPLOAD ? 40_000_000_000 : 0,
      message: CAN_UPLOAD ? 'User can upload' : 'Daily video limit reached',
    })
  }

  if (path === '/xrpc/app.bsky.video.uploadVideo' && req.method === 'POST') {
    const body = await readRaw(req)
    const jobId = `job-${++jobCounter}`
    jobs.set(jobId, { checks: 0, bytes: body.length, did: url.searchParams.get('did'), name: url.searchParams.get('name') })
    record({
      kind: 'uploadVideo',
      jobId,
      did: url.searchParams.get('did'),
      name: url.searchParams.get('name'),
      bytes: body.length,
      contentType: req.headers['content-type'],
      auth: Boolean(req.headers.authorization),
    })
    return reply(res, 200, {
      jobStatus: { jobId, did: DID, state: 'JOB_STATE_ENCODING', progress: 0 },
    })
  }

  if (path === '/xrpc/app.bsky.video.getJobStatus' && req.method === 'GET') {
    const jobId = url.searchParams.get('jobId') || ''
    const job = jobs.get(jobId)
    if (!job) return reply(res, 404, { error: 'NotFound', message: 'job not found' })
    job.checks++
    const complete = job.checks >= 1
    record({ kind: 'jobStatus', jobId, check: job.checks, state: complete ? 'JOB_STATE_COMPLETED' : 'JOB_STATE_ENCODING' })
    if (!complete) {
      return reply(res, 200, { jobStatus: { jobId, did: DID, state: 'JOB_STATE_ENCODING', progress: 50 } })
    }
    const blob = { $type: 'blob', ref: { $link: `bafkreivid${jobId}` }, mimeType: 'video/mp4', size: job.bytes }
    return reply(res, 200, { jobStatus: { jobId, did: DID, state: 'JOB_STATE_COMPLETED', progress: 100, blob } })
  }

  // ─── Repository ─────────────────────────────────────────────────────────
  if (path === '/xrpc/com.atproto.repo.uploadBlob' && req.method === 'POST') {
    const body = await readRaw(req)
    record({ kind: 'uploadBlob', bytes: body.length, contentType: req.headers['content-type'] })
    return reply(res, 200, {
      blob: { $type: 'blob', ref: { $link: `bafkreiimage${body.length}` }, mimeType: req.headers['content-type'] || 'image/jpeg', size: body.length },
    })
  }

  if (path === '/xrpc/com.atproto.repo.createRecord' && req.method === 'POST') {
    const body = await readJson(req)
    const rkey = `3jz${String(++recordCounter).padStart(6, '0')}`
    const uri = `at://${DID}/app.bsky.feed.post/${rkey}`
    record({ kind: 'createRecord', uri, cid: `bafyreicid${recordCounter}`, record: body.record, repo: body.repo })
    return reply(res, 200, { uri, cid: `bafyreicid${recordCounter}` })
  }

  return reply(res, 404, { error: 'NotFound', message: `Unknown endpoint ${path}` })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake bluesky api on http://127.0.0.1:${PORT}`)
})
