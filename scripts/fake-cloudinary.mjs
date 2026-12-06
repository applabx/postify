// Local stand-in for Cloudinary's upload endpoint, used by the browser E2E run
// when the real Cloudinary credentials are not available. It speaks the same
// signed-upload contract the app expects (multipart fields + JSON response) and
// records every request so the test can assert what was sent.
import http from 'node:http'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const PORT = Number(process.env.FAKE_CLOUDINARY_PORT || 4310)
const LOG = process.env.FAKE_CLOUDINARY_LOG || '/tmp/opencode/fake-cloudinary.log'
const MEDIA_DIR = process.env.FAKE_CLOUDINARY_MEDIA_DIR || '/tmp/opencode/media-fixtures'
writeFileSync(LOG, '')
mkdirSync(MEDIA_DIR, { recursive: true })

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json' }).end('{"error":"method"}')
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const resource = url.pathname.endsWith('/video/upload') ? 'video' : url.pathname.endsWith('/image/upload') ? 'image' : null
  if (!resource) {
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"unknown resource"}')
    return
  }
  let form
  try {
    form = await new Request('http://127.0.0.1/upload', {
      method: 'POST',
      headers: { 'content-type': req.headers['content-type'] || '' },
      body,
    }).formData()
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"bad multipart"}')
    return
  }
  const file = form.get('file')
  const publicId = String(form.get('public_id') || '')
  if (!(file instanceof File) || !publicId) {
    res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"missing file/public_id"}')
    return
  }
  if (!String(form.get('signature') || '')) {
    res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"missing signature"}')
    return
  }

  const format = resource === 'video' ? 'mp4' : 'jpg'
  const cloud = url.pathname.split('/')[2]
  // Store the bytes so local fixture downloads can serve the managed asset.
  const bytes = Buffer.from(await file.arrayBuffer())
  writeFileSync(join(MEDIA_DIR, basename(`${publicId}.${format}`)), bytes)
  const payload = {
    secure_url: `https://res.cloudinary.com/${cloud}/${resource}/upload/v1712000000/${publicId}.${format}`,
    public_id: publicId,
    format,
    width: 640,
    height: 360,
    bytes: file.size,
    resource_type: resource,
    type: 'upload',
  }
  appendFileSync(LOG, JSON.stringify({
    resource,
    cloud,
    publicId,
    declaredType: file.type,
    fileName: file.name,
    bytes: file.size,
    apiKey: form.get('api_key'),
    timestamp: form.get('timestamp'),
    at: new Date().toISOString(),
  }) + '\n')
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake cloudinary listening on http://127.0.0.1:${PORT}`)
})
