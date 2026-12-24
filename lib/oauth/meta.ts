import { http } from './http'

// Graph API version is configurable so a deprecated version can be raised
// without a code change. v19.0 is past its support window; v23.0 is current.
export const META_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v23.0'
// META_GRAPH_ORIGIN is a local-fixture override; production uses graph.facebook.com.
export const META_GRAPH_ORIGIN = process.env.META_GRAPH_ORIGIN || 'https://graph.facebook.com'
const META_GRAPH = `${META_GRAPH_ORIGIN}/${META_GRAPH_VERSION}`
const META_AUTH = 'https://www.facebook.com/dialog/oauth'

// ─── Step 1: Auth URL ─────────────────────────────────────────────────────────
export function getMetaAuthUrl(state: string, appOrigin?: string): string {
  // Pages + Instagram only. Groups permissions are dead (Meta removed the
  // Groups API) and Threads needs its own OAuth flow — requesting either makes
  // Meta reject the whole dialog for apps that do not hold them.
  const scopes = [
    'pages_manage_posts',
    'pages_read_engagement',
    'pages_show_list',
    'instagram_basic',
    'instagram_content_publish',
    'business_management',
    'public_profile',
    'email',
  ].join(',')
  const origin = appOrigin || process.env.NEXT_PUBLIC_APP_URL!
  const redirectUri = `${origin}/api/oauth/meta/callback`

  const params = new URLSearchParams({
    client_id: process.env.META_CLIENT_ID!,
    redirect_uri: redirectUri,
    scope: scopes,
    response_type: 'code',
    state,
  })

  return `${META_AUTH}?${params}`
}

// ─── Step 2: Exchange code ────────────────────────────────────────────────────
export async function exchangeMetaCode(code: string): Promise<{
  accessToken: string
  expiresIn: number
}>;
export async function exchangeMetaCode(code: string, appOrigin: string): Promise<{
  accessToken: string
  expiresIn: number
}>;
export async function exchangeMetaCode(code: string, appOrigin?: string): Promise<{
  accessToken: string
  expiresIn: number
}> {
  const origin = appOrigin || process.env.NEXT_PUBLIC_APP_URL!
  const redirectUri = `${origin}/api/oauth/meta/callback`
  const res = await http.get(`${META_GRAPH}/oauth/access_token`, {
    params: {
      client_id: process.env.META_CLIENT_ID!,
      client_secret: process.env.META_CLIENT_SECRET!,
      redirect_uri: redirectUri,
      code,
    },
  })
  return { accessToken: res.data.access_token, expiresIn: res.data.expires_in }
}

// ─── Step 3: Get long-lived token (60 days vs 1 hour) ────────────────────────
export async function getLongLivedToken(shortToken: string): Promise<string> {
  const res = await http.get(`${META_GRAPH}/oauth/access_token`, {
    params: {
      grant_type: 'fb_exchange_token',
      client_id: process.env.META_CLIENT_ID!,
      client_secret: process.env.META_CLIENT_SECRET!,
      fb_exchange_token: shortToken,
    },
  })
  return res.data.access_token
}

interface MetaPageResponse {
  data: Array<{
    id: string
    name: string
    category?: string
    picture?: { data?: { url?: string } }
    access_token?: string
    tasks?: string[]
    instagram_business_account?: { id?: string; username?: string }
  }>
  paging?: { next?: string; cursors?: { after?: string } }
}

