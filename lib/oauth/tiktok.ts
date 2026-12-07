import { http } from './http'
import { downloadManagedVideo } from '@/lib/media-video-download'

/**
 * TikTok Content Posting API (official).
 *
 * Verified against the current developer docs:
 * - Login Kit: /v2/auth/authorize + /v2/oauth/token (authorization_code /
 *   refresh_token); user info via /v2/user/info/.
 * - Direct Post: POST /v2/post/publish/video/init/ (scope video.publish).
 *   Unaudited clients have all content restricted to private viewing mode until
 *   the app passes TikTok's audit.
 * - Upload (draft to creator inbox): POST /v2/post/publish/inbox/video/init/
 *   (scope video.upload); the creator completes the post inside TikTok.
 * - File transfer: source=FILE_UPLOAD with video_size/chunk_size/count, then
 *   sequential PUTs to the returned upload_url with Content-Range. Chunks are
 *   5-64 MB (final may be larger), <5 MB is one chunk, max 1000 chunks.
 * - Status: POST /v2/post/publish/status/fetch/ (PROCESSING_UPLOAD,
 *   PROCESSING_DOWNLOAD, SEND_TO_USER_INBOX, PUBLISH_COMPLETE, FAILED).
 * - Creator info: POST /v2/post/publish/creator_info/query/ returns the privacy
 *   options and disabled comment/duet/stitch flags that must drive the UI.
 *
 * There is no native scheduling field; Postify schedules the dispatch itself.
 */

export class TikTokError extends Error {
  readonly response?: { status: number; data: unknown }
  readonly code?: string

  constructor(message: string, options: { status?: number; data?: unknown; code?: string } = {}) {
    super(message)
    if (options.status && options.status < 500 && options.status !== 408 && options.status !== 409) {
      this.response = { status: options.status, data: options.data }
    }
    this.code = options.code
  }
}

const API_ORIGIN = () => process.env.TIKTOK_API_ORIGIN || 'https://open.tiktokapis.com'
const AUTH_ORIGIN = () => process.env.TIKTOK_AUTH_ORIGIN || 'https://www.tiktok.com/v2/auth/authorize/'

export const TIKTOK_SCOPES = ['user.info.basic', 'user.info.profile', 'video.upload', 'video.publish']
export const TIKTOK_MAX_VIDEO_BYTES = 90 * 1024 * 1024
export const TIKTOK_MAX_CAPTION = 2200

export function tiktokCredentials(): { clientKey: string; clientSecret: string } | null {
  const clientKey = process.env.TIKTOK_CLIENT_KEY
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET
  return clientKey && clientSecret ? { clientKey, clientSecret } : null
}

export function tiktokRedirectUri(): string {
  const base = process.env.APP_REDIRECT_BASE || process.env.NEXT_PUBLIC_APP_URL || ''
  return `${String(base).replace(/\/+$/, '')}/api/oauth/tiktok/callback`
}

export function getTikTokAuthUrl(state: string): string | null {
  const credentials = tiktokCredentials()
  if (!credentials) return null
  const params = new URLSearchParams({
    client_key: credentials.clientKey,
    scope: TIKTOK_SCOPES.join(','),
    response_type: 'code',
    redirect_uri: tiktokRedirectUri(),
    state,
  })
  return `${AUTH_ORIGIN()}?${params.toString()}`
}

type TokenResponse = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  refresh_expires_in?: number
  open_id?: string
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

function tokenError(error: unknown): TikTokError {
  const response = (error as { response?: { status?: number; data?: TokenResponse } })?.response
  const code = String(response?.data?.error || '')
  const status = response?.status
  const message = code === 'invalid_grant' || code === 'invalid_client'
    ? 'TikTok rejected the authorization grant. Reconnect the account.'
    : status === 401 ? 'TikTok rejected the stored authorization. Reconnect the account.'
      : 'Could not complete TikTok authorization. Try again.'
  return new TikTokError(message, { status, data: response?.data, code })
}

