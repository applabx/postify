import { http } from './http'

/**
 * Official Threads API (v1.0).
 *
 * Docs verified against developers.facebook.com/docs/threads (2026-12):
 * - OAuth: threads.net/oauth/authorize -> graph.threads.net/oauth/access_token
 *   (short-lived, 1h) -> /access_token?grant_type=th_exchange_token (60 days);
 *   refresh via /refresh_access_token?grant_type=th_refresh_token.
 * - Scopes: threads_basic (all endpoints) + threads_content_publish.
 *   Publishing for non-test users needs Advanced Access review.
 * - Create a media container POST /{user-id}/threads (TEXT/IMAGE/VIDEO, or
 *   is_carousel_item=true children), then publish POST /{user-id}/threads_publish
 *   with creation_id. Carousels: 2-20 images/videos (mixed allowed).
 * - Text: max 500 chars. Images: JPEG/PNG <= 8 MB. Video: MOV/MP4, <=5 min,
 *   <=1 GB (Postify caps at 90 MiB). topic_tag: 1-50 chars, no "." or "&".
 * - reply_control: everyone | accounts_you_follow | mentioned_only.
 * - Status: GET /{container-id}?fields=status,error_message.
 * - Permalink: GET /{media-id}?fields=permalink (threads.net/threads.com).
 */

export class ThreadsError extends Error {
  readonly response?: { status: number; data: unknown }
  constructor(message: string, response?: { status: number; data?: unknown }) {
    super(message)
    if (response && response.status < 500 && response.status !== 408 && response.status !== 409) {
      this.response = { status: response.status, data: response.data }
    }
  }
}

function threadsErrorMessage(status: number | undefined, provider: string): string {
  if (status === 401) return 'Threads rejected the stored authorization. Reconnect the account in Accounts.'
  if (status === 403) {
    return 'Threads denied publishing. Confirm the app has Advanced Access for threads_content_publish and reconnect the account.'
  }
  if (status === 429) return 'Threads rate-limited this request. Wait a few minutes before retrying.'
  if (status === 400 && /quota|limit|250/i.test(provider)) return 'This Threads account reached its publishing limit (250 posts in 24 hours). Try again later.'
  if (status === 400) return `Threads rejected the post${provider ? `: ${provider.slice(0, 160)}` : '.'}`
  if (status && status >= 500) return 'Threads is unavailable right now — the post may not have been published. Check the account before retrying.'
  return 'Threads could not be reached — the request may not have completed.'
}

function providerMessage(error: unknown): string {
  const data = (error as { response?: { data?: { error?: { message?: string } } } })?.response?.data
  return String(data?.error?.message || '')
}

async function threadsRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  options: { accessToken?: string; body?: Record<string, unknown>; params?: Record<string, unknown>; timeout?: number } = {},
): Promise<T> {
  let res
  try {
    res = await http.request({
      url: `${apiOrigin()}${path}`,
      method: method.toLowerCase(),
      data: options.body,
      params: options.params,
      headers: options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {},
      timeout: options.timeout ?? 20_000,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
    })
  } catch (error) {
    const status = (error as { response?: { status?: number; data?: unknown } })?.response?.status
    throw new ThreadsError(threadsErrorMessage(status, providerMessage(error)), status ? { status, data: (error as any).response?.data } : undefined)
  }
  return res.data as T
}

// Threads OAuth endpoints carry no Graph version; resource endpoints are v1.0.
const oauthOrigin = () => (process.env.THREADS_OAUTH_ORIGIN || 'https://graph.threads.net').replace(/\/+$/, '')
const apiOrigin = () => (process.env.THREADS_API_ORIGIN || 'https://graph.threads.net/v1.0').replace(/\/+$/, '')
const authOrigin = () => process.env.THREADS_AUTH_ORIGIN || 'https://threads.net/oauth/authorize'

export function threadsCredentials(): { appId: string; appSecret: string } | null {
  const appId = process.env.THREADS_APP_ID || process.env.META_CLIENT_ID
  const appSecret = process.env.THREADS_APP_SECRET || process.env.META_CLIENT_SECRET
  return appId && appSecret ? { appId, appSecret } : null
}

