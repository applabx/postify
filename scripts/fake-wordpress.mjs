// Local stand-in for a self-hosted WordPress REST API, used by the browser
// acceptance run when no real site/Application Password is available.
//
// Sites are addressed by path prefix so one process can serve several sites:
//   http://127.0.0.1:4330          → Postify Blog
//   http://127.0.0.1:4330/second   → Second Site
//   http://127.0.0.1:4330/no-rest  → REST API disabled (HTML responses)
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_WORDPRESS_PORT || 4330)
const LOG = process.env.FAKE_WORDPRESS_LOG || '/tmp/opencode/fake-wordpress.log'
writeFileSync(LOG, '')

const USERS = {
  editor: { id: 7, name: 'Editor', slug: 'editor', password: 'abcd EFGH 1234 ijkl MNOP 5678', capabilities: { publish_posts: true, edit_posts: true, upload_files: true } },
  subscriber: { id: 8, name: 'Subscriber', slug: 'subscriber', password: 'sub pass word 1234', capabilities: { publish_posts: false, edit_posts: false, upload_files: false } },
}
const CATEGORIES = [
  { id: 2, name: 'News', slug: 'news', count: 9 },
  { id: 3, name: 'Guides', slug: 'guides', count: 4 },
]
const TAGS = [
  { id: 5, name: 'release', slug: 'release', count: 7 },
  { id: 6, name: 'howto', slug: 'howto', count: 2 },
]
let nextPostId = 1000
let nextMediaId = 900

function reply(res, status, body, contentType = 'application/json') {
  res.writeHead(status, { 'content-type': contentType }).end(
    typeof body === 'string' ? body : JSON.stringify(body),
  )
}

function siteFor(prefix) {
  if (prefix === '/second') return { name: 'Second Site', description: 'Second', namespaces: ['wp/v2'] }
  if (prefix === '/no-rest') return null
  return { name: 'Postify Blog', description: 'News and guides', namespaces: ['wp/v2', 'oembed/1.0'] }
}

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)

  const wpIndex = url.pathname.indexOf('/wp-json')
  const prefix = wpIndex > 0 ? url.pathname.slice(0, wpIndex) : ''
  const apiPath = wpIndex >= 0 ? url.pathname.slice(wpIndex + '/wp-json'.length) || '/' : url.pathname
  const site = siteFor(prefix)

  const entry = {
    method: req.method,
    site: prefix || '/',
    path: apiPath + (url.search || ''),
    at: new Date().toISOString(),
    contentLength: body.length,
  }
  if (apiPath === '/wp/v2/posts' && req.method === 'POST') {
    try {
      const payload = JSON.parse(body.toString('utf8') || '{}')
      entry.post = {
        title: payload.title,
        status: payload.status,
        slug: payload.slug,
        excerpt: payload.excerpt,
        categories: payload.categories,
        tags: payload.tags,
        featured_media: payload.featured_media,
        hasHeading: /<h[1-6]>/.test(String(payload.content || '')),
        hasList: /<(ul|ol)>/.test(String(payload.content || '')),
        hasLink: /<a href=/.test(String(payload.content || '')),
        contentLength: String(payload.content || '').length,
      }
    } catch { /* keep entry */ }
  }
  appendFileSync(LOG, JSON.stringify(entry) + '\n')

  if (!site) {
    // REST API disabled: a themed HTML page instead of JSON.
    return reply(res, 404, '<html><body>Page not found</body></html>', 'text/html')
  }

  const auth = String(req.headers.authorization || '')
  const decoded = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : ''
  const separator = decoded.indexOf(':')
  const username = separator > 0 ? decoded.slice(0, separator) : ''
  const password = separator > 0 ? decoded.slice(separator + 1) : ''
  const user = USERS[username]
  if (!user || password.replace(/\s+/g, '') !== user.password.replace(/\s+/g, '')) {
    return reply(res, 401, { code: 'rest_cannot_read', message: 'Sorry, you are not allowed to do that.', data: { status: 401 } })
  }

  if (apiPath === '/' && req.method === 'GET') {
    return reply(res, 200, {
      name: site.name,
      description: site.description,
      url: `http://127.0.0.1:${PORT}${prefix}`,
      home: `http://127.0.0.1:${PORT}${prefix}`,
      namespaces: site.namespaces,
    })
  }
  if (apiPath.startsWith('/wp/v2/users/me') && req.method === 'GET') {
    return reply(res, 200, {
      id: user.id,
      name: user.name,
      slug: user.slug,
      capabilities: user.capabilities,
    })
  }
  if (apiPath.startsWith('/wp/v2/categories') && req.method === 'GET') {
    return reply(res, 200, CATEGORIES)
  }
  if (apiPath.startsWith('/wp/v2/tags') && req.method === 'GET') {
    return reply(res, 200, TAGS)
  }
  if (apiPath === '/wp/v2/media' && req.method === 'POST') {
    if (!user.capabilities.upload_files) {
      return reply(res, 403, { code: 'rest_cannot_create', message: 'Sorry, you are not allowed to upload media.' })
    }
    const form = await new Request('http://127.0.0.1/upload', {
      method: 'POST',
      headers: { 'content-type': req.headers['content-type'] || '' },
      body,
    }).formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) return reply(res, 400, { code: 'rest_invalid_param', message: 'No file' })
    return reply(res, 201, { id: nextMediaId++, source_url: `http://127.0.0.1:${PORT}${prefix}/upload/${file.name}` })
  }
  if (apiPath === '/wp/v2/posts' && req.method === 'POST') {
    let payload = {}
    try { payload = JSON.parse(body.toString('utf8') || '{}') } catch { /* keep {} */ }
    const title = String(payload.title || '')
    if (title.includes('#forbidden')) {
      return reply(res, 403, { code: 'rest_cannot_create', message: 'Sorry, you are not allowed to create posts as this user.' })
    }
    if (title.includes('#ratelimit')) {
      return reply(res, 429, { code: 'rest_too_many_requests', message: 'Too many requests.' })
    }
    const id = nextPostId++
    const status = payload.status === 'draft' ? 'draft' : 'publish'
    const link = status === 'draft'
      ? `http://127.0.0.1:${PORT}${prefix}/?p=${id}&preview=true`
      : `http://127.0.0.1:${PORT}${prefix}/${payload.slug || `post-${id}`}/`
    return reply(res, 201, { id, link, status })
  }
  return reply(res, 404, { code: 'rest_no_route', message: 'No route was found matching the URL and request method.' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake wordpress listening on http://127.0.0.1:${PORT}`)
})