export async function exchangeTikTokCode(code: string, redirectUri = tiktokRedirectUri()): Promise<{
  accessToken: string
  refreshToken: string | null
  openId: string
  scopes: string[]
  tokenExpiry: Date
}> {
  const credentials = tiktokCredentials()
  if (!credentials) throw new TikTokError('TikTok is not configured on this server (missing client key/secret).', { status: 503 })
  let res
  try {
    res = await http.post(`${API_ORIGIN()}/v2/oauth/token/`, new URLSearchParams({
      client_key: credentials.clientKey,
      client_secret: credentials.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20_000 })
  } catch (error) {
    throw tokenError(error)
  }
  const data = res.data as TokenResponse
  if (!data?.access_token || !data.open_id) throw new TikTokError('TikTok did not return an access token.', { status: 502, data })
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    openId: String(data.open_id),
    scopes: String(data.scope || '').split(',').map(scope => scope.trim()).filter(Boolean),
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000),
  }
}

export async function refreshTikTokToken(refreshToken: string): Promise<{
  accessToken: string
  refreshToken: string
  tokenExpiry: Date
}> {
  const credentials = tiktokCredentials()
  if (!credentials) throw new TikTokError('TikTok is not configured on this server (missing client key/secret).', { status: 503 })
  let res
  try {
    res = await http.post(`${API_ORIGIN()}/v2/oauth/token/`, new URLSearchParams({
      client_key: credentials.clientKey,
      client_secret: credentials.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20_000 })
  } catch (error) {
    throw tokenError(error)
  }
  const data = res.data as TokenResponse
  if (!data?.access_token) throw new TikTokError('TikTok did not return a refreshed access token.', { status: 502, data })
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    tokenExpiry: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000),
  }
}

// ─── API request wrapper ───────────────────────────────────────────────────

function tiktokErrorMessage(code: string, message: string, status?: number): string {
  if (status === 401) return 'TikTok rejected the stored authorization. Reconnect the account in Accounts.'
  if (status === 403) {
    return 'TikTok has not approved the required scope for this app. Complete TikTok app review (video.publish / video.upload) and reconnect.'
  }
  const text = `${code} ${message}`.toLowerCase()
  if (/access_token_invalid|access_token_expired|unauthorized/.test(text)) {
    return 'TikTok rejected the stored authorization. Reconnect the account in Accounts.'
  }
  if (/scope_not_authorized|scope_permission_missed|permission/.test(text)) {
    return 'TikTok has not approved the required scope for this app. Complete TikTok app review (video.publish / video.upload) and reconnect.'
  }
  if (/rate_limit|too_many_requests/.test(text)) return 'TikTok rate-limited this request. Wait a few minutes before retrying.'
  if (/spam_risk_too_many_posts|daily|quota/.test(text)) return 'This TikTok account reached its daily posting limit. Try again later.'
  if (/spam_risk_user_banned|banned/.test(text)) return 'TikTok has restricted posting for this creator.'
  if (/video_size|file_size|too_large/.test(text)) return 'TikTok rejected the video size. Postify uploads are limited to 90 MiB.'
  if (/duration|too_long|too_short/.test(text)) return 'TikTok rejected the video duration. Check the creator maximum and the 10-minute API limit.'
  if (/format|codec|resolution|dimension/.test(text)) return 'TikTok rejected the video format. Use MP4 (H.264) with 360–4096 px sides.'
  if (/privacy|unaudited|private/.test(text)) return 'TikTok restricted this post to private viewing (unaudited apps) or rejected the privacy option. Check the creator options and app audit status.'
  if (status && status >= 500) return 'TikTok is unavailable right now — the post may not have been delivered. Check TikTok before retrying.'
  return `TikTok rejected the request${message ? `: ${message.slice(0, 160)}` : '.'}`
}

async function tiktokRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  options: { accessToken?: string; body?: unknown; timeout?: number } = {},
): Promise<T> {
  let res
  try {
    res = await http.request({
      url: `${API_ORIGIN()}${path}`,
      method: method.toLowerCase(),
      data: options.body,
      headers: {
        ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}),
      },
      timeout: options.timeout ?? 20_000,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
    })
  } catch (error) {
    const status = (error as { response?: { status?: number; data?: any } })?.response?.status
    const data = (error as { response?: { data?: any } })?.response?.data
    const code = String(data?.error?.code || data?.error || '')
    throw new TikTokError(tiktokErrorMessage(code, String(data?.error?.message || ''), status), { status, data, code })
  }
  const data = res.data as { error?: { code?: string; message?: string } } & T
  const code = data?.error?.code
  if (code && code !== 'ok') {
    // TikTok reports many errors with HTTP 200 + error.code; treat those as
    // definitive provider rejections rather than ambiguous delivery.
    const effectiveStatus = res.status === 200 ? 422 : res.status
    throw new TikTokError(tiktokErrorMessage(String(code), String(data?.error?.message || ''), effectiveStatus), {
      status: effectiveStatus,
      data,
      code: String(code),
    })
  }
  return data
}

