// Local stand-in for LinkedIn's versioned REST Videos, Images and Posts APIs.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_LINKEDIN_PORT || 4370)
const LOG = process.env.FAKE_LINKEDIN_LOG || '/tmp/opencode/fake-linkedin.log'
writeFileSync(LOG, '')

let videoCounter = 0
let imageCounter = 0
let postCounter = 7000
const videos = new Map()
const posts = new Map()

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(
    typeof body === 'string' ? body : JSON.stringify(body),
  )
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function parseJson(raw) {
  try { return JSON.parse(raw.toString('utf8')) } catch { return {} }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const raw = await readBody(req)

  if (url.pathname === '/rest/images' && url.searchParams.get('action') === 'initializeUpload') {
    const body = parseJson(raw)
    const imageUrn = `urn:li:image:IMG-${++imageCounter}`
    record({ kind: 'init-image', owner: body.initializeUploadRequest?.owner, imageUrn })
    return reply(res, 200, { value: { uploadUrl: `http://127.0.0.1:${PORT}/upload/image-${imageCounter}`, image: imageUrn } })
  }

  if (url.pathname === '/rest/videos' && url.searchParams.get('action') === 'initializeUpload') {
    const body = parseJson(raw)
    const videoUrn = `urn:li:video:VID-${++videoCounter}`
    const size = Number(body.initializeUploadRequest?.fileSizeBytes) || 0
    const partSize = 4 * 1024 * 1024
    const count = Math.max(1, Math.ceil(size / partSize))
    const instructions = Array.from({ length: count }, (_, index) => ({
      uploadUrl: `http://127.0.0.1:${PORT}/upload/${videoUrn}/part-${index}`,
      firstByte: index * partSize,
      lastByte: Math.min(size - 1, (index + 1) * partSize - 1),
    }))
    videos.set(videoUrn, { checks: 0, uploaded: 0 })
    record({ kind: 'init-video', owner: body.initializeUploadRequest?.owner, videoUrn, size, parts: count })
    return reply(res, 200, {
      value: { uploadUrlsExpireAt: Date.now() + 3_600_000, video: videoUrn, uploadToken: `token-${videoUrn}`, uploadInstructions: instructions },
    })
  }

  if (url.pathname === '/rest/videos' && url.searchParams.get('action') === 'finalizeUpload') {
    const body = parseJson(raw)
    record({ kind: 'finalize', video: body.finalizeUploadRequest?.video, parts: body.finalizeUploadRequest?.uploadedPartIds })
    return reply(res, 201, {})
  }

  if (req.method === 'PUT' && url.pathname.startsWith('/upload/')) {
    const etag = `etag-${url.pathname.split('/').pop()}`
    record({ kind: 'upload', path: url.pathname, bytes: raw.length, range: req.headers['content-range'] })
    return reply(res, 201, {}, { etag: `"${etag}"` })
  }

  if (req.method === 'GET' && url.pathname.startsWith('/rest/videos/')) {
    const urn = decodeURIComponent(url.pathname.split('/').pop() || '')
    const video = videos.get(urn)
    if (!video) return reply(res, 404, { message: 'Video not found' })
    video.checks++
    const status = video.checks >= 2 ? 'AVAILABLE' : 'PROCESSING'
    record({ kind: 'status', videoUrn: urn, status })
    return reply(res, 200, { status, id: urn, duration: 4000 })
  }

  if (url.pathname === '/rest/posts' && req.method === 'POST') {
    const body = parseJson(raw)
    const urn = `urn:li:share:${++postCounter}`
    posts.set(urn, body)
    record({ kind: 'post', urn, body })
    return reply(res, 201, {}, { 'x-restli-id': urn })
  }

  return reply(res, 404, { message: 'Not found' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake linkedin listening on http://127.0.0.1:${PORT}`)
})
