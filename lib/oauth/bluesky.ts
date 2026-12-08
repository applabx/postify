import { http } from './http'

/**
 * Bluesky native video via the official video service.
 *
 * Flow (verified against docs.bsky.app, 2026-12):
 * - Check `com.atproto.server.getSession` for emailConfirmed and the PDS DID
 *   document (`#atproto_pds`).
 * - Check `app.bsky.video.getUploadLimits` (service token, aud
 *   did:web:video.bsky.app).
 * - Upload to `https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did&name`
 *   with a service token whose audience is the account's PDS and whose scope is
 *   `com.atproto.repo.uploadBlob` (30 min expiry).
 * - Poll `app.bsky.video.getJobStatus` until the job returns a BlobRef. A BlobRef
 *   may be returned alongside an error (`already_exists`), so check it first.
 * - Embed the BlobRef as `app.bsky.embed.video` with optional alt + aspectRatio.
 *
 * Limits from the official clients: MP4 upload, 10 minutes, 300 MB (decimal);
 * Postify keeps its 90 MiB upload cap. Bluesky-hosted accounts need a verified
 * email; the video service enforces per-account daily video/byte limits.
 */

export const BLUESKY_VIDEO_SERVICE_DID = process.env.BLUESKY_VIDEO_SERVICE_DID || 'did:web:video.bsky.app'
export const BLUESKY_VIDEO_MAX_SECONDS = 600
export const BLUESKY_VIDEO_MAX_BYTES = 300_000_000
export const BLUESKY_ALT_MAX = 2000
export const BLUESKY_TEXT_LIMIT = 300

export type BlueskyVideoErrorCode = 'reauth' | 'email_unverified' | 'upload_limit' | 'rate_limit' | 'processing' | 'invalid' | 'unknown'