// ─── Identity ──────────────────────────────────────────────────────────────

export type TikTokUser = {
  openId: string
  unionId: string | null
  displayName: string
  username: string | null
  avatarUrl: string | null
}

export async function getTikTokUser(accessToken: string): Promise<TikTokUser> {
  const fields = 'open_id,union_id,avatar_url,display_name,username,profile_deep_link'
  const res = await tiktokRequest<{ data?: { user?: any } }>('GET', `/v2/user/info/?fields=${encodeURIComponent(fields)}`, { accessToken })
  const user = res.data?.user ?? {}
  if (!user.open_id) throw new TikTokError('TikTok returned no creator identity for this authorization.', { status: 502, data: res })
  return {
    openId: String(user.open_id),
    unionId: user.union_id ? String(user.union_id) : null,
    displayName: String(user.display_name || user.username || 'TikTok creator'),
    username: user.username ? String(user.username) : null,
    avatarUrl: user.avatar_url ? String(user.avatar_url) : null,
  }
}

export type TikTokCreatorInfo = {
  nickname: string
  username: string
  avatarUrl: string | null
  privacyOptions: string[]
  commentDisabled: boolean
  duetDisabled: boolean
  stitchDisabled: boolean
  maxVideoPostDurationSeconds: number
}

export async function getTikTokCreatorInfo(accessToken: string): Promise<TikTokCreatorInfo> {
  const res = await tiktokRequest<{ data?: any }>('POST', '/v2/post/publish/creator_info/query/', { accessToken })
  const data = res.data ?? {}
  const options = Array.isArray(data.privacy_level_options) ? data.privacy_level_options.map(String) : []
  if (!options.length) throw new TikTokError('TikTok returned no privacy options for this creator.', { status: 502, data: res })
  return {
    nickname: String(data.creator_nickname || 'TikTok creator'),
    username: String(data.creator_username || ''),
    avatarUrl: data.creator_avatar_url ? String(data.creator_avatar_url) : null,
    privacyOptions: options,
    commentDisabled: Boolean(data.comment_disabled),
    duetDisabled: Boolean(data.duet_disabled),
    stitchDisabled: Boolean(data.stitch_disabled),
    maxVideoPostDurationSeconds: Number(data.max_video_post_duration_sec) || 600,
  }
}

// ─── Upload protocol ───────────────────────────────────────────────────────

/** Chunk plan per TikTok rules: one chunk up to 64 MB; larger files use 32 MB
 * chunks with the trailing bytes merged into the final chunk. */
export function tiktokChunkPlan(size: number): { chunkSize: number; totalChunkCount: number } {
  const MB = 1024 * 1024
  if (size <= 64 * MB) return { chunkSize: size, totalChunkCount: 1 }
  const chunkSize = 32 * MB
  const totalChunkCount = Math.max(2, Math.floor(size / chunkSize))
  return { chunkSize, totalChunkCount }
}

export type TikTokInitResult = { publishId: string; uploadUrl: string | null }

type SourceInfo = { source: 'FILE_UPLOAD'; video_size: number; chunk_size: number; total_chunk_count: number }

function sourceInfo(size: number): SourceInfo {
  const plan = tiktokChunkPlan(size)
  return {
    source: 'FILE_UPLOAD',
    video_size: size,
    chunk_size: plan.chunkSize,
    total_chunk_count: plan.totalChunkCount,
  }
}

export type TikTokDirectPostInfo = {
  caption: string
  privacyLevel: string
  disableComment: boolean
  disableDuet: boolean
  disableStitch: boolean
  coverTimestampMs?: number
  brandContent: boolean
  brandOrganic: boolean
  isAigc: boolean
}