/** Read the Page list using opaque cursors against the fixed Graph endpoint. */
export async function getFacebookPages(userToken: string, pageToFind?: string): Promise<FacebookPage[]> {
  const pages = new Map<string, FacebookPage>()
  const cursors = new Set<string>()
  let after: string | undefined
  const signal = AbortSignal.timeout(15_000)
  for (let request = 0; request < 20; request++) {
    const { data } = await http.get<MetaPageResponse>(`${META_GRAPH}/me/accounts`, {
      headers: { Authorization: `Bearer ${userToken}` },
      params: {
        fields: 'id,name,category,picture,access_token,tasks,instagram_business_account{id,username}',
        limit: 50,
        after,
      },
      maxRedirects: 0,
      signal,
    })
    if (!Array.isArray(data.data)) throw new Error('Meta did not return a Page list')
    for (const page of data.data) {
      if (!/^[0-9]+$/.test(page.id) || !page.name) continue
      pages.set(page.id, {
        id: page.id,
        name: page.name,
        category: page.category,
        pictureUrl: page.picture?.data?.url,
        pageAccessToken: page.access_token,
        pageAccessAvailable: Boolean(page.access_token),
        tasks: page.tasks,
        canPublish: page.tasks?.some(task => task === 'CREATE_CONTENT' || task === 'PROFILE_PLUS_CREATE_CONTENT'),
        instagramAccountId: page.instagram_business_account?.id,
        instagramUsername: page.instagram_business_account?.username,
      })
    }
    if (!data.paging?.next || (pageToFind && pages.has(pageToFind))) return [...pages.values()]
    after = data.paging.cursors?.after
    if (!after || cursors.has(after)) throw new Error('Meta returned incomplete Page pagination')
    cursors.add(after)
  }
  throw new Error('Meta returned more Pages than can be displayed safely')
}

export interface MetaTokenInfo {
  is_valid: boolean
  expires_at?: number
  data_access_expires_at?: number
  scopes?: string[]
  granular_scopes?: { scope: string; target_ids: string[] }[]
  profile_id?: string
}

/** Return an allowlisted token inspection result; the raw Graph response stays private. */
export async function getMetaTokenInfo(token: string, {
  appId = process.env.META_CLIENT_ID,
  appSecret = process.env.META_CLIENT_SECRET,
} = {}): Promise<MetaTokenInfo> {
  if (!appId || !appSecret) throw new Error('Meta token verification is not configured')
  const response = await http.get<{ data?: MetaTokenInfo }>(`${META_GRAPH}/debug_token`, {
    headers: { Authorization: `Bearer ${appId}|${appSecret}` },
    params: { input_token: token },
    timeout: 8000,
    maxRedirects: 0,
  })
  const info = response.data.data
  if (!info || typeof info.is_valid !== 'boolean') throw new Error('Meta did not return token validity')
  return {
    is_valid: info.is_valid,
    expires_at: Number.isSafeInteger(info.expires_at) ? info.expires_at : undefined,
    data_access_expires_at: Number.isSafeInteger(info.data_access_expires_at) ? info.data_access_expires_at : undefined,
    scopes: Array.isArray(info.scopes) ? info.scopes.filter(scope => typeof scope === 'string') : undefined,
    granular_scopes: Array.isArray(info.granular_scopes) ? info.granular_scopes
      .filter(grant => typeof grant?.scope === 'string')
      .map(grant => ({ scope: grant.scope, target_ids: Array.isArray(grant.target_ids) ? grant.target_ids.flatMap(id => typeof id === 'string' || typeof id === 'number' ? [String(id)] : []) : [] })) : undefined,
    profile_id: typeof info.profile_id === 'string' ? info.profile_id : undefined,
  }
}

export function getMetaEffectiveExpiry(info: MetaTokenInfo): Date | null {
  const times = [info.expires_at, info.data_access_expires_at]
    .filter((time): time is number => time !== undefined && time > 0 && time <= 8_640_000_000_000)
  return times.length > 0 ? new Date(Math.min(...times) * 1000) : null
}

// ─── Step 5: Get all Groups this user manages ────────────────────────────────
export async function getFacebookGroups(userToken: string): Promise<FacebookGroup[]> {
  const res = await http.get(`${META_GRAPH}/me/groups`, {
    params: {
      access_token: userToken,
      fields: 'id,name,privacy,picture',
      admin_only: true, // Only groups where user is admin
    },
  })

  const groups = (res.data.data || []) as Array<{
    id: string
    name: string
    privacy: string
    picture?: { data?: { url?: string } }
  }>

  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    privacy: g.privacy,
    pictureUrl: g.picture?.data?.url,
  }))
}

