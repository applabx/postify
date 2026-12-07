// Local stand-in for the Instagram Graph API endpoints Postify uses for Reels.
// Used by the browser acceptance run when no real Meta app is available.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_META_PORT || 4350)
const LOG = process.env.FAKE_META_LOG || '/tmp/opencode/fake-meta.log'
writeFileSync(LOG, '')

let counter = 0
const containers = new Map()
const media = new Map()
let reelCounter = 0
const reels = new Map()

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

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const parts = url.pathname.split('/').filter(Boolean) // v23.0 / id / media
  if (parts[0] !== 'v23.0' && !url.pathname.startsWith('/video-upload/')) {
    return reply(res, 404, { error: { message: 'Unknown version' } })
  }
  const id = parts[1]
  const action = parts[2]

  // ─── Facebook Reels ─────────────────────────────────────────────────────
  if (req.method === 'POST' && action === 'video_reels') {
    const phase = url.searchParams.get('upload_phase')
    if (phase === 'start') {
      const videoId = String(17900000000000000 + (++reelCounter))
      const uploadUrl = `http://127.0.0.1:${PORT}/video-upload/${videoId}`
      reels.set(videoId, { received: 0, total: 0, uploadAttempts: 0, finished: false, checks: 0, description: '', marker: 'ok' })
      record({ kind: 'fb-reel-start', videoId, uploadUrl })
      return reply(res, 200, { video_id: videoId, upload_url: uploadUrl })
    }
    if (phase === 'finish') {
      const videoId = url.searchParams.get('video_id')
      const reel = reels.get(videoId)
      if (!reel) return reply(res, 404, { error: { message: 'Unknown video' } })
      reel.finished = true
      reel.description = url.searchParams.get('description') || ''
      reel.marker = reel.description.includes('#processing') ? 'processing'
        : reel.description.includes('#fail') ? 'fail' : 'ok'
      reel.videoState = url.searchParams.get('video_state')
      record({ kind: 'fb-reel-finish', videoId, videoState: reel.videoState, description: reel.description })
      return reply(res, 200, { success: true })
    }
    return reply(res, 400, { error: { message: 'Unknown upload phase' } })
  }

  if (req.method === 'POST' && url.pathname.startsWith('/video-upload/')) {
    const videoId = url.pathname.split('/').pop()
    const reel = reels.get(videoId)
    if (!reel) return reply(res, 404, { error: { message: 'Unknown video' } })
    const offset = Number(req.headers.offset) || 0
    const size = Number(req.headers.file_size) || 0
    const body = await readRaw(req)
    reel.total = size
    reel.uploadAttempts++
    record({ kind: 'fb-reel-upload', videoId, offset, fileSize: size, bytes: body.length, attempt: reel.uploadAttempts })
    if (reel.uploadAttempts === 1) {
      // Simulate an interrupted first transfer; status reports bytes_transferred.
      reel.received = Math.floor(size / 2)
      return reply(res, 500, { debug_info: { retriable: true, type: 'TransientError', message: 'upload interrupted' } })
    }
    if (offset !== reel.received) {
      return reply(res, 400, { error: { message: `Invalid offset ${offset}, expected ${reel.received}` } })
    }
    reel.received = size
    return reply(res, 200, { success: true })
  }

  if (req.method === 'POST' && (action === 'feed' || action === 'photos' || action === 'videos')) {
    const body = await readBody(req)
    record({ kind: 'fb-native', action, caption: body.message || body.caption, hasFileUrl: Boolean(body.file_url) })
    return reply(res, 200, { id: `${action}_${++counter}` })
  }

  if (req.method === 'POST' && action === 'media') {
    const body = await readBody(req)
    const kind = body.media_type === 'REELS' ? 'reel'
      : body.media_type === 'CAROUSEL' ? 'carousel'
        : body.is_carousel_item ? 'child'
          : 'image'
    const containerId = `${kind}-${++counter}`
    const caption = String(body.caption || '')
    containers.set(containerId, {
      kind,
      caption,
      statusChecks: 0,
      marker: caption.includes('#processing') ? 'processing' : caption.includes('#fail') ? 'fail' : 'ok',
      children: body.children,
    })
    record({ kind: 'container', containerId, mediaType: body.media_type || 'IMAGE', caption, shareToFeed: body.share_to_feed, coverUrl: body.cover_url, isCarouselItem: Boolean(body.is_carousel_item), children: body.children })
    return reply(res, 200, { id: containerId })
  }

  if (req.method === 'GET' && parts.length === 2 && url.searchParams.get('fields') === 'status') {
    const reel = reels.get(id)
    if (!reel) return reply(res, 404, { error: { message: 'Video not found' } })
    reel.checks++
    const base = {
      video_status: 'processing',
      uploading_phase: { status: reel.received >= reel.total && reel.total > 0 ? 'complete' : 'in_progress', bytes_transfered: reel.received },
      processing_phase: { status: 'not_started' },
      publishing_phase: { status: 'not_started' },
    }
    if (reel.marker === 'processing') {
      return reply(res, 200, { status: base })
    }
    if (reel.marker === 'fail') {
      return reply(res, 200, { status: { ...base, processing_phase: { status: 'not_started', error: { message: 'Resolution too low. Video must have a minimum resolution of 540p.' } } } })
    }
    if (reel.finished && reel.checks >= 2) {
      return reply(res, 200, { status: { video_status: 'ready', uploading_phase: { status: 'complete' }, processing_phase: { status: 'complete' }, publishing_phase: { status: 'complete' } } })
    }
    return reply(res, 200, { status: { ...base, processing_phase: { status: 'in_progress' } } })
  }

  if (req.method === 'GET' && parts.length === 2 && url.searchParams.get('fields') === 'permalink') {
    const item = media.get(id)
    if (!item) return reply(res, 404, { error: { message: 'Media not found' } })
    return reply(res, 200, { permalink: `https://www.instagram.com/reel/${item.code}/` })
  }

  if (req.method === 'GET' && parts.length === 2) {
    const container = containers.get(id)
    if (!container) return reply(res, 404, { error: { message: 'Container not found' } })
    container.statusChecks++
    let status = 'IN_PROGRESS'
    if (container.marker === 'processing') status = 'IN_PROGRESS'
    else if (container.marker === 'fail') status = 'ERROR'
    else if (container.statusChecks >= 2) status = 'FINISHED'
    record({ kind: 'status', containerId: id, status })
    return reply(res, 200, { status_code: status })
  }

  if (req.method === 'POST' && action === 'media_publish') {
    const body = await readBody(req)
    // Real Instagram media ids are numeric; the app uses that shape for links.
    const mediaId = String(17890000000000000 + counter++)
    const container = containers.get(body.creation_id)
    media.set(mediaId, { containerId: body.creation_id, code: `Reel${String(counter).padStart(7, 'A')}` })
    record({ kind: 'publish', mediaId, containerId: body.creation_id, containerKind: container?.kind })
    return reply(res, 200, { id: mediaId })
  }

  return reply(res, 404, { error: { message: 'Not found' } })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake meta listening on http://127.0.0.1:${PORT}`)
})
