import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.CLOUDINARY_CLOUD_NAME = 'demo'
process.env.NEXT_PUBLIC_APP_URL = 'https://postify.test'
process.env.THREADS_APP_ID = 'threads-app'
process.env.THREADS_APP_SECRET = 'threads-secret'
process.env.THREADS_OAUTH_ORIGIN = 'https://threads.test'
process.env.THREADS_API_ORIGIN = 'https://threads.test/v1.0'
process.env.THREADS_AUTH_ORIGIN = 'https://auth.threads.test/authorize'
process.env.THREADS_CONTAINER_INTERVAL_MS = '0'
process.env.THREADS_CONTAINER_CHECKS ||= '2'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const OAUTH = 'https://threads.test'
const API = 'https://threads.test/v1.0'
const USER_ID = 'threads-user-1'
const TOKEN = 'long-token'
const PERMALINK = 'https://www.threads.net/@postify/post/C1abc'

type Call = { method: string; url: string; data: any; params: any }

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & { response?: unknown; isAxiosError?: boolean }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

function tryJson(value: string): any {
  try { return JSON.parse(value) } catch { return value }
}

function adapter(calls: Call[], handler: (call: Call) => any) {
  return (async (config: any) => {
    const data = typeof config.data === 'string' ? tryJson(config.data) : config.data
    const call: Call = { method: String(config.method).toUpperCase(), url: String(config.url), data, params: config.params ?? {} }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: {}, config }
  }) as any
}

// ─── OAuth / identity ──────────────────────────────────────────────────────

