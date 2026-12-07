import { http } from './http'

const LINKEDIN_API = 'https://api.linkedin.com/v2'
const LINKEDIN_AUTH = 'https://www.linkedin.com/oauth/v2'

// ─── Step 1: Generate the OAuth URL the user clicks ─────────────────────────
export function getLinkedInAuthUrl(state: string, appOrigin?: string): string {
  // NOTE: scope set verified against LinkedIn itself (2026-08-05, direct
  // authorization-endpoint probes with client_id 86q9m9ka37vvqo) AND the
  // LinkedIn Developer Console:
  //   openid profile email                      -> LinkedIn "Authorize" page (OK)
  //   + w_member_social                         -> LinkedIn "Authorize" page (OK)
  //   + r_organization_admin                    -> unauthorized_scope_error
  //   + w_organization_social                   -> unauthorized_scope_error
  //   + offline_access                          -> invalid_scope_error
  // The production LinkedIn app is authorized ONLY for the Sign In with
  // LinkedIn using OpenID Connect product (openid profile email) and
  // Share on LinkedIn (w_member_social). Requesting any other scope makes
  // LinkedIn reject the ENTIRE request ("Bummer, something went wrong").
  // Re-add org scopes ONLY after LinkedIn app review grants them and the
  // probe returns the Authorize page without an error.
  const scopes = [
    'openid',
    'profile',
    'email',
    'w_member_social',
  ].join(' ')
  const origin = appOrigin || process.env.NEXT_PUBLIC_APP_URL!
  const redirectUri = `${origin}/api/oauth/linkedin/callback`

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.LINKEDIN_CLIENT_ID!,
    redirect_uri: redirectUri,
    state,
    scope: scopes,
  })

  return `${LINKEDIN_AUTH}/authorization?${params}`
}

// ─── Step 2: Exchange code for tokens ────────────────────────────────────────
export async function exchangeLinkedInCode(code: string): Promise<{
  accessToken: string
  refreshToken?: string
  expiresIn: number
}>;
export async function exchangeLinkedInCode(code: string, appOrigin: string): Promise<{
  accessToken: string
  refreshToken?: string
  expiresIn: number
}>;
export async function exchangeLinkedInCode(code: string, appOrigin?: string): Promise<{
  accessToken: string
  refreshToken?: string
  expiresIn: number
}> {
  const origin = appOrigin || process.env.NEXT_PUBLIC_APP_URL!
  const redirectUri = `${origin}/api/oauth/linkedin/callback`
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: process.env.LINKEDIN_CLIENT_ID!,
    client_secret: process.env.LINKEDIN_CLIENT_SECRET!,
  })

  const res = await http.post(`${LINKEDIN_AUTH}/accessToken`, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })

  return {
    accessToken: res.data.access_token,
    refreshToken: res.data.refresh_token,
    expiresIn: res.data.expires_in,
  }
}

