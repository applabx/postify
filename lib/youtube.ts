import { http } from './oauth/http'
import { downloadManagedImage } from './media-download'
import { downloadManagedVideo } from './media-video-download'
import type { YouTubeMeta } from './youtube-meta'

/**
 * YouTube Data API v3 client (Google OAuth 2.0).
 *
 * Grounded in the current official docs:
 * - Scopes: youtube.upload (videos.insert, thumbnails.set) and youtube.readonly
 *   (channels/categories/videos list). Playlist insertion additionally requires
 *   youtube.force-ssl (per the API discovery document); we request it only when
 *   playlist assignment is enabled.
 * - Uploads are resumable: POST an initiation request, then PUT bytes to the
 *   returned session URI with Content-Range. 308 responses carry the received
 *   byte range and let an interrupted upload continue.
 * - videos.insert metadata: snippet.title/description/tags/categoryId and
 *   status.privacyStatus/selfDeclaredMadeForKids/containsSyntheticMedia.
 * - Shorts have no separate upload endpoint; YouTube classifies the video.
 */

export class YouTubeError extends Error {
  /** Present only for definitive 4xx rejections; anything else (5xx, network)
   * may have reached YouTube and stays ambiguous for the publisher. */
  readonly response?: { status: number }
  readonly reason?: string
  readonly retryAfterMs?: number

  constructor(message: string, status?: number, reason?: string, retryAfterMs?: number) {
    super(message)
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
      this.response = { status }
    }
    this.reason = reason
    this.retryAfterMs = retryAfterMs
  }
}

const SCOPE_UPLOAD = 'https://www.googleapis.com/auth/youtube.upload'
const SCOPE_READONLY = 'https://www.googleapis.com/auth/youtube.readonly'
const SCOPE_FORCE_SSL = 'https://www.googleapis.com/auth/youtube.force-ssl'

export function youtubeScopes(): string[] {
  const scopes = [SCOPE_UPLOAD, SCOPE_READONLY]
  // Playlist insertion requires youtube.force-ssl; owners that do not want the
  // broader consent can disable playlist assignment entirely.
  if (process.env.YOUTUBE_PLAYLIST_WRITES !== 'false') scopes.push(SCOPE_FORCE_SSL)
  return scopes
}

export function youtubeCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export function youtubeRedirectUri(): string {
  // YOUTUBE_REDIRECT_BASE is a local-fixture override: NEXT_PUBLIC_APP_URL is
  // inlined at build time and must stay the public https URL in production.
  const base = process.env.YOUTUBE_REDIRECT_BASE || process.env.NEXT_PUBLIC_APP_URL || ''
  return `${String(base).replace(/\/+$/, '')}/api/oauth/youtube/callback`
}

const AUTH_ORIGIN = () => process.env.GOOGLE_AUTH_ORIGIN || 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_ORIGIN = () => process.env.GOOGLE_TOKEN_ORIGIN || 'https://oauth2.googleapis.com/token'
const API_ORIGIN = () => process.env.YOUTUBE_API_ORIGIN || 'https://www.googleapis.com'

export function getYouTubeAuthUrl(state: string): string | null {
  const credentials = youtubeCredentials()
  if (!credentials) return null
  const params = new URLSearchParams({
    client_id: credentials.clientId,
    redirect_uri: youtubeRedirectUri(),
    response_type: 'code',
    scope: youtubeScopes().join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  })
  return `${AUTH_ORIGIN()}?${params.toString()}`
}

type GoogleTokenResponse = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

function tokenErrorBody(error: unknown): { code?: string; description?: string; status?: number } {
  const response = (error as { response?: { status?: number; data?: GoogleTokenResponse } })?.response
  return {
    status: response?.status,
    code: response?.data?.error,
    description: response?.data?.error_description,
  }
}

function googleTokenErrorMessage(status: number | undefined, code: string | undefined): string {
  if (status === 400 && (code === 'invalid_grant' || code === 'invalid_client')) {
    return 'Google rejected the authorization grant. Reconnect the YouTube channel.'
  }
  if (status === 401) return 'Google rejected the stored authorization. Reconnect the YouTube channel.'
  if (status && status >= 500) return 'Google authorization is unavailable right now. Try again shortly.'
  return 'Could not complete Google authorization. Try again.'
}

