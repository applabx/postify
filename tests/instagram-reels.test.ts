import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.META_GRAPH_VERSION = 'v23.0'
process.env.CLOUDINARY_CLOUD_NAME = 'demo'
process.env.INSTAGRAM_CONTAINER_INTERVAL_MS = '0'
process.env.INSTAGRAM_CONTAINER_CHECKS ||= '2'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const BASE = 'https://graph.facebook.com/v23.0'
const IG_ID = 'ig-user-1'
const TOKEN = 'page-token'

type Call = { method: string; url: string; data: any; params: any }

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & { response?: unknown; isAxiosError?: boolean }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

function adapter(calls: Call[], handler: (call: Call) => any) {
  return (async (config: any) => {
    const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    const call: Call = {
      method: String(config.method).toUpperCase(),
      url: String(config.url),
      data,
      params: config.params ?? {},
    }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: {}, config }
  }) as any
}

// ─── Client ─────────────────────────────────────────────────────────────────

test('Reels container creation sends media_type, caption, share_to_feed and cover', async () => {
  const { http } = await import('../lib/oauth/http')
  const { createInstagramReelContainer, getInstagramContainerStatus, publishInstagramContainer } = await import('../lib/oauth/meta')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-1' } }
    if (call.url === `${BASE}/container-1`) return { data: { status_code: 'FINISHED' } }
    return { data: { id: 'media-1' } }
  })
  try {
    const container = await createInstagramReelContainer({
      igAccountId: IG_ID, pageAccessToken: TOKEN, videoUrl: 'https://res.cloudinary.com/demo/video.mp4',
      caption: 'Reel caption', shareToFeed: false, coverUrl: 'https://res.cloudinary.com/demo/cover.jpg',
    })
    assert.equal(container, 'container-1')
    assert.equal(calls[0].data.media_type, 'REELS')
    assert.equal(calls[0].data.video_url, 'https://res.cloudinary.com/demo/video.mp4')
    assert.equal(calls[0].data.caption, 'Reel caption')
    assert.equal(calls[0].data.share_to_feed, false)
    assert.equal(calls[0].data.cover_url, 'https://res.cloudinary.com/demo/cover.jpg')
    assert.equal(calls[0].data.access_token, TOKEN)

    assert.equal(await getInstagramContainerStatus({ containerId: 'container-1', pageAccessToken: TOKEN }), 'FINISHED')
    assert.equal(calls[1].params.fields, 'status_code')
    assert.equal(await publishInstagramContainer({ igAccountId: IG_ID, pageAccessToken: TOKEN, containerId: 'container-1' }), 'media-1')
    assert.equal(calls[2].data.creation_id, 'container-1')
  } finally { http.defaults.adapter = original }
})

