import { lookup } from 'node:dns/promises'
import { http } from './http'
import { downloadManagedImage } from '@/lib/media-download'
import { articleToHtml, type ArticleFields } from '@/lib/wordpress-article'

/**
 * Self-hosted WordPress REST API client (Application Password auth).
 *
 * Only the official `wp/v2` endpoints are used:
 * - GET  /wp-json/                       site identity + namespaces
 * - GET  /wp-json/wp/v2/users/me         identity + capabilities
 * - GET  /wp-json/wp/v2/categories|tags  existing terms
 * - POST /wp-json/wp/v2/media            featured image upload
 * - POST /wp-json/wp/v2/posts            article creation
 *
 * Application passwords are sent as HTTP Basic credentials. They never appear
 * in URLs, logs or error messages, and the client refuses to follow redirects.
 */

const API_TIMEOUT = 20_000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export class WordPressError extends Error {
  /** Present only for definitive 4xx rejections; a missing status means the
   * request may have reached WordPress and the outcome is ambiguous. */
  readonly response?: { status: number }

  constructor(message: string, status?: number) {
    super(message)
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
      this.response = { status }
    }
  }
}

/** Normalizes a site address to `https://host[/path]` without `/wp-json`. */
export function normalizeWordPressSite(raw: string): string | null {
  let value = (raw || '').trim()
  if (!value) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (!/^https?:\/\//i.test(value)) return null
  } else {
    value = `https://${value}`
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol)) return null
  if (!url.hostname || url.username || url.password) return null
  let path = url.pathname.replace(/\/+$/, '')
  path = path.replace(/\/wp-json(\/.*)?$/i, '')
  if (path === '/') path = ''
  return `${url.protocol}//${url.host}${path}`
}

function isPrivateAddress(address: string): boolean {
  if (address.includes(':')) {
    const lower = address.toLowerCase()
    if (lower === '::1' || lower === '::') return true
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    return mapped ? isPrivateAddress(mapped[1]) : false
  }
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && b >= 18 && b <= 19)
}

/**
 * Blocks loopback, private, link-local and unresolvable hosts so a connected
 * site cannot make the server fetch internal infrastructure. Local fixtures and
 * self-hosted development set WORDPRESS_ALLOW_PRIVATE_HOSTS=true (never in
 * production).
 */
export async function assertReachableSite(site: string): Promise<void> {
  const url = new URL(site)
  if (process.env.WORDPRESS_ALLOW_PRIVATE_HOSTS === 'true') return
  if (url.protocol !== 'https:') throw new WordPressError('Use the https:// address of your WordPress site.', 400)
  if (url.hostname === 'localhost' || /\.local$/i.test(url.hostname)) {
    throw new WordPressError('Enter the public https:// address of your WordPress site.', 400)
  }
  let addresses: Array<{ address: string }>
  try {
    addresses = await lookup(url.hostname, { all: true })
  } catch {
    throw new WordPressError('That website address could not be resolved. Check the URL and try again.', 400)
  }
  if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
    throw new WordPressError('Enter the public https:// address of your WordPress site.', 400)
  }
}

function basicAuth(username: string, applicationPassword: string): string {
  return `Basic ${Buffer.from(`${username}:${applicationPassword}`).toString('base64')}`
}

export function splitBasicCredential(value: string): { username: string; password: string } | null {
  const index = value.indexOf(':')
  if (index <= 0) return null
  const username = value.slice(0, index)
  const password = value.slice(index + 1)
  return username && password ? { username, password } : null
}

function errorStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status
}

function providerMessage(error: unknown): string {
  const data = (error as { response?: { data?: unknown } })?.response?.data
  if (typeof data === 'string') return ''
  const message = (data as { message?: unknown })?.message
  return typeof message === 'string' ? message.replace(/<[^>]+>/g, '').slice(0, 160) : ''
}

function mapWordPressError(status: number | undefined, path: string, message: string): string {
  if (status && status >= 300 && status < 400) {
    return 'The site redirected the request. Use the final https:// address of the WordPress site (for example with or without www, whichever the site serves).'
  }
  if (status === 401) return 'WordPress rejected the username or application password. Generate a new Application Password and reconnect.'
  if (status === 403) return 'This WordPress user is not allowed to perform that action. Check the user role and publishing permissions.'
  if (status === 404) {
    return 'The WordPress REST API was not found at this address. Check the site URL (https://your-site.com) and that permalinks are enabled so /wp-json/ works.'
  }
  if (status === 400) {
    if (/term|category|tag/i.test(message)) return 'WordPress rejected a category or tag that no longer exists. Refresh the lists and reselect.'
    if (/featured_media|attachment/i.test(message)) return 'WordPress rejected the featured image. Try a JPG or PNG under 8 MB.'
    return `WordPress rejected the request${message ? `: ${message}` : '.'}`
  }
  if (status === 413) return 'The featured image is too large for this WordPress site.'
  if (status && status >= 500) return 'WordPress is unavailable right now — the article may not have been saved. Check the site before retrying.'
  return `WordPress could not be reached at ${path.startsWith('/wp/v2/posts') ? 'the publishing endpoint' : 'the REST API'} — the request may not have been delivered.`
}