export async function exchangeYouTubeCode(code: string, redirectUri = youtubeRedirectUri()): Promise<{
  accessToken: string
  refreshToken: string | null
  tokenExpiry: Date
  scopes: string[]
}> {
  const credentials = youtubeCredentials()
  if (!credentials) throw new YouTubeError('YouTube is not configured on this server (missing Google client credentials).', 503)
  let res
  try {
    res = await http.post(TOKEN_ORIGIN(), new URLSearchParams({
      code,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15_000 })
  } catch (error) {
    const { status, code: code2 } = tokenErrorBody(error)
    throw new YouTubeError(googleTokenErrorMessage(status, code2), status && status < 500 && status !== 408 ? status : undefined)
  }
  const data = res.data as GoogleTokenResponse
  if (!data?.access_token) throw new YouTubeError('Google did not return an access token. Try connecting again.', 502)
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000),
    scopes: (data.scope || '').split(' ').filter(Boolean),
  }
}

export async function refreshYouTubeToken(refreshToken: string): Promise<{
  accessToken: string
  refreshToken: string
  tokenExpiry: Date
}> {
  const credentials = youtubeCredentials()
  if (!credentials) throw new YouTubeError('YouTube is not configured on this server (missing Google client credentials).', 503)
  let res
  try {
    res = await http.post(TOKEN_ORIGIN(), new URLSearchParams({
      refresh_token: refreshToken,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: 'refresh_token',
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15_000 })
  } catch (error) {
    const { status, code } = tokenErrorBody(error)
    throw new YouTubeError(googleTokenErrorMessage(status, code), status && status < 500 && status !== 408 ? status : undefined)
  }
  const data = res.data as GoogleTokenResponse
  if (!data?.access_token) throw new YouTubeError('Google did not return a refreshed access token.', 502)
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    refreshToken: refreshToken,
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000),
  }
}

// ─── Channels, categories, playlists ───────────────────────────────────────

export type YouTubeChannel = {
  id: string
  title: string
  handle: string | null
  avatarUrl: string | null
  country: string | null
}

type ChannelItem = {
  id?: string
  snippet?: {
    title?: string
    customUrl?: string
    country?: string
    thumbnails?: { default?: { url?: string }; medium?: { url?: string }; high?: { url?: string } }
  }
}

export async function listYouTubeChannels(accessToken: string): Promise<YouTubeChannel[]> {
  const res = await youtubeApi<{ items?: ChannelItem[] }>(accessToken, 'GET', '/youtube/v3/channels?part=snippet,contentDetails&mine=true')
  const items = res.items ?? []
  return items
    .filter(item => typeof item.id === 'string' && item.id)
    .map(item => ({
      id: item.id as string,
      title: String(item.snippet?.title || 'YouTube channel'),
      handle: item.snippet?.customUrl ? String(item.snippet.customUrl).replace(/^@/, '') : null,
      avatarUrl: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url || null,
      country: item.snippet?.country ? String(item.snippet.country) : null,
    }))
}

export type YouTubeCategory = { id: string; title: string }

export async function listYouTubeCategories(accessToken: string, regionCode = 'US'): Promise<YouTubeCategory[]> {
  const query = new URLSearchParams({ part: 'snippet', regionCode })
  const res = await youtubeApi<{ items?: Array<{ id?: string; snippet?: { title?: string; assignable?: boolean } }> }>(
    accessToken, 'GET', `/youtube/v3/videoCategories?${query}`,
  )
  return (res.items ?? [])
    .filter(item => typeof item.id === 'string' && item.snippet?.assignable !== false)
    .map(item => ({ id: String(item.id), title: String(item.snippet?.title || item.id) }))
}

export type YouTubePlaylist = { id: string; title: string; itemCount: number }