export function threadsRedirectUri(): string {
  const base = process.env.APP_REDIRECT_BASE || process.env.NEXT_PUBLIC_APP_URL || ''
  return `${String(base).replace(/\/+$/, '')}/api/oauth/threads/callback`
}

export const THREADS_SCOPES = ['threads_basic', 'threads_content_publish']
export const THREADS_TEXT_LIMIT = 500
export const THREADS_CAROUSEL_MAX = 20
export const THREADS_VIDEO_MAX_SECONDS = 300

export function getThreadsAuthUrl(state: string): string | null {
  const credentials = threadsCredentials()
  if (!credentials) return null
  const params = new URLSearchParams({
    client_id: credentials.appId,
    redirect_uri: threadsRedirectUri(),
    scope: THREADS_SCOPES.join(','),
    response_type: 'code',
    state,
  })
  return `${authOrigin()}?${params.toString()}`
}

export async function exchangeThreadsCode(code: string): Promise<{
  accessToken: string
  longLivedToken: string
  tokenExpiry: Date
  userId: string
}> {
  const credentials = threadsCredentials()
  if (!credentials) throw new ThreadsError('Threads is not configured on this server (missing app credentials).', { status: 503 })
  let res
  try {
    res = await http.post(`${oauthOrigin()}/oauth/access_token`, new URLSearchParams({
      client_id: credentials.appId,
      client_secret: credentials.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: threadsRedirectUri(),
      code,
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20_000 })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    throw new ThreadsError(
      status === 400 ? 'Threads rejected the authorization code. Try connecting again.' : threadsErrorMessage(status, providerMessage(error)),
      status ? { status, data: (error as any).response?.data } : undefined,
    )
  }
  const data = res.data as { access_token?: string; user_id?: string | number }
  if (!data?.access_token || data.user_id === undefined) throw new ThreadsError('Threads did not return an access token.', { status: 502, data })
  const longLived = await exchangeThreadsLongLivedToken(data.access_token)
  return {
    accessToken: data.access_token,
    longLivedToken: longLived.accessToken,
    tokenExpiry: longLived.tokenExpiry,
    userId: String(data.user_id),
  }
}

export async function exchangeThreadsLongLivedToken(shortToken: string): Promise<{ accessToken: string; tokenExpiry: Date }> {
  const credentials = threadsCredentials()
  if (!credentials) throw new ThreadsError('Threads is not configured on this server (missing app credentials).', { status: 503 })
  let res
  try {
    res = await http.get(`${oauthOrigin()}/access_token`, {
      params: { grant_type: 'th_exchange_token', client_secret: credentials.appSecret, access_token: shortToken },
    })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    throw new ThreadsError(threadsErrorMessage(status, providerMessage(error)), status ? { status, data: (error as any).response?.data } : undefined)
  }
  const data = res.data as { access_token?: string; expires_in?: number }
  if (!data?.access_token) throw new ThreadsError('Threads did not return a long-lived token.', { status: 502, data })
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60 * 24 * 3600) * 1000),
  }
}

export async function refreshThreadsToken(token: string): Promise<{ accessToken: string; tokenExpiry: Date }> {
  let res
  try {
    res = await http.get(`${oauthOrigin()}/refresh_access_token`, {
      params: { grant_type: 'th_refresh_token', access_token: token },
    })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    throw new ThreadsError(threadsErrorMessage(status, providerMessage(error)), status ? { status, data: (error as any).response?.data } : undefined)
  }
  const data = res.data as { access_token?: string; expires_in?: number }
  if (!data?.access_token) throw new ThreadsError('Threads did not return a refreshed token.', { status: 502, data })
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60 * 24 * 3600) * 1000),
  }
}

export type ThreadsProfile = {
  id: string
  username: string
  name: string
  avatarUrl: string | null
}

