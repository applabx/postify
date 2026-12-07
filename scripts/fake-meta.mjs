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

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

function record(entry) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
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
  if (parts[0] !== 'v23.0') return reply(res, 404, { error: { message: 'Unknown version' } })
  const id = parts[1]
  const action = parts[2]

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