export async function listYouTubePlaylists(accessToken: string): Promise<YouTubePlaylist[]> {
  const res = await youtubeApi<{ items?: Array<{ id?: string; snippet?: { title?: string }; contentDetails?: { itemCount?: number } }> }>(
    accessToken, 'GET', '/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50',
  )
  return (res.items ?? [])
    .filter(item => typeof item.id === 'string')
    .map(item => ({
      id: String(item.id),
      title: String(item.snippet?.title || item.id),
      itemCount: Number(item.contentDetails?.itemCount) || 0,
    }))
}

// ─── Errors ─────────────────────────────────────────────────────────────────

function youtubeReason(error: unknown): string {
  const data = (error as { response?: { data?: { error?: { errors?: Array<{ reason?: string }>; message?: string } } } })?.response?.data
  return String(data?.error?.errors?.[0]?.reason || '')
}

function youtubeProviderMessage(error: unknown): string {
  const data = (error as { response?: { data?: { error?: { message?: string } } } })?.response?.data
  return String(data?.error?.message || '').slice(0, 160)
}

export function youTubeErrorMessage(status: number | undefined, reason: string, provider: string): string {
  if (status === 401) return 'YouTube rejected the stored authorization. Reconnect the channel in Accounts.'
  if (status === 403 && /quotaExceeded/i.test(reason)) {
    return 'The YouTube API daily quota is exhausted. Uploads resume after the quota resets (midnight Pacific Time).'
  }
  if (status === 403 && /rateLimitExceeded|userRateLimitExceeded/i.test(reason)) {
    return 'YouTube rate-limited this request. Wait a few minutes and retry.'
  }
  if (status === 403 && /uploadLimitExceeded/i.test(reason)) {
    return 'This YouTube channel has reached its upload limit for today. Try again later.'
  }
  if (status === 403) {
    return 'YouTube refused the request. Reconnect the channel and confirm the Google project has the YouTube Data API enabled and permission to upload.'
  }
  if (status === 400) {
    return `YouTube rejected the video metadata${provider ? `: ${provider}` : '.'} Check the title, description, tags, category and made-for-kids setting.`
  }
  if (status === 404) return 'The YouTube video or channel was not found for this authorization. Reconnect the channel.'
  if (status && status >= 500) return 'YouTube is unavailable right now — the upload may not have completed. Check the channel before retrying.'
  return 'YouTube could not be reached — the upload may not have been delivered.'
}

async function youtubeApi<T>(
  accessToken: string,
  method: 'GET' | 'POST',
  path: string,
  data?: unknown,
  options: { timeout?: number } = {},
): Promise<T> {
  let res
  try {
    res = await http.request({
      url: `${API_ORIGIN()}${path}`,
      method: method.toLowerCase(),
      data,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(data !== undefined && { 'Content-Type': 'application/json' }),
      },
      timeout: options.timeout ?? 20_000,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
    })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    const reason = youtubeReason(error)
    throw new YouTubeError(youTubeErrorMessage(status, reason, youtubeProviderMessage(error)), status)
  }
  return res.data as T
}

// ─── Resumable upload ───────────────────────────────────────────────────────

export type YouTubeUploadMetadata = {
  title: string
  description: string
  tags: string[]
  categoryId: string
  privacyStatus: 'public' | 'unlisted' | 'private'
  madeForKids: boolean
  syntheticMedia: boolean
}

export type ResumableSession = { uri: string; offset: number }

type UploadResult = { id: string; privacyStatus?: string; uploadStatus?: string }

function rangeOffset(value: unknown): number | null {
  const match = /bytes=0-(\d+)/.exec(String(value ?? ''))
  return match ? Number(match[1]) + 1 : null
}

