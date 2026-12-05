import { http } from './http'

// Graph API version is configurable so a deprecated version can be raised
// without a code change. v19.0 is past its support window; v23.0 is current.
export const META_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v23.0'
const META_GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`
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

    // Step 2: Create carousel container
    const containerRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media`, {
      media_type: 'CAROUSEL',
      children: childIds,
      caption: params.caption,
      access_token: params.pageAccessToken,
    })
    const containerId = containerRes.data.id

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

  // Step 2: Publish container
  return dispatch(async () => {
    const publishRes = await http.post(`${META_GRAPH}/${params.igAccountId}/media_publish`, {
      creation_id: containerId,
      access_token: params.pageAccessToken,
    })
    return publishRes.data.id
  })
}

// Post to Threads
export async function postToThreads(params: {
  threadsUserId: string
  accessToken: string
  text: string
  mediaUrl?: string
}, dispatch: DispatchPublication = (send) => send()): Promise<string> {
  const base = 'https://graph.threads.net/v1.0'

  // Step 1: Create container
  const containerRes = await http.post(`${base}/${params.threadsUserId}/threads`, {
    media_type: params.mediaUrl ? 'IMAGE' : 'TEXT',
    text: params.text,
    ...(params.mediaUrl && { image_url: params.mediaUrl }),
    access_token: params.accessToken,
  })

  // Step 2: Publish
  return dispatch(async () => {
    const publishRes = await http.post(`${base}/${params.threadsUserId}/threads_publish`, {
      creation_id: containerRes.data.id,
      access_token: params.accessToken,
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