export class BlueskyVideoError extends Error {
  readonly code: BlueskyVideoErrorCode
  readonly status?: number
  constructor(code: BlueskyVideoErrorCode, message: string, status?: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

const apiOrigin = () => (process.env.BLUESKY_API_ORIGIN || 'https://bsky.social').replace(/\/+$/, '')
const videoOrigin = () => (process.env.BLUESKY_VIDEO_ORIGIN || 'https://video.bsky.app').replace(/\/+$/, '')

export function blueskyApiOrigin(): string {
  return apiOrigin()
}

function providerMessage(error: unknown): string {
  const data = (error as { response?: { data?: { message?: string; error?: string } } })?.response?.data
  return String(data?.message || data?.error || '')
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status
}

function videoError(status: number | undefined, provider: string): BlueskyVideoError {
  if (status === 401 || status === 403) {
    return new BlueskyVideoError('reauth', 'Bluesky rejected the stored session. Reconnect the account in Accounts.', status)
  }
  if (status === 429) {
    return new BlueskyVideoError('rate_limit', 'Bluesky rate-limited this video request. Wait a few minutes before retrying.', status)
  }
  if (status === 400) {
    const detail = provider ? `: ${provider.slice(0, 200)}` : '.'
    if (/email/i.test(provider) && /verif/i.test(provider)) {
      return new BlueskyVideoError('email_unverified', 'Bluesky requires a verified email before accepting video uploads. Verify the email on your Bluesky account, then try again.', status)
    }
    if (/limit|quota|daily/i.test(provider)) {
      return new BlueskyVideoError('upload_limit', `Bluesky declined this video upload${detail}`, status)
    }
    return new BlueskyVideoError('invalid', `Bluesky rejected the video request${detail}`, status)
  }
  if (status && status >= 500) {
    return new BlueskyVideoError('unknown', 'The Bluesky video service is unavailable right now. The video was not published; retrying is safe.', status)
  }
  return new BlueskyVideoError('unknown', 'Bluesky could not be reached. The video was not published; retrying is safe.', status)
}

export type BlueskySession = {
  did: string
  handle: string
  emailConfirmed?: boolean
  pdsHost: string
}

type DidDoc = {
  service?: Array<{ id?: string; serviceEndpoint?: string }>
  services?: Array<{ id?: string; serviceEndpoint?: string }>
}

export function pdsHostFromDidDoc(doc: unknown, fallbackHost: string): string {
  const didDoc = doc as DidDoc | null | undefined
  const services = didDoc?.service ?? didDoc?.services ?? []
  const pds = services.find(service => typeof service?.id === 'string' && service.id.endsWith('#atproto_pds'))
  if (pds?.serviceEndpoint) {
    try {
      const url = new URL(String(pds.serviceEndpoint))
      if (url.protocol === 'https:' || url.hostname === '127.0.0.1') return url.host
    } catch {
      // Fall through to the configured PDS host.
    }
  }
  return fallbackHost
}

export function didWebForHost(host: string): string {
  return `did:web:${host.replace(/:/g, '%3A')}`
}

export async function getBlueskySession(accessJwt: string): Promise<BlueskySession> {
  let res
  try {
    res = await http.get(`${apiOrigin()}/xrpc/com.atproto.server.getSession`, {
      headers: { Authorization: `Bearer ${accessJwt}` },
      timeout: 20_000,
    })
  } catch (error) {
    throw videoError(statusOf(error), providerMessage(error))
  }
  const data = res.data as { did?: string; handle?: string; emailConfirmed?: boolean; didDoc?: unknown }
  if (!data?.did) throw new BlueskyVideoError('unknown', 'Bluesky returned no session identity.', 502)
  const fallbackHost = new URL(apiOrigin()).host
  return {
    did: String(data.did),
    handle: String(data.handle || ''),
    emailConfirmed: typeof data.emailConfirmed === 'boolean' ? data.emailConfirmed : undefined,
    pdsHost: pdsHostFromDidDoc(data.didDoc, fallbackHost),
  }
}

export async function getBlueskyServiceToken(params: {
  accessJwt: string
  aud: string
  lxm: string
  expSeconds?: number
}): Promise<string> {
  let res
  try {
    res = await http.get(`${apiOrigin()}/xrpc/com.atproto.server.getServiceAuth`, {
      headers: { Authorization: `Bearer ${params.accessJwt}` },
      params: {
        aud: params.aud,
        lxm: params.lxm,
        exp: Math.floor(Date.now() / 1000) + (params.expSeconds ?? 60),
      },
      timeout: 20_000,
    })
  } catch (error) {
    throw videoError(statusOf(error), providerMessage(error))
  }
  const token = (res.data as { token?: string })?.token
  if (!token) throw new BlueskyVideoError('unknown', 'Bluesky did not return a service token.', 502)
  return token
}

export type BlueskyVideoLimits = {
  canUpload: boolean
  remainingDailyVideos?: number
  remainingDailyBytes?: number
  message?: string
  error?: string
}

export async function getBlueskyVideoLimits(accessJwt: string): Promise<BlueskyVideoLimits> {
  const token = await getBlueskyServiceToken({
    accessJwt,
    aud: BLUESKY_VIDEO_SERVICE_DID,
    lxm: 'app.bsky.video.getUploadLimits',
  })
  let res
  try {
    res = await http.get(`${videoOrigin()}/xrpc/app.bsky.video.getUploadLimits`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 20_000,
    })
  } catch (error) {
    throw videoError(statusOf(error), providerMessage(error))
  }
  const data = res.data as BlueskyVideoLimits
  return {
    canUpload: data?.canUpload === true,
    remainingDailyVideos: Number.isFinite(Number(data?.remainingDailyVideos)) ? Number(data.remainingDailyVideos) : undefined,
    remainingDailyBytes: Number.isFinite(Number(data?.remainingDailyBytes)) ? Number(data.remainingDailyBytes) : undefined,
    message: data?.message ? String(data.message) : undefined,
    error: data?.error ? String(data.error) : undefined,
  }
}

export type BlueskyVideoJob = {
  jobId: string
  did?: string
  state: string
  progress?: number
  blob?: unknown
  error?: string
  message?: string
  failureCode?: string
}

function normalizeJob(raw: unknown): BlueskyVideoJob {
  const job = raw as Partial<BlueskyVideoJob> | null | undefined
  if (!job?.jobId || !job.state) {
    throw new BlueskyVideoError('unknown', 'Bluesky returned no video processing job.', 502)
  }
  return {
    jobId: String(job.jobId),
    did: job.did ? String(job.did) : undefined,
    state: String(job.state).toUpperCase(),
    progress: Number.isFinite(Number(job.progress)) ? Number(job.progress) : undefined,
    blob: job.blob,
    error: job.error ? String(job.error) : undefined,
    message: job.message ? String(job.message) : undefined,
    failureCode: job.failureCode ? String(job.failureCode) : undefined,
  }
}

export function blueskyJobFailed(job: BlueskyVideoJob): boolean {
  return job.state === 'JOB_STATE_FAILED'
}

export function blueskyJobBlob(job: BlueskyVideoJob): unknown | null {
  return job.blob ?? null
}

export function blueskyJobFailureMessage(job: BlueskyVideoJob): string {
  const reason = job.failureCode || job.error || job.message || job.state
  return `Bluesky could not process this video${reason ? `: ${String(reason).slice(0, 160)}` : '.'}`
}

export async function uploadBlueskyVideo(params: {
  accessJwt: string
  session: BlueskySession
  buffer: Buffer
  filename: string
}): Promise<BlueskyVideoJob> {
  if (params.session.emailConfirmed === false) {
    throw new BlueskyVideoError('email_unverified', 'Bluesky requires a verified email before accepting video uploads. Verify the email on your Bluesky account, then try again.')
  }
  const token = await getBlueskyServiceToken({
    accessJwt: params.accessJwt,
    aud: didWebForHost(params.session.pdsHost),
    lxm: 'com.atproto.repo.uploadBlob',
    expSeconds: 1800,
  })
  const url = new URL(`${videoOrigin()}/xrpc/app.bsky.video.uploadVideo`)
  url.searchParams.set('did', params.session.did)
  url.searchParams.set('name', params.filename)
  let res
  try {
    res = await http.post(url.toString(), params.buffer, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(params.buffer.length),
      },
      timeout: 5 * 60_000,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    })
  } catch (error) {
    throw videoError(statusOf(error), providerMessage(error))
  }
  const job = normalizeJob((res.data as { jobStatus?: unknown })?.jobStatus)
  return job
}