test('Threads OAuth exchanges short and long-lived tokens and refreshes', async () => {
  const {
    getThreadsAuthUrl, exchangeThreadsCode, refreshThreadsToken, getThreadsProfile,
  } = await import('../lib/oauth/threads')
  const url = new URL(String(getThreadsAuthUrl('state-1')))
  assert.equal(url.origin, 'https://auth.threads.test')
  assert.equal(url.searchParams.get('client_id'), 'threads-app')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://postify.test/api/oauth/threads/callback')
  assert.equal(url.searchParams.get('scope'), 'threads_basic,threads_content_publish')

  const { http } = await import('../lib/oauth/http')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${OAUTH}/oauth/access_token`) return { data: { access_token: 'short-token', user_id: 12345 } }
    if (call.url === `${OAUTH}/access_token`) return { data: { access_token: TOKEN, expires_in: 5_184_000 } }
    if (call.url === `${OAUTH}/refresh_access_token`) return { data: { access_token: 'refreshed-token', expires_in: 5_184_000 } }
    if (call.url === `${API}/me`) {
      return { data: { id: USER_ID, username: 'postify', name: 'Postify Threads', threads_profile_picture_url: 'https://cdn.test/a.jpg' } }
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const tokens = await exchangeThreadsCode('auth-code')
    assert.equal(tokens.longLivedToken, TOKEN)
    assert.equal(tokens.userId, '12345')
    assert.ok(tokens.tokenExpiry.getTime() > Date.now() + 50 * 24 * 3600 * 1000)
    assert.equal(String(calls[0].data).includes('grant_type=authorization_code'), true)
    assert.equal(calls[1].params.grant_type, 'th_exchange_token')

    const refreshed = await refreshThreadsToken(TOKEN)
    assert.equal(refreshed.accessToken, 'refreshed-token')

    const profile = await getThreadsProfile(TOKEN)
    assert.equal(profile.id, USER_ID)
    assert.equal(profile.name, 'Postify Threads')
    assert.equal(calls.at(-1)?.params.fields, 'id,username,name,threads_profile_picture_url')
  } finally { http.defaults.adapter = original }
})

test('Threads errors are actionable', async () => {
  const { http } = await import('../lib/oauth/http')
  const { getThreadsProfile } = await import('../lib/oauth/threads')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    await assert.rejects(getThreadsProfile('token'), /Reconnect the account/i)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 403, body: {} }))
    await assert.rejects(getThreadsProfile('token'), /Advanced Access/)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 429, body: {} }))
    await assert.rejects(getThreadsProfile('token'), /rate-limited/i)
  } finally { http.defaults.adapter = original }
})

test('Threads containers support text, media, carousel and publication', async () => {
  const { http } = await import('../lib/oauth/http')
  const {
    createThreadsContainer, getThreadsContainerStatus, publishThreadsContainer, getThreadsPermalink,
  } = await import('../lib/oauth/threads')
  const calls: Call[] = []
  let counter = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${API}/${USER_ID}/threads`) return { data: { id: `container-${++counter}` } }
    if (call.url === `${API}/container-1`) return { data: { status: 'FINISHED' } }
    if (call.url === `${API}/${USER_ID}/threads_publish`) return { data: { id: 'media-1' } }
    if (call.url === `${API}/media-1`) return { data: { permalink: PERMALINK } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const text = await createThreadsContainer({
      userId: USER_ID, accessToken: TOKEN, kind: 'TEXT', text: 'Hello https://example.test',
      replyControl: 'mentioned_only', topicTag: 'postify',
    })
    assert.equal(text, 'container-1')
    assert.equal(calls[0].data.media_type, 'TEXT')
    assert.equal(calls[0].data.reply_control, 'mentioned_only')
    assert.equal(calls[0].data.topic_tag, 'postify')

    const child = await createThreadsContainer({ userId: USER_ID, accessToken: TOKEN, kind: 'IMAGE', imageUrl: 'https://img.test/a.jpg', isCarouselItem: true })
    assert.equal(child, 'container-2')
    assert.equal(calls[1].data.is_carousel_item, true)

    const carousel = await createThreadsContainer({ userId: USER_ID, accessToken: TOKEN, kind: 'TEXT', children: ['c1', 'c2'], text: 'Album' })
    assert.equal(carousel, 'container-3')
    assert.equal(calls[2].data.media_type, 'CAROUSEL')
    assert.equal(calls[2].data.children, 'c1,c2')

    assert.equal((await getThreadsContainerStatus(TOKEN, 'container-1')).status, 'FINISHED')
    assert.equal(await publishThreadsContainer({ userId: USER_ID, accessToken: TOKEN, containerId: 'container-1' }), 'media-1')
    assert.equal(await getThreadsPermalink(TOKEN, 'media-1'), PERMALINK)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `threads-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'THREADS', accountType: 'PERSONAL', externalId: USER_ID,
      name: 'Postify Threads', handle: 'postify', accessToken: encryptSecret(TOKEN),
    },
  })
  return { prisma, user, account }
}

const mp4 = 'https://res.cloudinary.com/demo/video/upload/v1/postify/owner/clip.mp4'
const jpg = 'https://res.cloudinary.com/demo/image/upload/v1/postify/owner/pic.jpg'

function createPost(prisma: any, userId: string, accountId: string, data: Record<string, unknown>) {
  return prisma.post.create({
    data: {
      userId,
      text: String(data.text ?? 'Threads post'),
      mediaUrls: ((data.mediaUrls as string[]) ?? []).map(url => url.replace('/owner/', `/${userId}/`)),
      mediaTypes: (data.mediaTypes as string[]) ?? [],
      status: 'PUBLISHING',
      targets: { create: [{ socialAccountId: accountId, threadsReplyControl: 'everyone', threadsTopicTag: 'postify' }] },
    },
  })
}

function threadsAdapter(calls: Call[], status: (containerId: string) => any, options: { failPublish?: boolean } = {}) {
  const ids = new Map<string, string>()
  return adapter(calls, call => {
    if (call.url === `${API}/${USER_ID}/threads`) {
      const id = `container-${calls.filter(c => c.url === `${API}/${USER_ID}/threads`).length}`
      ids.set(id, '')
      return { data: { id } }
    }
    if (call.url.startsWith(`${API}/container-`)) return { data: status(call.url.split('/').pop() as string) }
    if (call.url === `${API}/${USER_ID}/threads_publish`) {
      if (options.failPublish) throw new Error('socket hang up')
      return { data: { id: 'media-1' } }
    }
    if (call.url === `${API}/media-1`) return { data: { permalink: PERMALINK } }
    return { __error: true, status: 404, body: {} }
  })
}

test('Threads text and image posts publish with reply control and topic tag', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = threadsAdapter(calls, () => ({ status: 'FINISHED' }))
  try {
    const textPost = await createPost(prisma, user.id, account.id, { text: 'Hello https://example.test' })
    await publishPost(textPost.id)
    const textTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: textPost.id } })
    assert.equal(textTarget.status, 'SUCCESS', textTarget.errorMessage ?? '')
    assert.equal(textTarget.externalPostId, 'media-1')
    assert.equal(textTarget.externalUrl, PERMALINK)
    const textContainer = calls.find(call => call.url === `${API}/${USER_ID}/threads`)
    assert.equal(textContainer?.data.media_type, 'TEXT')
    assert.equal(textContainer?.data.topic_tag, 'postify')
    assert.equal(textContainer?.data.reply_control, 'everyone')

    calls.length = 0
    const imagePost = await createPost(prisma, user.id, account.id, { text: 'Photo', mediaUrls: [jpg], mediaTypes: ['image'] })
    await publishPost(imagePost.id)
    const imageTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: imagePost.id } })
    assert.equal(imageTarget.status, 'SUCCESS', imageTarget.errorMessage ?? '')
    const imageContainer = calls.find(call => call.url === `${API}/${USER_ID}/threads`)
    assert.equal(imageContainer?.data.media_type, 'IMAGE')
    assert.match(String(imageContainer?.data.image_url), new RegExp(`/postify/${user.id}/pic\\.jpg$`))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Threads carousels support mixed images and video with child containers', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = threadsAdapter(calls, () => ({ status: 'FINISHED' }))
  try {
    const post = await createPost(prisma, user.id, account.id, {
      text: 'Carousel', mediaUrls: [jpg, mp4], mediaTypes: ['image', 'video'],
    })
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    const creates = calls.filter(call => call.url === `${API}/${USER_ID}/threads`)
    assert.equal(creates.filter(call => call.data.is_carousel_item).length, 2)
    assert.match(String(creates.find(call => call.data.media_type === 'IMAGE')?.data.image_url), new RegExp(`/postify/${user.id}/pic\\.jpg$`))
    assert.match(String(creates.find(call => call.data.media_type === 'VIDEO')?.data.video_url), new RegExp(`/postify/${user.id}/clip\\.mp4$`))
    const parent = creates.find(call => call.data.media_type === 'CAROUSEL')
    assert.equal(parent?.data.children, 'container-1,container-2')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Threads video processing timeout keeps the container and refresh publishes once', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const calls: Call[] = []
  let available = false
  const original = http.defaults.adapter
  http.defaults.adapter = threadsAdapter(calls, () => ({ status: available ? 'FINISHED' : 'IN_PROGRESS' }))
  try {
    const post = await createPost(prisma, user.id, account.id, { text: 'Video', mediaUrls: [mp4], mediaTypes: ['video'] })
    await publishPost(post.id)
    const processing = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(processing.status, 'FAILED')
    assert.equal(processing.externalStatus, 'processing')
    assert.ok(processing.providerContainerId)
    assert.equal(calls.filter(call => call.url.includes('threads_publish')).length, 0)

    available = true
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    const published = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(published.status, 'SUCCESS', published.errorMessage ?? '')
    assert.equal(published.externalPostId, 'media-1')
    assert.equal(calls.filter(call => call.url === `${API}/${USER_ID}/threads_publish`).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('processing failure clears the container and an ambiguous publish is never repeated', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = threadsAdapter([], () => ({ status: 'ERROR', error_message: 'media_upload_failed' }))
    const failed = await createPost(prisma, user.id, account.id, { text: 'Bad', mediaUrls: [jpg], mediaTypes: ['image'] })
    await publishPost(failed.id)
    const failedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: failed.id } })
    assert.equal(failedTarget.status, 'FAILED')
    assert.match(String(failedTarget.errorMessage), /media_upload_failed/)
    assert.equal(failedTarget.providerContainerId, null)

    const calls: Call[] = []
    http.defaults.adapter = threadsAdapter(calls, () => ({ status: 'FINISHED' }), { failPublish: true })
    const ambiguous = await createPost(prisma, user.id, account.id, { text: 'Ambiguous' })
    await publishPost(ambiguous.id)
    const ambiguousTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: ambiguous.id } })
    assert.equal(ambiguousTarget.status, 'FAILED')
    assert.ok(String(ambiguousTarget.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal((ambiguousTarget.providerUploadState as { publishAttempted?: boolean }).publishAttempted, true)
    assert.equal(calls.filter(call => call.url.includes('threads_publish')).length, 1)

    // A finished container is not enough to prove the publish did not happen:
    // the automatic continuation must refuse to send a second publish.
    http.defaults.adapter = threadsAdapter(calls, () => ({ status: 'FINISHED' }))
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.equal(calls.filter(call => call.url.includes('threads_publish')).length, 1)
    const stillAmbiguous = await prisma.postTarget.findFirstOrThrow({ where: { postId: ambiguous.id } })
    assert.equal(stillAmbiguous.status, 'FAILED')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('connection health verifies the Threads profile', async () => {
  const { http } = await import('../lib/oauth/http')
  const { baseHealth, probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')
  const account = {
    id: 'th-1', platform: 'THREADS', accountType: 'PERSONAL', name: 'Postify Threads',
    externalId: USER_ID, accessToken: encryptSecret('secret-token'), isActive: true, tokenExpiry: null,
  }
  assert.equal(baseHealth(account).publishingCapability, 'implemented')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ({ data: { id: USER_ID, username: 'postify', name: 'Postify Threads' } }))
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.ok(!JSON.stringify(healthy).includes('secret-token'))
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    const rejected = await probeIdentity(account)
    assert.equal(rejected.identity, 'failed')
    assert.equal(rejected.reconnectRequired, true)
  } finally { http.defaults.adapter = original }
})