// ─── Step 3: Get the user's own profile (for linking to our User) ─────────────
export async function getLinkedInProfile(accessToken: string): Promise<{
  id: string
  name: string
  email?: string
  picture?: string
}> {
  const res = await http.get(`${LINKEDIN_API}/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const profile = res.data
  if (typeof profile?.sub !== 'string' || !LINKEDIN_MEMBER_ID.test(profile.sub)) {
    throw new Error('LinkedIn did not return a valid member identity')
  }
  return {
    id: profile.sub,
    name: profile.name || 'LinkedIn member',
    email: profile.email,
    picture: profile.picture,
  }
}

// ─── Step 4: Get ALL Pages/Organizations this user admins ────────────────────
// This is the key call — returns whatever pages they manage, not hardcoded ones
export async function getLinkedInAdminPages(accessToken: string): Promise<LinkedInPage[]> {
  // Fetch all organizations where this person has ADMINISTRATOR role
  const res = await http.get(`${LINKEDIN_API}/organizationAcls`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'LinkedIn-Version': '202304',
    },
    params: {
      q: 'roleAssignee',
      role: 'ADMINISTRATOR',
      projection: '(elements*(organization~(id,name,vanityName,logoV2(original~:playbackUrl))))',
      count: 50,
    },
  })

  const elements = (res.data.elements || []) as Array<{
    'organization~'?: {
      id?: string | number
      name?: { localized?: { en_US?: string } } | string
      vanityName?: string
      logoV2?: { 'original~'?: { elements?: Array<{ identifiers?: Array<{ identifier?: string }> }> } }
    }
  }>

  const pages: LinkedInPage[] = elements.map((el) => {
    const org = el['organization~']
    return {
      id: String(org?.id || ''),
      urn: `urn:li:organization:${org?.id}`,
      name: (typeof org?.name === 'string' ? org.name : org?.name?.localized?.en_US) || 'Unnamed Page',
      vanityName: org?.vanityName,
      logoUrl: org?.logoV2?.['original~']?.elements?.[0]?.identifiers?.[0]?.identifier,
    }
  })

  return pages
}

// ─── Post to a LinkedIn Page ─────────────────────────────────────────────────
export async function postToLinkedIn(params: {
  accessToken: string
  organizationUrn: string  // e.g. "urn:li:organization:12345678"
  text: string
  mediaAssets?: string[]   // LinkedIn asset URNs after media upload
}): Promise<string> {
  const body: {
    author: string
    lifecycleState: 'PUBLISHED'
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary: { text: string }
        shareMediaCategory: 'IMAGE' | 'NONE'
        media?: Array<{ status: 'READY'; media: string }>
      }
    }
    visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' }
  } = {
    author: params.organizationUrn,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary: { text: params.text },
        shareMediaCategory: params.mediaAssets?.length ? 'IMAGE' : 'NONE',
        ...(params.mediaAssets?.length && {
          media: params.mediaAssets.map(asset => ({
            status: 'READY',
            media: asset,
          })),
        }),
      },
    },
    visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
  }

  const res = await http.post(`${LINKEDIN_API}/ugcPosts`, body, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
    },
  })

  // Returns the URN of the created post
  return res.headers['x-restli-id'] || res.data.id
}

// ─── Native video (Videos API + versioned Posts API) ───────────────────────

export class LinkedInVideoError extends Error {
  readonly response?: { status: number; data: unknown }
  constructor(message: string, response?: { status: number; data: unknown }) {
    super(message)
    if (response && response.status < 500 && response.status !== 408 && response.status !== 409) {
      this.response = response
    }
  }
}

function linkedInVideoError(error: unknown): LinkedInVideoError {
  const response = (error as { response?: { status?: number; data?: { message?: string; code?: string } } })?.response
  const status = response?.status
  const provider = String(response?.data?.message || '')
  let text: string
  if (status === 401) text = 'LinkedIn rejected the stored authorization. Reconnect the account in Accounts.'
  else if (status === 403) {
    text = 'LinkedIn denied access to video publishing. Reconnect with the Share on LinkedIn (w_member_social) permission and make sure this member owns the video.'
  }
  else if (status === 429) text = 'LinkedIn rate-limited the video upload. Wait a few minutes before retrying.'
  else if (status === 400) text = `LinkedIn rejected the video request${provider ? `: ${provider.slice(0, 160)}` : '.'}`
  else if (status && status >= 500) text = 'LinkedIn is unavailable right now — the request may not have completed. Check the account before retrying.'
  else text = 'LinkedIn could not be reached — the request may not have completed.'
  return new LinkedInVideoError(text, response?.status ? { status: response.status, data: response.data } : undefined)
}

export type LinkedInVideoInstruction = { uploadUrl: string; firstByte: number; lastByte: number }

export type LinkedInVideoUploadState = {
  videoUrn: string
  uploadToken: string
  uploadUrlsExpireAt: number | null
  instructions: LinkedInVideoInstruction[]
  parts: Record<string, string>
  finalized?: boolean
}

export interface LinkedInVideoSession {
  videoUrn: string
  uploadToken: string
  uploadUrlsExpireAt: number | null
  instructions: LinkedInVideoInstruction[]
}

/** Step 1: initialize a multipart video upload for a member. */
export async function initializeLinkedInVideoUpload(
  accessToken: string,
  ownerUrn: string,
  fileSizeBytes: number,
): Promise<LinkedInVideoSession> {
  requireLinkedInMemberUrn(ownerUrn)
  let res
  try {
    res = await withLinkedInRetry(() => http.post(
      `${LINKEDIN_REST}/videos?action=initializeUpload`,
      {
        initializeUploadRequest: {
          owner: ownerUrn,
          fileSizeBytes,
          uploadCaptions: false,
          uploadThumbnail: false,
        },
      },
      { headers: linkedInRestHeaders(accessToken, { 'Content-Type': 'application/json' }) },
    ))
  } catch (error) {
    throw linkedInVideoError(error)
  }
  const value = res.data?.value as {
    video?: string
    uploadToken?: string
    uploadUrlsExpireAt?: number
    uploadInstructions?: Array<{ uploadUrl?: string; firstByte?: number; lastByte?: number }>
  } | undefined
  if (!value?.video || !value.uploadToken || !Array.isArray(value.uploadInstructions) || !value.uploadInstructions.length) {
    throw new LinkedInVideoError('LinkedIn did not return a video upload session.', { status: 502, data: res.data })
  }
  return {
    videoUrn: String(value.video),
    uploadToken: String(value.uploadToken),
    uploadUrlsExpireAt: typeof value.uploadUrlsExpireAt === 'number' ? value.uploadUrlsExpireAt : null,
    instructions: value.uploadInstructions.map(instruction => ({
      uploadUrl: String(instruction.uploadUrl),
      firstByte: Number(instruction.firstByte),
      lastByte: Number(instruction.lastByte),
    })),
  }
}

/** Step 2: PUT one part; returns the ETag used as uploadedPartId. */
export async function uploadLinkedInVideoPart(
  accessToken: string,
  uploadUrl: string,
  bytes: Uint8Array,
): Promise<string> {
  let res
  try {
    res = await withLinkedInRetry(() => http.put(uploadUrl, bytes, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/octet-stream',
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 180_000,
    }))
  } catch (error) {
    throw linkedInVideoError(error)
  }
  const etag = res.headers?.etag || res.headers?.ETag
  if (typeof etag !== 'string' || !etag.replace(/"/g, '')) {
    throw new LinkedInVideoError('LinkedIn did not return an ETag for an uploaded video part.', { status: 502, data: res.data })
  }
  return etag.replace(/"/g, '')
}

/** Step 3: finalize the multipart upload (idempotent; safe to retry). */
export async function finalizeLinkedInVideoUpload(
  accessToken: string,
  session: LinkedInVideoSession,
  uploadedPartIds: string[],
): Promise<void> {
  try {
    await withLinkedInRetry(() => http.post(
      `${LINKEDIN_REST}/videos?action=finalizeUpload`,
      {
        finalizeUploadRequest: {
          video: session.videoUrn,
          uploadToken: session.uploadToken,
          uploadedPartIds,
        },
      },
      { headers: linkedInRestHeaders(accessToken, { 'Content-Type': 'application/json' }) },
    ))
  } catch (error) {
    throw linkedInVideoError(error)
  }
}

export type LinkedInVideoStatus = {
  status: string
  processingFailureReason: string | null
  durationMs: number | null
}

/** Step 4: read processing status of the uploaded video asset. */
export async function getLinkedInVideoStatus(accessToken: string, videoUrn: string): Promise<LinkedInVideoStatus> {
  let res
  try {
    res = await withLinkedInRetry(() => http.get(
      `${LINKEDIN_REST}/videos/${encodeURIComponent(videoUrn)}`,
      { headers: linkedInRestHeaders(accessToken) },
    ))
  } catch (error) {
    throw linkedInVideoError(error)
  }
  return {
    status: String(res.data?.status || 'PROCESSING'),
    processingFailureReason: res.data?.processingFailureReason ? String(res.data.processingFailureReason) : null,
    durationMs: typeof res.data?.duration === 'number' ? res.data.duration : null,
  }
}

/** Bounded processing wait: a few reads, never an unbounded poll. */
export async function waitForLinkedInVideo(params: {
  accessToken: string
  videoUrn: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<LinkedInVideoStatus> {
  const attempts = Math.max(1, params.attempts ?? Number(process.env.LINKEDIN_VIDEO_CHECKS || 10))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.LINKEDIN_VIDEO_INTERVAL_MS || 5000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let status = await getLinkedInVideoStatus(params.accessToken, params.videoUrn)
  for (let check = 1; check < attempts; check++) {
    if (status.status === 'AVAILABLE' || status.status === 'PROCESSING_FAILED') return status
    await sleep(intervalMs)
    status = await getLinkedInVideoStatus(params.accessToken, params.videoUrn)
  }
  return status
}

export interface LinkedInPage {
  id: string
  urn: string
  name: string
  vanityName?: string
  logoUrl?: string
}

// ─── Member (personal profile) publishing ───────────────────────────────────
// The production LinkedIn app is approved for "Share on LinkedIn"
// (w_member_social) only. Personal publishing uses the versioned REST API:
//   POST /rest/posts            (create a post as urn:li:person:{sub})
//   POST /rest/images           (initialize an image upload)
//   PUT  <uploadUrl>            (binary upload)
// Organization scopes are NOT approved; page publishing stays behind that gate.

// LINKEDIN_REST_ORIGIN is a local-fixture override; production uses api.linkedin.com.
const LINKEDIN_REST_ORIGIN = process.env.LINKEDIN_REST_ORIGIN || 'https://api.linkedin.com'
const LINKEDIN_REST = `${LINKEDIN_REST_ORIGIN}/rest`
const LINKEDIN_MEMBER_ID = /^[A-Za-z0-9_-]+$/
const LINKEDIN_MEMBER_URN = /^urn:li:person:[A-Za-z0-9_-]+$/

// Active through November 2027 per LinkedIn's Marketing API migration table.
export const DEFAULT_LINKEDIN_API_VERSION = '202611'

export function linkedInApiVersion(configured = process.env.LINKEDIN_API_VERSION): string {
  const version = configured?.trim() || DEFAULT_LINKEDIN_API_VERSION
  if (!/^20\d{2}(0[1-9]|1[0-2])$/.test(version)) throw new Error('Invalid LinkedIn API version configuration')
  // The releases before January 2026 have been sunset by LinkedIn.
  return version < '202601' ? DEFAULT_LINKEDIN_API_VERSION : version
}

export function getLinkedInMemberUrn(memberId: string): string {
  if (LINKEDIN_MEMBER_URN.test(memberId)) return memberId
  if (!LINKEDIN_MEMBER_ID.test(memberId)) throw new Error('Reconnect LinkedIn to refresh your member identity')
  return `urn:li:person:${memberId}`
}

function requireLinkedInMemberUrn(urn: string): void {
  if (!LINKEDIN_MEMBER_URN.test(urn)) throw new Error('LinkedIn requires a valid personal-profile author')
}

function linkedInRestHeaders(accessToken: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'LinkedIn-Version': linkedInApiVersion(),
    'X-Restli-Protocol-Version': '2.0.0',
    ...extra,
  }
}

/** True for failures worth retrying (rate limit, 5xx, network). */
export function isLinkedInRetryable(err: unknown): boolean {
  const e = err as { response?: { status?: number }; code?: string }
  const status = e?.response?.status
  if (typeof status === 'number') return status === 429 || status >= 500
  // No response at all: timeout / connection reset / DNS
  return !!e && !e.response
}

export async function withLinkedInRetry<T>(
  fn: () => Promise<T>,
  {
    attempts = 3,
    baseDelayMs = 400,
    retryIf = isLinkedInRetryable,
  }: {
    attempts?: number
    baseDelayMs?: number
    retryIf?: (err: unknown) => boolean
  } = {}
): Promise<T> {
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (attempt === attempts || !retryIf(err)) throw err
      const retryAfter = Number(
        (err as { response?: { headers?: Record<string, string> } })?.response?.headers?.['retry-after']
      )
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 10_000)
        : baseDelayMs * 2 ** (attempt - 1)
      await new Promise((r) => setTimeout(r, delay))
    }
  }
  throw lastError
}

/**
 * The request may or may not have created a post (5xx or no response at all).
 * Retrying it can double-publish, so the publisher marks the target FAILED and
 * asks a human to verify on LinkedIn before re-queueing.
 */
export class LinkedInAmbiguousError extends Error {
  readonly ambiguous = true
  constructor(message: string, readonly missingId = false) {
    super(message)
    this.name = 'LinkedInAmbiguousError'
  }
}

function isAmbiguousPublishFailure(err: unknown): boolean {
  const e = err as { response?: { status?: number }; code?: string }
  const status = e?.response?.status
  if (typeof status === 'number') return status >= 500
  // No response: timeout, connection reset, DNS — the server may have accepted it.
  return !!e && !e.response
}

export interface LinkedInImageUpload {
  uploadUrl: string
  imageUrn: string
}

/** Step 1 of image publishing: ask LinkedIn where to PUT the bytes. */
export async function initializeLinkedInImageUpload(
  accessToken: string,
  ownerUrn: string
): Promise<LinkedInImageUpload> {
  requireLinkedInMemberUrn(ownerUrn)
  const headers = linkedInRestHeaders(accessToken, { 'Content-Type': 'application/json' })
  const res = await withLinkedInRetry(() =>
    http.post(
      `${LINKEDIN_REST}/images?action=initializeUpload`,
      { initializeUploadRequest: { owner: ownerUrn } },
      { headers }
    )
  )
  const value = res.data?.value as { uploadUrl?: string; image?: string } | undefined
  if (!value?.uploadUrl || !value?.image) {
    throw new Error('LinkedIn did not return an image upload URL')
  }
  return { uploadUrl: value.uploadUrl, imageUrn: value.image }
}

/** Step 2: PUT the bytes to the pre-signed URL. */
export async function uploadLinkedInImage(
  accessToken: string,
  uploadUrl: string,
  bytes: Uint8Array,
  contentType: string
): Promise<void> {
  await withLinkedInRetry(() =>
    http.put(uploadUrl, bytes, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': contentType || 'application/octet-stream',
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    })
  )
}

/**
 * Publish as a member (personal profile). Returns the created post URN.
 * Text is required by LinkedIn; images are optional (one image supported here).
 */
export async function postToLinkedInMember(params: {
  accessToken: string
  authorUrn: string
  text: string
  imageUrn?: string
  videoUrn?: string
  videoTitle?: string
}): Promise<string> {
  requireLinkedInMemberUrn(params.authorUrn)
  if (!params.text?.trim() && !params.imageUrn && !params.videoUrn) {
    throw new Error('LinkedIn requires text or an image')
  }

  const body: Record<string, unknown> = {
    author: params.authorUrn,
    commentary: params.text ?? '',
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  }
  if (params.imageUrn) {
    body.content = { media: { id: params.imageUrn } }
  } else if (params.videoUrn) {
    body.content = {
      media: {
        id: params.videoUrn,
        ...(params.videoTitle?.trim() && { title: params.videoTitle.trim().slice(0, 200) }),
      },
    }
  }

  const headers = linkedInRestHeaders(params.accessToken, { 'Content-Type': 'application/json' })
  let res
  try {
    // Only 429 is safe to retry: it means the request was rejected before any
    // post existed. 5xx / timeouts are ambiguous (the post may already exist).
    res = await withLinkedInRetry(
      () =>
        http.post(`${LINKEDIN_REST}/posts`, body, { headers }),
      { retryIf: (err) => (err as { response?: { status?: number } })?.response?.status === 429 }
    )
  } catch (err) {
    if (isAmbiguousPublishFailure(err)) {
      const detail = (err as { message?: string })?.message || 'no response'
      throw new LinkedInAmbiguousError(
        `LinkedIn publish outcome unknown (${detail}) — verify on LinkedIn before retrying to avoid a duplicate`
      )
    }
    throw err
  }

  const id =
    (res.headers?.['x-restli-id'] as string | undefined) ||
    (res.headers?.['X-RestLi-Id'] as string | undefined) ||
    (res.data?.id as string | undefined)
  if (!id) {
    // Accepted without an identifier: the write may have happened, so the caller
    // must treat this as an ambiguous outcome, never as a normal retryable failure.
    throw new LinkedInAmbiguousError(
      'LinkedIn accepted the post but returned no post id — verify on LinkedIn before retrying',
      true,
    )
  }
  return id
}