// ─── Step 6: Get Instagram account linked to a Facebook Page ─────────────────
interface InstagramAccount {
  id: string
  name?: string
  username: string
  profile_picture_url?: string
}

export async function getInstagramAccount(pageId: string, pageToken: string): Promise<InstagramAccount | null> {
  const res = await http.get<{ instagram_business_account?: InstagramAccount }>(`${META_GRAPH}/${encodeURIComponent(pageId)}`, {
    headers: { Authorization: `Bearer ${pageToken}` },
    params: { fields: 'instagram_business_account{id,name,username,profile_picture_url}' },
    timeout: 8000,
    maxRedirects: 0,
  })
  return res.data.instagram_business_account || null
}

// ─── Step 7: Get Threads profile ─────────────────────────────────────────────
export async function getThreadsProfile(accessToken: string) {
  const res = await http.get(`https://graph.threads.net/v1.0/me`, {
    params: { access_token: accessToken, fields: 'id,name,username,threads_profile_picture_url' },
  })
  return res.data
}

// ──────────────────────────────────────────────────────────────────────────────
// POST FUNCTIONS
// ──────────────────────────────────────────────────────────────────────────────

type DispatchPublication = (send: () => Promise<string>) => Promise<string>

// ─── Instagram Errors and Containers ───────────────────────────────────────

/** Actionable Instagram failure; 4xx responses stay definitive for the publisher. */
export class InstagramApiError extends Error {
  readonly response?: { status: number; data: unknown }

  constructor(message: string, response?: { status: number; data: unknown }) {
    super(message)
    if (response && response.status < 500 && response.status !== 408 && response.status !== 409) {
      this.response = response
    }
  }
}

function instagramError(error: unknown): InstagramApiError {
  const response = (error as { response?: { status?: number; data?: { error?: { code?: number; error_subcode?: number; message?: string } } } })?.response
  const status = response?.status ?? 0
  const code = response?.data?.error?.code
  const subcode = response?.data?.error?.error_subcode
  const message = String(response?.data?.error?.message || '')
  let text: string
  if (code === 190) text = 'Instagram rejected the stored authorization. Reconnect the account in Accounts.'
  else if (subcode === 36003 || /aspect ratio/i.test(message)) text = 'Instagram rejected the Reel aspect ratio. Use a 9:16 vertical video (accepted range 0.01:1 to 10:1).'
  else if (/duration|too short|too long/i.test(message)) text = 'Instagram rejected the Reel duration. It must be between 3 seconds and 15 minutes.'
  else if (/file size|too large|size of the file/i.test(message)) text = 'Instagram rejected the file size. Reels may be up to 300 MB; Postify uploads are limited to 90 MiB.'
  else if (/publishing limit|content_publishing_limit|maximum number of posts|24 hours/i.test(message)) {
    text = 'This Instagram account reached its 24-hour publishing limit. Try again later.'
  }
  else if (code === 4 || code === 17 || code === 32 || code === 613 || /rate limit|too many/i.test(message)) {
    text = 'Instagram rate-limited this request. Wait a few minutes before retrying.'
  }
  else if (status >= 500) text = 'Instagram is unavailable right now — the Reel may not have been published. Check the account before retrying.'
  else text = `Instagram rejected the Reel${message ? `: ${message.slice(0, 160)}` : '.'}`
  return new InstagramApiError(text, response?.status ? { status: response.status, data: response.data } : undefined)
}