export async function initTikTokDirectPost(accessToken: string, videoSize: number, postInfo: TikTokDirectPostInfo): Promise<TikTokInitResult> {
  const res = await tiktokRequest<{ data?: { publish_id?: string; upload_url?: string } }>(
    'POST', '/v2/post/publish/video/init/',
    {
      accessToken,
      body: {
        post_info: {
          title: postInfo.caption,
          privacy_level: postInfo.privacyLevel,
          disable_comment: postInfo.disableComment,
          disable_duet: postInfo.disableDuet,
          disable_stitch: postInfo.disableStitch,
          ...(postInfo.coverTimestampMs !== undefined && { video_cover_timestamp_ms: postInfo.coverTimestampMs }),
          brand_content_toggle: postInfo.brandContent,
          brand_organic_toggle: postInfo.brandOrganic,
          is_aigc: postInfo.isAigc,
        },
        source_info: sourceInfo(videoSize),
      },
    },
  )
  if (!res.data?.publish_id) throw new TikTokError('TikTok did not return a publish id.', { status: 502, data: res })
  return { publishId: String(res.data.publish_id), uploadUrl: res.data.upload_url ? String(res.data.upload_url) : null }
}

/** Upload API: sends the video to the creator's TikTok inbox as a draft. */
export async function initTikTokInboxUpload(accessToken: string, videoSize: number): Promise<TikTokInitResult> {
  const res = await tiktokRequest<{ data?: { publish_id?: string; upload_url?: string } }>(
    'POST', '/v2/post/publish/inbox/video/init/',
    { accessToken, body: { source_info: sourceInfo(videoSize) } },
  )
  if (!res.data?.publish_id) throw new TikTokError('TikTok did not return a publish id.', { status: 502, data: res })
  return { publishId: String(res.data.publish_id), uploadUrl: res.data.upload_url ? String(res.data.upload_url) : null }
}