async function wpRequest<T>(
  site: string,
  credential: { username: string; password: string },
  method: 'get' | 'post',
  path: string,
  data?: unknown,
  options: { timeout?: number; headers?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: basicAuth(credential.username, credential.password),
    'User-Agent': 'Postify/1.0 (+https://postify.applabx.com)',
    Accept: 'application/json',
    ...options.headers,
  }
  let res
  try {
    res = await http.request({
      url: `${site}/wp-json${path}`,
      method,
      data,
      headers,
      maxRedirects: 0,
      timeout: options.timeout ?? API_TIMEOUT,
      maxContentLength: MAX_RESPONSE_BYTES,
      maxBodyLength: 10 * 1024 * 1024,
      responseType: 'json',
    })
  } catch (error) {
    const status = errorStatus(error)
    const message = providerMessage(error)
    throw new WordPressError(mapWordPressError(status, path, message), status)
  }

  const contentType = String(res.headers?.['content-type'] ?? '')
  if (!contentType.includes('application/json') && typeof res.data === 'string') {
    // A theme/404 page served instead of JSON means the REST API is not enabled.
    throw new WordPressError(
      'The WordPress REST API did not return JSON. Check that /wp-json/wp/v2/ works on the site (permalink settings) and that no security plugin blocks it.',
      400,
    )
  }
  return res.data as T
}

export type WordPressSiteIdentity = {
  site: { url: string; name: string; description: string }
  user: { id: number; name: string; username: string }
  canPublish: boolean
  canUpload: boolean
  publishingVerified: boolean
}

type SiteIndex = { name?: string; description?: string; url?: string; home?: string; namespaces?: string[] }
type UserMe = {
  id?: number
  name?: string
  slug?: string
  username?: string
  capabilities?: Record<string, boolean>
}

/**
 * Verifies the site, the credentials and the publishing right without creating
 * anything. Capabilities are read from `users/me?context=edit`; when a site does
 * not expose them, an authenticated read of the posts endpoint proves edit
 * access and publishing is reported as unverified.
 */
export async function inspectWordPressSite(params: {
  siteUrl: string
  username: string
  applicationPassword: string
  requestTimeoutMs?: number
}): Promise<WordPressSiteIdentity> {
  const site = normalizeWordPressSite(params.siteUrl)
  if (!site) throw new WordPressError('Enter your WordPress site address, for example https://your-site.com.', 400)
  const username = (params.username || '').trim()
  const applicationPassword = (params.applicationPassword || '').replace(/\s+/g, '')
  if (!username) throw new WordPressError('Enter the WordPress username that owns the Application Password.', 400)
  if (applicationPassword.length < 12) {
    throw new WordPressError('Enter the Application Password generated in WordPress → Users → Profile → Application Passwords.', 400)
  }
  await assertReachableSite(site)
  const credential = { username, password: applicationPassword }

  const timeout = params.requestTimeoutMs ?? API_TIMEOUT
  const index = await wpRequest<SiteIndex>(site, credential, 'get', '/', undefined, { timeout })
  if (!Array.isArray(index.namespaces) || !index.namespaces.includes('wp/v2')) {
    throw new WordPressError('This site does not expose the WordPress REST API (wp/v2). Enable permalinks and check that no plugin blocks it.', 400)
  }

  const me = await wpRequest<UserMe>(site, credential, 'get', '/wp/v2/users/me?context=edit', undefined, { timeout })
  const capabilities = me.capabilities ?? {}
  const hasCapabilities = Object.keys(capabilities).length > 0

  let canPublish = true
  let publishingVerified = false
  if (hasCapabilities) {
    canPublish = capabilities.publish_posts !== false && capabilities.edit_posts !== false
    publishingVerified = capabilities.publish_posts === true
  } else {
    // No capabilities exposed: prove edit access with a read, leave publish unverified.
    await wpRequest<unknown[]>(site, credential, 'get', '/wp/v2/posts?context=edit&per_page=1&_fields=id', undefined, { timeout })
  }
  if (!canPublish) {
    throw new WordPressError('This WordPress user cannot publish posts. Use an account with the Author/Editor/Administrator role (publish_posts).', 403)
  }

  return {
    site: {
      url: normalizeWordPressSite(index.url || index.home || site) || site,
      name: String(index.name || index.home || site),
      description: String(index.description || ''),
    },
    user: {
      id: Number(me.id) || 0,
      name: String(me.name || username),
      username: String(me.slug || me.username || username),
    },
    canPublish,
    canUpload: capabilities.upload_files !== false,
    publishingVerified,
  }
}