export async function getBlueskyVideoJob(accessJwt: string, jobId: string): Promise<BlueskyVideoJob> {
  const token = await getBlueskyServiceToken({
    accessJwt,
    aud: BLUESKY_VIDEO_SERVICE_DID,
    lxm: 'app.bsky.video.getJobStatus',
  })
  let res
  try {
    res = await http.get(`${videoOrigin()}/xrpc/app.bsky.video.getJobStatus`, {
      headers: { Authorization: `Bearer ${token}` },
      params: { jobId },
      timeout: 20_000,
    })
  } catch (error) {
    // A job that already exists can answer with already_exists + a BlobRef.
    const body = (error as { response?: { data?: { jobStatus?: unknown } } })?.response?.data
    if (body?.jobStatus) return normalizeJob(body.jobStatus)
    throw videoError(statusOf(error), providerMessage(error))
  }
  return normalizeJob((res.data as { jobStatus?: unknown })?.jobStatus)
}

export async function waitForBlueskyVideo(params: {
  accessJwt: string
  jobId: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<BlueskyVideoJob> {
  const attempts = Math.max(1, params.attempts ?? Number(process.env.BLUESKY_VIDEO_POLL_ATTEMPTS || 6))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.BLUESKY_VIDEO_POLL_INTERVAL_MS || 5000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let job = await getBlueskyVideoJob(params.accessJwt, params.jobId)
  for (let check = 1; check < attempts; check++) {
    if (job.blob || blueskyJobFailed(job)) return job
    await sleep(intervalMs)
    job = await getBlueskyVideoJob(params.accessJwt, params.jobId)
  }
  return job
}

export function blueskyAspectRatio(width?: number | null, height?: number | null): { width: number; height: number } | undefined {
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined
  return { width, height }
}

export function blueskyPostUrl(uri: unknown, handle?: string | null): string | null {
  if (typeof uri !== 'string') return null
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9]+)$/.exec(uri)
  if (!match) return null
  const actor = String(handle || '').replace(/^@/, '').trim()
  const safeActor = /^[A-Za-z0-9.-]+$/.test(actor) ? actor : match[1]
  return `https://bsky.app/profile/${encodeURIComponent(safeActor)}/post/${match[2]}`
}