/** Creates a Reels media container (media_type=REELS) and returns its id. */
export async function createInstagramReelContainer(params: {
  igAccountId: string
  pageAccessToken: string
  videoUrl: string
  caption: string
  shareToFeed?: boolean
  coverUrl?: string
}): Promise<string> {
  try {
    const res = await http.post(`${META_GRAPH}/${params.igAccountId}/media`, {
      media_type: 'REELS',
      video_url: params.videoUrl,
      caption: params.caption,
      ...(params.shareToFeed !== undefined && { share_to_feed: params.shareToFeed }),
      ...(params.coverUrl && { cover_url: params.coverUrl }),
      access_token: params.pageAccessToken,
    })
    if (!res.data?.id) throw new InstagramApiError('Instagram created no Reels container.', { status: 502, data: res.data })
    return String(res.data.id)
  } catch (error) {
    if (error instanceof InstagramApiError) throw error
    throw instagramError(error)
  }
}

/** Media container status: EXPIRED, ERROR, FINISHED, IN_PROGRESS, PUBLISHED. */
export async function getInstagramContainerStatus(params: {
  containerId: string
  pageAccessToken: string
}): Promise<string> {
  try {
    const res = await http.get(`${META_GRAPH}/${params.containerId}`, {
      params: { fields: 'status_code', access_token: params.pageAccessToken },
    })
    return String(res.data?.status_code || 'IN_PROGRESS').toUpperCase()
  } catch (error) {
    throw instagramError(error)
  }
}

export async function publishInstagramContainer(params: {
  igAccountId: string
  pageAccessToken: string
  containerId: string
}): Promise<string> {
  try {
    const res = await http.post(`${META_GRAPH}/${params.igAccountId}/media_publish`, {
      creation_id: params.containerId,
      access_token: params.pageAccessToken,
    })
    if (!res.data?.id) throw new InstagramApiError('Instagram published no media id for the Reel.', { status: 502, data: res.data })
    return String(res.data.id)
  } catch (error) {
    if (error instanceof InstagramApiError) throw error
    throw instagramError(error)
  }
}