export type WordPressTerm = { id: number; name: string; slug: string; count: number }

export async function listWordPressTerms(
  site: string,
  credential: { username: string; password: string },
  kind: 'categories' | 'tags',
): Promise<WordPressTerm[]> {
  const rows = await wpRequest<Array<{ id?: number; name?: string; slug?: string; count?: number }>>(
    site, credential, 'get',
    `/wp/v2/${kind}?per_page=100&orderby=name&order=asc&_fields=id,name,slug,count`,
  )
  if (!Array.isArray(rows)) return []
  return rows
    .filter(row => Number.isInteger(row.id) && typeof row.name === 'string')
    .map(row => ({ id: row.id as number, name: String(row.name), slug: String(row.slug ?? ''), count: Number(row.count) || 0 }))
    .slice(0, 100)
}

export async function uploadWordPressMedia(
  site: string,
  credential: { username: string; password: string },
  file: { buffer: Buffer; mimeType: string; filename: string },
): Promise<{ id: number; sourceUrl: string }> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }), file.filename)
  const media = await wpRequest<{ id?: number; source_url?: string }>(
    site, credential, 'post', '/wp/v2/media', form,
    { timeout: 60_000, headers: { 'Content-Disposition': `attachment; filename="${file.filename}"` } },
  )
  if (!Number.isInteger(media.id)) {
    throw new WordPressError('WordPress accepted the featured image but returned no media id.', 502)
  }
  return { id: media.id as number, sourceUrl: String(media.source_url || '') }
}

export type CreatedWordPressPost = { id: string; url: string | null; status: string }

export async function createWordPressPost(
  site: string,
  credential: { username: string; password: string },
  article: {
    title: string
    content: string
    excerpt?: string
    slug?: string
    status: 'publish' | 'draft'
    categories: number[]
    tags: number[]
    featuredMediaId?: number
  },
): Promise<CreatedWordPressPost> {
  const payload: Record<string, unknown> = {
    title: article.title,
    content: article.content,
    status: article.status,
  }
  if (article.excerpt) payload.excerpt = article.excerpt
  if (article.slug) payload.slug = article.slug
  if (article.categories.length) payload.categories = article.categories
  if (article.tags.length) payload.tags = article.tags
  if (article.featuredMediaId) payload.featured_media = article.featuredMediaId

  const created = await wpRequest<{ id?: number; link?: string; status?: string }>(
    site, credential, 'post', '/wp/v2/posts', payload,
  )
  if (!Number.isInteger(created.id)) {
    throw new WordPressError('WordPress accepted the article but returned no post id.', 502)
  }
  const url = typeof created.link === 'string' && /^https?:\/\//i.test(created.link) ? created.link : null
  return { id: String(created.id), url, status: String(created.status || article.status) }
}

export type ManageImageDownloader = (
  url: string,
  scope: { ownerId: string; cloudName?: string },
  maximumBytes: number,
) => Promise<{ buffer: Buffer; mimeType: string }>

/**
 * Full article delivery: optional featured image into the site media library,
 * then the post itself. Exposed with an injectable media downloader so the
 * upload path can be exercised without a live Cloudinary URL.
 */
export async function publishWordPressArticle(
  params: {
    site: string
    credential: { username: string; password: string }
    article: ArticleFields
    targetId: string
    scope: { ownerId: string; cloudName?: string }
    downloadImage?: ManageImageDownloader
  },
): Promise<{ id: string; url: string | null; status: string }> {
  let featuredMediaId: number | undefined
  if (params.article.featuredImageUrl) {
    const download = params.downloadImage ?? downloadManagedImage
    const { buffer, mimeType } = await download(params.article.featuredImageUrl, params.scope, 8 * 1024 * 1024)
    if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mimeType)) {
      throw new WordPressError('The featured image must be a JPEG, PNG, GIF or WebP image.', 400)
    }
    const extension = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : mimeType === 'image/gif' ? 'gif' : 'jpg'
    const media = await uploadWordPressMedia(params.site, params.credential, {
      buffer,
      mimeType,
      filename: `postify-${params.targetId}.${extension}`,
    })
    featuredMediaId = media.id
  }

  return createWordPressPost(params.site, params.credential, {
    title: params.article.title,
    content: articleToHtml(params.article.content),
    excerpt: params.article.excerpt,
    slug: params.article.slug,
    status: params.article.status,
    categories: params.article.categories,
    tags: params.article.tags,
    featuredMediaId,
  })
}