test('provider rejections map to actionable messages and keep the auth code', async () => {
  const { http } = await import('../lib/oauth/http')
  const { createInstagramReelContainer, InstagramApiError } = await import('../lib/oauth/meta')
  const original = http.defaults.adapter
  const create = () => createInstagramReelContainer({
    igAccountId: IG_ID, pageAccessToken: TOKEN, videoUrl: 'https://res.cloudinary.com/demo/video.mp4', caption: 'x',
  })
  try {
    http.defaults.adapter = adapter([], () => ({
      __error: true, status: 400,
      body: { error: { message: 'The aspect ratio is not supported.', error_subcode: 36003 } },
    }))
    await assert.rejects(create(), /aspect ratio.*9:16/i)

    http.defaults.adapter = adapter([], () => ({
      __error: true, status: 400,
      body: { error: { message: 'The user has reached the maximum number of posts allowed in 24 hours.' } },
    }))
    await assert.rejects(create(), /24-hour publishing limit/i)

    http.defaults.adapter = adapter([], () => ({ __error: true, status: 400, body: { error: { code: 190, message: 'Invalid token' } } }))
    await assert.rejects(create(), (error: unknown) =>
      error instanceof InstagramApiError && error.response?.status === 400 &&
      (error.response.data as any).error.code === 190)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ─────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `ig-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: IG_ID,
      name: 'Postify IG', accessToken: encryptSecret(TOKEN),
    },
  })
  return { prisma, user, account }
}

const VIDEO_NAME = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-64'
const videoUrl = (userId: string) =>
  `https://res.cloudinary.com/demo/video/upload/v1/postify/${userId}/${VIDEO_NAME}.mp4`
const imageUrl = (userId: string, name: string) =>
  `https://res.cloudinary.com/demo/image/upload/v1/postify/${userId}/${name}-1200.jpg`

function createVideoPost(prisma: any, userId: string, accountId: string, overrides: Record<string, unknown> = {}) {
  return prisma.post.create({
    data: {
      userId,
      text: 'Reel caption',
      mediaUrls: [videoUrl(userId)],
      mediaTypes: ['video'],
      status: 'PUBLISHING',
      targets: {
        create: [{
          socialAccountId: accountId,
          instagramShareToFeed: false,
          instagramCoverUrl: 'https://res.cloudinary.com/demo/image/upload/v1/postify/owner/cover-1000.jpg',
          ...overrides,
        }],
      },
    },
  })
}

test('Reels publish container -> processing -> publish persists ids and status', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let statusCalls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-9' } }
    if (call.url === `${BASE}/container-9`) {
      statusCalls++
      return { data: { status_code: statusCalls < 2 ? 'IN_PROGRESS' : 'FINISHED' } }
    }
    if (call.url === `${BASE}/${IG_ID}/media_publish`) return { data: { id: 'media-9' } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, 'media-9')
    assert.equal(target.externalStatus, 'published')
    assert.equal(target.providerContainerId, 'container-9')
    assert.equal(statusCalls, 2, 'polled until FINISHED')
    const container = calls.find(call => call.url === `${BASE}/${IG_ID}/media`)
    assert.equal(container?.data.media_type, 'REELS')
    assert.equal(container?.data.share_to_feed, false)
    assert.ok(container?.data.cover_url)
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('a processing timeout continues automatically and publishes once', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const calls: Call[] = []
  let finished = false
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-t' } }
    if (call.url === `${BASE}/container-t`) return { data: { status_code: finished ? 'FINISHED' : 'IN_PROGRESS' } }
    if (call.url === `${BASE}/${IG_ID}/media_publish`) return { data: { id: 'media-t' } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const failed = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(failed.status, 'FAILED')
    assert.equal(failed.attemptStartedAt, null, 'definitive failure stays retryable')
    assert.ok(failed.dispatchAttemptId)
    assert.ok(!String(failed.errorMessage).startsWith('[UNCERTAIN]'))
    assert.match(String(failed.errorMessage), /still processing/i)
    assert.equal(failed.providerContainerId, 'container-t')
    assert.equal(failed.externalStatus, 'processing')
    assert.equal(calls.filter(call => call.url === `${BASE}/${IG_ID}/media`).length, 1)

    // Processing finished after the dispatch budget: the status refresh
    // continues publication once, reusing the existing container.
    finished = true
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    const success = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(success.status, 'SUCCESS', success.errorMessage ?? '')
    assert.equal(success.externalPostId, 'media-t')
    assert.equal(calls.filter(call => call.url === `${BASE}/${IG_ID}/media`).length, 1, 'container was reused')
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1)

    // A second refresh must not publish again.
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('an ambiguous Reel publish is uncertain and automatic continuation never repeats it', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-a' } }
    if (call.url === `${BASE}/container-a`) return { data: { status_code: 'FINISHED' } }
    if (call.url === `${BASE}/${IG_ID}/media_publish`) throw new Error('socket hang up')
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    let target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.ok(String(target.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal((target.providerUploadState as any)?.publishAttempted, true)
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1)

    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.externalStatus, 'failed')
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1, 'refresh never republishes')

    await prisma.postTarget.update({ where: { id: target.id }, data: { status: 'PENDING', errorMessage: null, publishedAt: null, dispatchAttemptId: null, attemptStartedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    await publishPost(post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1, 'a second publish is never sent')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('processing failure clears the container; an already published container is never republished', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], call => {
      if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-e' } }
      if (call.url === `${BASE}/container-e`) return { data: { status_code: 'ERROR' } }
      return { __error: true, status: 404, body: {} }
    })
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.equal(target.providerContainerId, null)
    assert.equal(target.externalStatus, 'failed')
    assert.match(String(target.errorMessage), /could not process/i)

    const publishCalls: Call[] = []
    http.defaults.adapter = adapter(publishCalls, call => {
      if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'container-p' } }
      if (call.url === `${BASE}/container-p`) return { data: { status_code: 'PUBLISHED' } }
      if (call.url === `${BASE}/${IG_ID}/media_publish`) return { data: { id: 'must-not-happen' } }
      return { __error: true, status: 404, body: {} }
    })
    const published = await createVideoPost(prisma, user.id, account.id)
    await publishPost(published.id)
    const publishedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: published.id } })
    assert.equal(publishedTarget.status, 'FAILED')
    assert.ok(String(publishedTarget.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal(publishCalls.filter(call => call.url.endsWith('/media_publish')).length, 0)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('single image and image carousel publishing still work', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) {
      if (call.data.is_carousel_item) return { data: { id: `child-${calls.length}` } }
      return { data: { id: call.data.media_type === 'CAROUSEL' ? 'carousel-1' : 'image-container-1' } }
    }
    if (call.url.startsWith(`${BASE}/child-`) || call.url.endsWith('/image-container-1') || call.url.endsWith('/carousel-1')) {
      return { data: { status_code: 'FINISHED' } }
    }
    if (call.url === `${BASE}/${IG_ID}/media_publish`) return { data: { id: 'image-media-1' } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const single = await prisma.post.create({
      data: {
        userId: user.id, text: 'Image caption', mediaUrls: [imageUrl(user.id, 'one')], mediaTypes: ['image'],
        status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(single.id)
    const singleTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: single.id } })
    assert.equal(singleTarget.status, 'SUCCESS', singleTarget.errorMessage ?? '')
    assert.equal(calls.find(call => call.url === `${BASE}/${IG_ID}/media`)?.data.image_url, imageUrl(user.id, 'one'))

    calls.length = 0
    const carousel = await prisma.post.create({
      data: {
        userId: user.id, text: 'Carousel', mediaUrls: [imageUrl(user.id, 'a'), imageUrl(user.id, 'b')],
        mediaTypes: ['image', 'image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(carousel.id)
    const carouselTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: carousel.id } })
    assert.equal(carouselTarget.status, 'SUCCESS', carouselTarget.errorMessage ?? '')
    const carouselCall = calls.find(call => call.data?.media_type === 'CAROUSEL')
    assert.equal(carouselCall?.data.children.length, 2)
    assert.equal(calls.filter(call => call.data?.is_carousel_item).length, 2)
    assert.equal(carouselTarget.externalPostId, 'image-media-1')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('single image waits for the container to finish processing before media_publish', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let statusCalls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${IG_ID}/media`) return { data: { id: 'wait-container' } }
    if (call.url === `${BASE}/wait-container`) {
      statusCalls += 1
      return { data: { status_code: statusCalls < 2 ? 'IN_PROGRESS' : 'FINISHED' } }
    }
    if (call.url === `${BASE}/${IG_ID}/media_publish`) return { data: { id: 'wait-media' } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Image caption', mediaUrls: [imageUrl(user.id, 'wait')], mediaTypes: ['image'],
        status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, 'wait-media')
    assert.equal(statusCalls, 2)
    const publishIndex = calls.findIndex(call => call.url.endsWith('/media_publish'))
    assert.ok(publishIndex > 0)
    assert.equal(calls.slice(0, publishIndex).filter(call => call.url === `${BASE}/wait-container`).length, 2)
    assert.equal(calls.filter(call => call.url.endsWith('/media_publish')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

// ─── Status refresh ─────────────────────────────────────────────────────────

test('status refresh finalizes YouTube visibility without uploading or publishing', { skip }, async () => {
  const { prisma, user } = await fixture()
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')

  const youtube = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'YOUTUBE', accountType: 'CHANNEL', externalId: 'UC123',
      name: 'YouTube', accessToken: encryptSecret('yt-token'),
    },
  })
  const post = await prisma.post.create({
    data: { userId: user.id, text: 'status refresh', status: 'PUBLISHED' },
  })
  const ytTarget = await prisma.postTarget.create({
    data: {
      postId: post.id, socialAccountId: youtube.id, status: 'SUCCESS',
      externalPostId: 'V0000000001', externalStatus: 'processing',
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/youtube/v3/videos')) {
      return { data: { items: [{ id: 'V0000000001', status: { privacyStatus: 'unlisted', uploadStatus: 'uploaded' }, processingDetails: { processingStatus: 'succeeded' } }] } }
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    // Refresh scans the shared database; other test files may add targets.
    const result = await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.ok(result.checked >= 1, `checked ${result.checked}`)
    assert.ok(result.refreshed >= 1, `refreshed ${result.refreshed}`)
    const refreshedYt = await prisma.postTarget.findUniqueOrThrow({ where: { id: ytTarget.id } })
    assert.equal(refreshedYt.externalStatus, 'unlisted')
    assert.ok(!calls.some(call => call.url.includes('upload/youtube')), 'refresh never uploads')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