async function initiateUpload(
  accessToken: string,
  meta: YouTubeUploadMetadata,
  size: number,
  mimeType: string,
): Promise<string> {
  const body = {
    snippet: {
      title: meta.title,
      description: meta.description,
      ...(meta.tags.length ? { tags: meta.tags } : {}),
      categoryId: meta.categoryId,
    },
    status: {
      privacyStatus: meta.privacyStatus,
      selfDeclaredMadeForKids: meta.madeForKids,
      containsSyntheticMedia: meta.syntheticMedia,
    },
  }
  let res
  try {
    res = await http.post(
      `${API_ORIGIN()}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`,
      body,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(size),
        },
        timeout: 20_000,
        maxRedirects: 0,
      },
    )
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    const reason = youtubeReason(error)
    throw new YouTubeError(youTubeErrorMessage(status, reason, youtubeProviderMessage(error)), status)
  }
  const location = res.headers?.location
  if (!location || typeof location !== 'string') {
    throw new YouTubeError('YouTube did not return a resumable upload session.', 502)
  }
  return location
}

async function putChunk(
  sessionUri: string,
  video: Buffer,
  offset: number,
  mimeType: string,
): Promise<{ done: boolean; nextOffset: number; id?: string; data?: any }> {
  const total = video.length
  const chunk = video.subarray(offset)
  let res
  try {
    res = await http.put(sessionUri, chunk, {
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${offset}-${total - 1}/${total}`,
      },
      timeout: 180_000,
      maxRedirects: 0,
      maxBodyLength: Infinity,
      maxContentLength: 2 * 1024 * 1024,
      validateStatus: (status: number) => status === 200 || status === 201 || status === 308,
    })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    const reason = youtubeReason(error)
    if (status && status >= 400) throw new YouTubeError(youTubeErrorMessage(status, reason, youtubeProviderMessage(error)), status)
    // Network failure mid-upload: the caller resumes from the server-reported offset.
    throw new YouTubeError('The upload connection was interrupted.', undefined)
  }
  if (res.status === 308) {
    return { done: false, nextOffset: rangeOffset(res.headers?.range) ?? offset, data: res.data }
  }
  const data = res.data as { id?: string } | undefined
  if (!data?.id) throw new YouTubeError('YouTube accepted the upload but returned no video id.', 502)
  return { done: true, nextOffset: total, id: data.id, data }
}

async function querySessionOffset(sessionUri: string, total: number): Promise<{ done: boolean; offset: number; data?: any }> {
  let res
  try {
    res = await http.put(sessionUri, Buffer.alloc(0), {
      headers: { 'Content-Length': '0', 'Content-Range': `bytes */${total}` },
      timeout: 20_000,
      maxRedirects: 0,
      validateStatus: status => status === 200 || status === 201 || status === 308,
    })
  } catch {
    throw new YouTubeError('Could not resume the interrupted upload.', undefined)
  }
  if (res.status === 308) return { done: false, offset: rangeOffset(res.headers?.range) ?? 0 }
  return { done: true, offset: total, data: res.data }
}

/**
 * Uploads the whole file to a resumable session, resuming on 308/network
 * interruptions. `onSession` persists the session URI and offset so a later
 * attempt (or retry) can continue instead of re-uploading.
 */
export async function uploadYouTubeVideo(params: {
  accessToken: string
  video: Buffer
  mimeType: string
  metadata: YouTubeUploadMetadata
  session?: ResumableSession | null
  onSession?: (session: ResumableSession) => Promise<void>
}): Promise<UploadResult> {
  const total = params.video.length
  if (total === 0) throw new YouTubeError('The video file is empty.', 400)

  let session: ResumableSession = params.session?.uri
    ? { uri: params.session.uri, offset: Math.min(Math.max(params.session.offset, 0), total) }
    : { uri: await initiateUpload(params.accessToken, params.metadata, total, params.mimeType), offset: 0 }
  if (params.onSession) await params.onSession(session)

  let networkRetries = 0
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const outcome = await putChunk(session.uri, params.video, session.offset, params.mimeType)
      if (outcome.done) {
        const data = outcome.data as { id?: string; status?: { privacyStatus?: string; uploadStatus?: string } } | undefined
        return {
          id: String(outcome.id),
          privacyStatus: data?.status?.privacyStatus,
          uploadStatus: data?.status?.uploadStatus,
        }
      }
      session = { uri: session.uri, offset: Math.max(outcome.nextOffset, session.offset) }
      if (params.onSession) await params.onSession(session)
    } catch (error) {
      if (!(error instanceof YouTubeError) || error.response) throw error
      // Interrupted (network/5xx): ask the session how much it has.
      if (networkRetries++ >= 2) throw new YouTubeError('The upload was interrupted repeatedly. Retry the post; the upload will resume from the saved position.', undefined)
      const state = await querySessionOffset(session.uri, total)
      if (state.done) {
        const data = state.data as { id?: string } | undefined
        if (!data?.id) throw new YouTubeError('YouTube reported the upload as complete without a video id.', 502)
        return { id: data.id }
      }
      session = { uri: session.uri, offset: Math.max(state.offset, session.offset) }
      if (params.onSession) await params.onSession(session)
    }
  }
  throw new YouTubeError('The upload did not complete after several resumes. Retry the post to continue.', undefined)
}

// ─── Status, thumbnails, playlists ─────────────────────────────────────────

export type YouTubeVideoState = {
  videoId: string
  privacyStatus: string
  uploadStatus: string
  processingStatus: string | null
  failureReason: string | null
  rejectionReason: string | null
  title: string | null
}

export async function getYouTubeVideoState(accessToken: string, videoId: string): Promise<YouTubeVideoState> {
  const res = await youtubeApi<{ items?: Array<{
    id?: string
    snippet?: { title?: string }
    status?: { privacyStatus?: string; uploadStatus?: string; failureReason?: string; rejectionReason?: string }
    processingDetails?: { processingStatus?: string }
  }> }>(accessToken, 'GET', `/youtube/v3/videos?part=status,processingDetails,snippet&id=${encodeURIComponent(videoId)}`)
  const item = res.items?.[0]
  if (!item) throw new YouTubeError('YouTube did not return the uploaded video. It may have been removed.', 404)
  return {
    videoId: String(item.id || videoId),
    privacyStatus: String(item.status?.privacyStatus || 'private'),
    uploadStatus: String(item.status?.uploadStatus || 'uploaded'),
    processingStatus: item.processingDetails?.processingStatus ? String(item.processingDetails.processingStatus) : null,
    failureReason: item.status?.failureReason ? String(item.status.failureReason) : null,
    rejectionReason: item.status?.rejectionReason ? String(item.status.rejectionReason) : null,
    title: item.snippet?.title ? String(item.snippet.title) : null,
  }
}

/** Bounded processing wait: a few checks, never an unbounded poll. */
export async function waitForYouTubeProcessing(params: {
  accessToken: string
  videoId: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<YouTubeVideoState> {
  // Bounded: at most six status reads (~24s by default) before reporting
  // "processing" instead of pretending the video is live.
  const attempts = Math.max(1, params.attempts ?? Number(process.env.YOUTUBE_PROCESSING_CHECKS || 6))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.YOUTUBE_PROCESSING_INTERVAL_MS || 4000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let state = await getYouTubeVideoState(params.accessToken, params.videoId)
  for (let check = 1; check < attempts; check++) {
    if (state.processingStatus === 'succeeded' || state.processingStatus === 'failed') return state
    if (state.uploadStatus === 'failed' || state.uploadStatus === 'rejected') return state
    await sleep(intervalMs)
    state = await getYouTubeVideoState(params.accessToken, params.videoId)
  }
  return state
}

export async function setYouTubeThumbnail(
  accessToken: string,
  videoId: string,
  image: { buffer: Buffer; mimeType: string },
): Promise<void> {
  try {
    await http.post(
      `${API_ORIGIN()}/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
      image.buffer,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': image.mimeType,
          'Content-Length': String(image.buffer.length),
        },
        timeout: 60_000,
        maxRedirects: 0,
        maxBodyLength: Infinity,
      },
    )
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    const reason = youtubeReason(error)
    throw new YouTubeError(youTubeErrorMessage(status, reason, youtubeProviderMessage(error)), status)
  }
}