/** Uploads sequential chunks, starting at `offset` bytes. Returns the new offset. */
export async function uploadTikTokChunks(params: {
  uploadUrl: string
  video: Buffer
  mimeType?: string
  offset?: number
  onProgress?: (uploaded: number) => Promise<void> | void
  timeoutMs?: number
}): Promise<number> {
  const total = params.video.length
  const plan = tiktokChunkPlan(total)
  let offset = Math.min(Math.max(params.offset ?? 0, 0), total)
  // Resume on a chunk boundary.
  if (offset > 0) offset = Math.min(Math.floor(offset / plan.chunkSize) * plan.chunkSize, total)
  while (offset < total) {
    const end = Math.min(offset + plan.chunkSize, total)
    const chunk = params.video.subarray(offset, end)
    let res
    try {
      res = await http.put(params.uploadUrl, chunk, {
        headers: {
          'Content-Type': params.mimeType || 'video/mp4',
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${offset}-${end - 1}/${total}`,
        },
        timeout: params.timeoutMs ?? 180_000,
        maxBodyLength: Infinity,
        maxContentLength: 2 * 1024 * 1024,
        validateStatus: (status: number) => status === 200 || status === 201 || status === 206,
      })
    } catch (error) {
      const status = (error as { response?: { status?: number; data?: any } })?.response?.status
      const data = (error as { response?: { data?: any } })?.response?.data
      throw new TikTokError(
        tiktokErrorMessage(String(data?.error?.code || ''), String(data?.error?.message || ''), status),
        { status, data },
      )
    }
    void res
    offset = end
    if (params.onProgress) await params.onProgress(offset)
  }
  return offset
}

// ─── Status ────────────────────────────────────────────────────────────────

export type TikTokPublishStatus = {
  status: string
  failReason: string | null
  uploadedBytes: number
  publicPostIds: string[]
}

export async function getTikTokPublishStatus(accessToken: string, publishId: string): Promise<TikTokPublishStatus> {
  const res = await tiktokRequest<{ data?: any }>('POST', '/v2/post/publish/status/fetch/', {
    accessToken,
    body: { publish_id: publishId },
  })
  const data = res.data ?? {}
  const ids = data.publically_available_post_id ?? data.publicly_available_post_id ?? []
  return {
    status: String(data.status || 'PROCESSING_UPLOAD'),
    failReason: data.fail_reason ? String(data.fail_reason) : null,
    uploadedBytes: Number(data.uploaded_bytes) || 0,
    publicPostIds: Array.isArray(ids) ? ids.map(String) : [],
  }
}

export function tiktokVideoUrl(username: string | null | undefined, postId: string | null | undefined): string | null {
  const handle = String(username || '').replace(/^@/, '').trim()
  return handle && /^[A-Za-z0-9._]{2,64}$/.test(handle) && /^[0-9]{5,25}$/.test(String(postId || ''))
    ? `https://www.tiktok.com/@${handle}/video/${postId}`
    : null
}

export type TikTokDeliveryResult = {
  publishId: string
  externalStatus: 'published' | 'inbox' | 'processing'
  externalUrl?: string
}

/**
 * Full Content Posting delivery: initialize once (persisted by the caller),
 * upload sequential chunks (resuming from the provider's uploaded_bytes),
 * then poll the status with a bounded budget. Returns the state that must be
 * reported; a processing timeout is "processing", never "published".
 */
export async function publishTikTokVideo(params: {
  accessToken: string
  videoUrl: string
  delivery: 'direct' | 'inbox'
  postInfo?: TikTokDirectPostInfo
  creatorUsername?: string | null
  scope: { ownerId: string; cloudName?: string }
  publishId?: string | null
  uploadUrl?: string | null
  offset?: number | null
  downloadVideo?: (url: string, scope: { ownerId: string; cloudName?: string }, max: number) => Promise<{ buffer: Buffer; mimeType: string }>
  onSession?: (session: { publishId: string; uploadUrl: string | null; offset: number }) => Promise<void> | void
  statusChecks?: number
  statusIntervalMs?: number
}): Promise<TikTokDeliveryResult> {
  const download = params.downloadVideo ?? downloadManagedVideo
  const { buffer } = await download(params.videoUrl, params.scope, TIKTOK_MAX_VIDEO_BYTES)

  let publishId = params.publishId ?? null
  let uploadUrl = params.uploadUrl ?? null
  let offset = params.offset ?? 0

  if (!publishId) {
    const init = params.delivery === 'direct'
      ? await initTikTokDirectPost(params.accessToken, buffer.length, params.postInfo ?? {
          caption: '', privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true,
          disableStitch: true, brandContent: false, brandOrganic: false, isAigc: false,
        })
      : await initTikTokInboxUpload(params.accessToken, buffer.length)
    publishId = init.publishId
    uploadUrl = init.uploadUrl
    offset = 0
    if (params.onSession) await params.onSession({ publishId, uploadUrl, offset })
  }

  if (uploadUrl && offset < buffer.length) {
    let resumeAttempts = 0
    while (offset < buffer.length) {
      try {
        offset = await uploadTikTokChunks({
          uploadUrl,
          video: buffer,
          mimeType: 'video/mp4',
          offset,
          onProgress: async uploaded => {
            if (params.onSession) await params.onSession({ publishId: publishId as string, uploadUrl, offset: uploaded })
          },
        })
      } catch {
        resumeAttempts++
        const status = await getTikTokPublishStatus(params.accessToken, publishId).catch(() => null)
        const resumed = Math.max(offset, status?.uploadedBytes ?? 0)
        if (resumeAttempts > 2 || resumed <= offset) {
          throw new TikTokError(
            'The TikTok upload was interrupted. Retry this destination; the existing upload session is reused.',
            { status: 422, data: {} },
          )
        }
        offset = resumed
        if (params.onSession) await params.onSession({ publishId, uploadUrl, offset: resumed })
      }
    }
  }

  const checks = Math.max(1, params.statusChecks ?? Number(process.env.TIKTOK_STATUS_CHECKS || 6))
  const intervalMs = Math.max(0, params.statusIntervalMs ?? Number(process.env.TIKTOK_STATUS_INTERVAL_MS || 4000))
  let status = await getTikTokPublishStatus(params.accessToken, publishId)
  for (let check = 1; check < checks; check++) {
    if (['PUBLISH_COMPLETE', 'SEND_TO_USER_INBOX', 'FAILED'].includes(status.status)) break
    if (intervalMs > 0) await new Promise(resolve => setTimeout(resolve, intervalMs))
    status = await getTikTokPublishStatus(params.accessToken, publishId)
  }

  if (status.status === 'FAILED') {
    throw new TikTokError(
      `TikTok rejected the video${status.failReason ? `: ${status.failReason.slice(0, 160)}` : '.'}`,
      { status: 422, data: {}, code: 'tiktok_publish_failed' },
    )
  }
  if (status.status === 'PUBLISH_COMPLETE') {
    return {
      publishId,
      externalStatus: params.delivery === 'direct' ? 'published' : 'inbox',
      ...(params.delivery === 'direct' && {
        externalUrl: tiktokVideoUrl(params.creatorUsername, status.publicPostIds[0]) ?? undefined,
      }),
    }
  }
  if (status.status === 'SEND_TO_USER_INBOX') return { publishId, externalStatus: 'inbox' }
  return { publishId, externalStatus: 'processing' }
}