/** Bounded polling until the container is ready, fails or the budget expires. */
export async function waitForInstagramContainer(params: {
  containerId: string
  pageAccessToken: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<string> {
  const attempts = Math.max(1, params.attempts ?? Number(process.env.INSTAGRAM_CONTAINER_CHECKS || 10))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.INSTAGRAM_CONTAINER_INTERVAL_MS || 4000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let status = await getInstagramContainerStatus(params)
  for (let check = 1; check < attempts; check++) {
    if (status === 'FINISHED' || status === 'ERROR' || status === 'EXPIRED' || status === 'PUBLISHED') return status
    await sleep(intervalMs)
    status = await getInstagramContainerStatus(params)
  }
  return status
}

/** Image containers are processed asynchronously; wait until Meta marks them FINISHED before publishing. */
async function waitForInstagramImageContainerReady(containerId: string, pageAccessToken: string): Promise<void> {
  const status = await waitForInstagramContainer({ containerId, pageAccessToken })
  if (status === 'FINISHED') return
  if (status === 'EXPIRED') {
    throw new InstagramApiError('Instagram expired this image container (24-hour limit). Retry to create a new container.', { status: 422, data: {} })
  }
  if (status === 'ERROR') {
    throw new InstagramApiError('Instagram could not process this image. Retry with a supported JPEG.', { status: 422, data: {} })
  }
  if (status === 'PUBLISHED') {
    throw new InstagramApiError('Instagram reported this image container as already published. Verify the account before retrying.', { status: 409, data: {} })
  }
  throw new InstagramApiError('Instagram is still processing this image container. Retry shortly; if it was published, verify the account before retrying.', { status: 422, data: {} })
}

// ─── Facebook Reels ────────────────────────────────────────────────────────

/** Actionable Facebook Reels failure; 4xx responses stay definitive. */
export class FacebookReelError extends Error {
  readonly response?: { status: number; data: unknown }

  constructor(message: string, response?: { status: number; data: unknown }) {
    super(message)
    if (response && response.status < 500 && response.status !== 408 && response.status !== 409) {
      this.response = response
    }
  }
}

function facebookReelError(error: unknown): FacebookReelError {
  const response = (error as { response?: { status?: number; data?: { error?: { code?: number; message?: string; error_user_msg?: string } } } })?.response
  const status = response?.status ?? 0
  const code = response?.data?.error?.code
  const message = String(response?.data?.error?.error_user_msg || response?.data?.error?.message || '')
  let text: string
  if (code === 190) text = 'Facebook rejected the stored Page authorization. Reconnect the Page in Accounts.'
  else if (code === 4 || code === 17 || code === 32 || code === 613 || /rate limit|too many/i.test(message)) {
    text = 'Facebook rate-limited Reels publishing. Wait a few minutes before retrying.'
  }
  else if (/30 posts|publishing limit|24 hours/i.test(message)) text = 'This Page reached the Facebook Reels publishing limit (30 in 24 hours). Try again later.'
  else if (/resolution|540|aspect|9:16|portrait/i.test(message)) text = 'Facebook rejected the Reel format. Use a 9:16 MP4, at least 540×960, between 3 and 90 seconds.'
  else if (/duration|too short|too long/i.test(message)) text = 'Facebook rejected the Reel duration. It must be between 3 and 90 seconds.'
  else if (status >= 500) text = 'Facebook is unavailable right now — the Reel may not have been published. Check the Page before retrying.'
  else text = `Facebook rejected the Reel${message ? `: ${message.slice(0, 160)}` : '.'}`
  return new FacebookReelError(text, response?.status ? { status: response.status, data: response.data } : undefined)
}

export type FacebookReelStatus = {
  videoStatus: string
  uploadingStatus: string
  bytesTransferred: number
  processingStatus: string
  processingError: string | null
  publishingStatus: string
}

/**
 * Reads the Reels upload/processing/publishing phases. Also provides the
 * `bytes_transfered` value used to resume an interrupted upload.
 */
export async function getFacebookReelStatus(params: {
  videoId: string
  pageAccessToken: string
}): Promise<FacebookReelStatus> {
  try {
    const res = await http.get(`${META_GRAPH}/${params.videoId}`, {
      params: { fields: 'status', access_token: params.pageAccessToken },
    })
    const status = res.data?.status ?? {}
    return {
      videoStatus: String(status.video_status || 'processing'),
      uploadingStatus: String(status.uploading_phase?.status || 'not_started'),
      bytesTransferred: Number(status.uploading_phase?.bytes_transfered) || 0,
      processingStatus: String(status.processing_phase?.status || 'not_started'),
      processingError: status.processing_phase?.error?.message ? String(status.processing_phase.error.message) : null,
      publishingStatus: String(status.publishing_phase?.status || 'not_started'),
    }
  } catch (error) {
    throw facebookReelError(error)
  }
}

/** Step 1: start a Reels upload session. */
export async function initializeFacebookReel(params: {
  pageId: string
  pageAccessToken: string
}): Promise<{ videoId: string; uploadUrl: string }> {
  try {
    const res = await http.post(`${META_GRAPH}/${params.pageId}/video_reels`, null, {
      params: { upload_phase: 'start', access_token: params.pageAccessToken },
    })
    const videoId = res.data?.video_id
    const uploadUrl = res.data?.upload_url
    if (!videoId || !uploadUrl) throw new FacebookReelError('Facebook did not return a Reels upload session.', { status: 502, data: res.data })
    return { videoId: String(videoId), uploadUrl: String(uploadUrl) }
  } catch (error) {
    if (error instanceof FacebookReelError) throw error
    throw facebookReelError(error)
  }
}

/**
 * Step 2: upload bytes to the session URL. `offset` is the first byte to send;
 * retries resume from the provider-reported `bytes_transfered` offset.
 */
export async function uploadFacebookReel(params: {
  uploadUrl: string
  pageAccessToken: string
  video: Buffer
  offset?: number
  timeoutMs?: number
}): Promise<number> {
  const offset = Math.min(Math.max(params.offset ?? 0, 0), params.video.length)
  const remaining = params.video.subarray(offset)
  const res = await http.post(params.uploadUrl, remaining, {
    headers: {
      Authorization: `OAuth ${params.pageAccessToken}`,
      offset: String(offset),
      file_size: String(params.video.length),
      'Content-Type': 'application/octet-stream',
    },
    timeout: params.timeoutMs ?? 180_000,
    maxBodyLength: Infinity,
    maxContentLength: 2 * 1024 * 1024,
  })
  if (res.data?.success === false) {
    throw new FacebookReelError('Facebook did not accept the Reels upload.', { status: 502, data: res.data })
  }
  return params.video.length
}

/** Step 3: finalize the Reel (publishes it). */
export async function finishFacebookReel(params: {
  pageId: string
  pageAccessToken: string
  videoId: string
  description: string
  videoState?: 'PUBLISHED' | 'DRAFT'
}): Promise<void> {
  try {
    const res = await http.post(`${META_GRAPH}/${params.pageId}/video_reels`, null, {
      params: {
        access_token: params.pageAccessToken,
        video_id: params.videoId,
        upload_phase: 'finish',
        video_state: params.videoState ?? 'PUBLISHED',
        ...(params.description ? { description: params.description } : {}),
      },
    })
    if (res.data?.success !== true) {
      throw new FacebookReelError('Facebook did not confirm the Reel publication.', { status: 502, data: res.data })
    }
  } catch (error) {
    if (error instanceof FacebookReelError) throw error
    throw facebookReelError(error)
  }
}

/**
 * Bounded Reels status polling. Returns the last status; callers decide whether
 * "still processing" is a success (publication already requested) or a retry.
 */
export async function waitForFacebookReel(params: {
  videoId: string
  pageAccessToken: string
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<FacebookReelStatus> {
  const attempts = Math.max(1, params.attempts ?? Number(process.env.FACEBOOK_REEL_CHECKS || 6))
  const intervalMs = Math.max(0, params.intervalMs ?? Number(process.env.FACEBOOK_REEL_INTERVAL_MS || 4000))
  const sleep = params.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
  let status = await getFacebookReelStatus(params)
  const finished = (state: FacebookReelStatus) =>
    state.videoStatus === 'ready' ||
    (state.uploadingStatus === 'complete' && state.processingStatus === 'complete' && state.publishingStatus === 'complete') ||
    Boolean(state.processingError) || state.videoStatus === 'error'
  for (let check = 1; check < attempts && !finished(status); check++) {
    await sleep(intervalMs)
    status = await getFacebookReelStatus(params)
  }
  return status
}

export function facebookReelPermalink(videoId: string | null | undefined): string | null {
  return typeof videoId === 'string' && /^[0-9]{5,25}$/.test(videoId)
    ? `https://www.facebook.com/reel/${videoId}`
    : null
}

// Post to Facebook Page
export async function postToFacebookPage(params: {
  pageId: string
  pageAccessToken: string
  message: string
  mediaUrls?: string[]
}, dispatch: DispatchPublication = (send) => send()): Promise<string> {
  const mediaUrls = params.mediaUrls
  if (mediaUrls?.length === 1 && /\.(mp4|mov|m4v)(\?|$)/i.test(mediaUrls[0])) {
    // Native Page video: Meta ingests the file from the URL (managed media only).
    // Facebook Reels are a separate endpoint and are not implemented here.
    return dispatch(async () => {
      const res = await http.post(`${META_GRAPH}/${params.pageId}/videos`, {
        file_url: mediaUrls[0],
        description: params.message,
        access_token: params.pageAccessToken,
      })
      return res.data.id
    })
  }
  if (mediaUrls?.length === 1) {
    // Single photo post
    return dispatch(async () => {
      const res = await http.post(`${META_GRAPH}/${params.pageId}/photos`, {
        url: mediaUrls[0],
        caption: params.message,
        access_token: params.pageAccessToken,
      })
      return res.data.id
    })
  } else if (mediaUrls && mediaUrls.length > 1) {
    // Multi-photo: stage each then post as batch
    const photoIds = await Promise.all(
      mediaUrls.map(url =>
        http.post(`${META_GRAPH}/${params.pageId}/photos`, {
          url,
          published: false,
          access_token: params.pageAccessToken,
        }).then(r => ({ media_fbid: r.data.id }))
      )
    )
    return dispatch(async () => {
      const res = await http.post(`${META_GRAPH}/${params.pageId}/feed`, {
        message: params.message,
        attached_media: photoIds,
        access_token: params.pageAccessToken,
      })
      return res.data.id
    })
  } else {
    // Text-only post
    return dispatch(async () => {
      const res = await http.post(`${META_GRAPH}/${params.pageId}/feed`, {
        message: params.message,
        access_token: params.pageAccessToken,
      })
      return res.data.id
    })
  }
}

// Post to Facebook Group
export async function postToFacebookGroup(params: {
  groupId: string
  userAccessToken: string
  message: string
}): Promise<string> {
  const res = await http.post(`${META_GRAPH}/${params.groupId}/feed`, {
    message: params.message,
    access_token: params.userAccessToken,
  })
  return res.data.id
}

// Post to Instagram (requires media — IG doesn't allow text-only)
export async function postToInstagram(params: {
  igAccountId: string
  pageAccessToken: string
  caption: string
  mediaUrl: string
  mediaType?: 'IMAGE' | 'VIDEO' | 'CAROUSEL'
  mediaUrls?: string[]
}, dispatch: DispatchPublication = (send) => send()): Promise<string> {
  if (params.mediaType === 'CAROUSEL' && params.mediaUrls && params.mediaUrls.length > 1) {
    // Step 1: Create child media containers
    const childIds = await Promise.all(
      params.mediaUrls.map(url =>
        http.post(`${META_GRAPH}/${params.igAccountId}/media`, {
          image_url: url,
          is_carousel_item: true,
          access_token: params.pageAccessToken,
        }).then(r => r.data.id)
      )
    )

    // Step 2: Wait for child containers, then create the carousel container
    for (const childId of childIds) {
      await waitForInstagramImageContainerReady(String(childId), params.pageAccessToken)
    }
    const containerRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media`, {
      media_type: 'CAROUSEL',
      children: childIds,
      caption: params.caption,
      access_token: params.pageAccessToken,
    })
    const containerId = containerRes.data.id
    await waitForInstagramImageContainerReady(String(containerId), params.pageAccessToken)

    // Step 3: Publish
    return dispatch(async () => {
      const publishRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media_publish`, {
        creation_id: containerId,
        access_token: params.pageAccessToken,
      })
      return publishRes.data.id
    })
  }

  // Step 1: Create media container (IMAGE or VIDEO)
  const mediaBody: Record<string, unknown> = {
    caption: params.caption,
    access_token: params.pageAccessToken,
  }
  if (params.mediaType === 'VIDEO') {
    mediaBody.media_type = 'VIDEO'
    mediaBody.video_url = params.mediaUrl
  } else {
    mediaBody.image_url = params.mediaUrl
  }

  const containerRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media`, mediaBody)
  const containerId = containerRes.data.id
  if (params.mediaType !== 'VIDEO' && params.mediaType !== 'CAROUSEL') {
    await waitForInstagramImageContainerReady(String(containerId), params.pageAccessToken)
  }

  // Step 2: Publish container
  return dispatch(async () => {
    const publishRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media_publish`, {
      creation_id: containerId,
      access_token: params.pageAccessToken,
    })
    return publishRes.data.id
  })
}

// ─── Types ────────────────────────────────────────────────────────────────────
export interface FacebookPage {
  id: string
  name: string
  category?: string
  pictureUrl?: string
  pageAccessToken?: string
  pageAccessAvailable?: boolean
  tasks?: string[]
  canPublish?: boolean
  instagramAccountId?: string
  instagramUsername?: string
}

export interface FacebookGroup {
  id: string
  name: string
  privacy: string
  pictureUrl?: string
}