export async function getThreadsProfile(accessToken: string): Promise<ThreadsProfile> {
  const res = await threadsRequest<{ id?: string; username?: string; name?: string; threads_profile_picture_url?: string }>(
    'GET', '/me',
    { accessToken, params: { fields: 'id,username,name,threads_profile_picture_url' } },
  )
  if (!res?.id) throw new ThreadsError('Threads returned no profile for this authorization.', { status: 502, data: res })
  return {
    id: String(res.id),
    username: String(res.username || ''),
    name: String(res.name || res.username || 'Threads account'),
    avatarUrl: res.threads_profile_picture_url ? String(res.threads_profile_picture_url) : null,
  }
}

export type ThreadsContainerKind = 'TEXT' | 'IMAGE' | 'VIDEO'

export async function createThreadsContainer(params: {
  userId: string
  accessToken: string
  kind: ThreadsContainerKind
  text?: string
  imageUrl?: string
  videoUrl?: string
  isCarouselItem?: boolean
  children?: string[]
  replyControl?: string
  topicTag?: string
}): Promise<string> {
  const body: Record<string, unknown> = { media_type: params.kind }
  if (params.kind === 'TEXT' && params.text !== undefined) body.text = params.text
  if (params.kind === 'IMAGE') {
    body.image_url = params.imageUrl
    if (params.text !== undefined) body.text = params.text
  }
  if (params.kind === 'VIDEO') {
    body.video_url = params.videoUrl
    if (params.text !== undefined) body.text = params.text
  }
  if (params.isCarouselItem) body.is_carousel_item = true
  if (params.children?.length) {
    body.media_type = 'CAROUSEL'
    // Graph list parameters accept the documented comma-separated form.
    body.children = params.children.join(',')
  }
  if (params.replyControl) body.reply_control = params.replyControl
  if (params.topicTag) body.topic_tag = params.topicTag
  const res = await threadsRequest<{ id?: string }>('POST', `/${params.userId}/threads`, {
    accessToken: params.accessToken,
    body,
  })
  if (!res?.id) throw new ThreadsError('Threads created no media container.', { status: 502, data: res })
  return String(res.id)
}

export type ThreadsContainerStatus = { status: string; errorMessage: string | null }

export async function getThreadsContainerStatus(accessToken: string, containerId: string): Promise<ThreadsContainerStatus> {
  const res = await threadsRequest<{ status?: string; error_message?: string }>(
    'GET', `/${containerId}`,
    { accessToken, params: { fields: 'status,error_message' } },
  )
  return {
    status: String(res?.status || 'IN_PROGRESS').toUpperCase(),
    errorMessage: res?.error_message ? String(res.error_message) : null,
  }
}

export async function waitForThreadsContainer(params: {
  accessToken: string
  containerId: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<ThreadsContainerStatus> {
  const attempts = Math.max(1, params.attempts ?? Number(process.env.THREADS_CONTAINER_CHECKS || 10))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.THREADS_CONTAINER_INTERVAL_MS || 3000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let status = await getThreadsContainerStatus(params.accessToken, params.containerId)
  for (let check = 1; check < attempts; check++) {
    if (['FINISHED', 'ERROR', 'EXPIRED'].includes(status.status)) return status
    await sleep(intervalMs)
    status = await getThreadsContainerStatus(params.accessToken, params.containerId)
  }
  return status
}

export async function publishThreadsContainer(params: {
  userId: string
  accessToken: string
  containerId: string
}): Promise<string> {
  const res = await threadsRequest<{ id?: string }>('POST', `/${params.userId}/threads_publish`, {
    accessToken: params.accessToken,
    body: { creation_id: params.containerId },
  })
  if (!res?.id) throw new ThreadsError('Threads did not return a publication id.', { status: 502, data: res })
  return String(res.id)
}

export function threadsPermalinkUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (!['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'].includes(url.hostname)) return null
  if (!/^\/@[A-Za-z0-9._]+\/post\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null
  return `https://www.threads.net${url.pathname}`
}

export async function getThreadsPermalink(accessToken: string, mediaId: string): Promise<string | null> {
  try {
    const res = await threadsRequest<{ permalink?: string }>('GET', `/${mediaId}`, {
      accessToken,
      params: { fields: 'permalink' },
    })
    return threadsPermalinkUrl(res?.permalink)
  } catch {
    return null
  }
}