export async function addVideoToPlaylist(accessToken: string, playlistId: string, videoId: string): Promise<void> {
  await youtubeApi(accessToken, 'POST', '/youtube/v3/playlistItems?part=snippet', {
    snippet: {
      playlistId,
      resourceId: { kind: 'youtube#video', videoId },
    },
  })
}

export function youtubeVideoUrl(videoId: string | null | undefined): string | null {
  return typeof videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(videoId)
    ? `https://www.youtube.com/watch?v=${videoId}`
    : null
}

export type ManageVideoDownload = (
  url: string,
  scope: { ownerId: string; cloudName?: string },
  maximumBytes: number,
) => Promise<{ buffer: Buffer; mimeType: string }>

/**
 * Full YouTube delivery for one destination: download the managed video,
 * resumable-upload it with the target metadata, wait (bounded) for processing,
 * then apply the optional thumbnail and playlist. Returns the provider video
 * id plus the status that must be reported to the operator (never assumes the
 * requested visibility was granted).
 */
export async function publishYouTubeVideo(params: {
  accessToken: string
  videoUrl: string
  meta: YouTubeMeta
  targetId: string
  scope: { ownerId: string; cloudName?: string }
  session?: ResumableSession | null
  onSession?: (session: ResumableSession) => Promise<void>
  downloadVideo?: ManageVideoDownload
  downloadImage?: typeof downloadManagedImage
  processingAttempts?: number
  processingIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<{ videoId: string; externalStatus: string; url: string | null }> {
  const download = params.downloadVideo ?? downloadManagedVideo
  const { buffer, mimeType } = await download(params.videoUrl, params.scope, 90 * 1024 * 1024)
  if (!['video/mp4', 'video/quicktime'].includes(mimeType)) {
    throw new YouTubeError('YouTube accepts MP4 or MOV video.', 400)
  }

  const uploaded = await uploadYouTubeVideo({
    accessToken: params.accessToken,
    video: buffer,
    mimeType,
    metadata: {
      title: params.meta.title,
      description: params.meta.description,
      tags: params.meta.tags,
      categoryId: params.meta.categoryId,
      privacyStatus: params.meta.privacy,
      madeForKids: params.meta.madeForKids,
      syntheticMedia: params.meta.syntheticMedia,
    },
    session: params.session,
    onSession: params.onSession,
  })

  const state = await waitForYouTubeProcessing({
    accessToken: params.accessToken,
    videoId: uploaded.id,
    attempts: params.processingAttempts,
    intervalMs: params.processingIntervalMs,
    sleep: params.sleep,
  })

  if (state.uploadStatus === 'failed' || state.uploadStatus === 'rejected' ||
      state.processingStatus === 'failed' || state.failureReason || state.rejectionReason) {
    const reason = state.rejectionReason || state.failureReason || state.processingStatus || state.uploadStatus
    throw new YouTubeError(`YouTube rejected the video during processing (${reason}). Review the file and metadata before retrying.`, 422)
  }

  // Thumbnails apply reliably only after processing completes; failures here
  // must not re-upload the video.
  if (params.meta.thumbnailUrl && state.processingStatus === 'succeeded') {
    try {
      const image = await (params.downloadImage ?? downloadManagedImage)(
        params.meta.thumbnailUrl, params.scope, 2 * 1024 * 1024,
      )
      if (!['image/jpeg', 'image/png'].includes(image.mimeType)) {
        throw new Error('YouTube thumbnails must be JPEG or PNG')
      }
      await setYouTubeThumbnail(params.accessToken, uploaded.id, image)
    } catch (error) {
      console.warn('YouTube thumbnail was not applied:', (error as Error).message)
    }
  }

  if (params.meta.playlistId) {
    try {
      await addVideoToPlaylist(params.accessToken, params.meta.playlistId, uploaded.id)
    } catch (error) {
      console.warn('YouTube playlist insertion failed:', (error as Error).message)
    }
  }

  return {
    videoId: uploaded.id,
    externalStatus: state.processingStatus === 'succeeded' ? state.privacyStatus : 'processing',
    url: youtubeVideoUrl(uploaded.id),
  }
}
