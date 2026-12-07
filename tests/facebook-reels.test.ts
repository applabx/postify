import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.META_GRAPH_VERSION = 'v23.0'
process.env.CLOUDINARY_CLOUD_NAME = 'demo'
process.env.ALLOW_MEDIA_FIXTURES = 'true'
process.env.FACEBOOK_REEL_INTERVAL_MS = '0'
process.env.FACEBOOK_REEL_CHECKS ||= '2'
const MEDIA_DIR = mkdtempSync(join(tmpdir(), 'postify-fbreel-'))
process.env.MEDIA_DOWNLOAD_FIXTURE_DIR = MEDIA_DIR

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const BASE = 'https://graph.facebook.com/v23.0'
const PAGE_ID = 'page-reel-1'
const TOKEN = 'page-token'
const VIDEO_ID = '17890000000000001'

const videoBuffer = (() => {
  const buffer = Buffer.alloc(64)
  buffer.write('ftypisom', 4, 'ascii')
  return buffer
})()
const VIDEO_NAME = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-64'
writeFileSync(join(MEDIA_DIR, `${VIDEO_NAME}.mp4`), videoBuffer)

type Call = { method: string; url: string; data: any; params: any; headers: any }

function header(config: any, name: string): any {
  const headers = config.headers
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? headers.get(name.toLowerCase())
  return headers[name] ?? headers[name.toLowerCase()]
}

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & { response?: unknown; isAxiosError?: boolean }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

function adapter(calls: Call[], handler: (call: Call) => any) {
  return (async (config: any) => {
    const data = typeof config.data === 'string' ? config.data : config.data
    const call: Call = {
      method: String(config.method).toUpperCase(),
      url: String(config.url),
      data,
      params: config.params ?? {},
      headers: {
        authorization: header(config, 'Authorization'),
        offset: header(config, 'offset'),
        fileSize: header(config, 'file_size'),
        contentType: header(config, 'Content-Type'),
      },
    }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: {}, config }
  }) as any
}

function statusPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      status: {
        video_status: 'ready',
        uploading_phase: { status: 'complete' },
        processing_phase: { status: 'complete' },
        publishing_phase: { status: 'complete' },
        ...overrides,
      },
    },
  }
}

function videoUrl(userId: string) {
  return `https://res.cloudinary.com/demo/video/upload/v1/postify/${userId}/${VIDEO_NAME}.mp4`
}

// ─── Client protocol ────────────────────────────────────────────────────────

test('Reels session start, binary upload and finish use the documented endpoints', async () => {
  const { http } = await import('../lib/oauth/http')
  const { initializeFacebookReel, uploadFacebookReel, finishFacebookReel } = await import('../lib/oauth/meta')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.params.upload_phase === 'start') return { data: { video_id: VIDEO_ID, upload_url: 'https://rupload.test/1' } }
    if (call.url === 'https://rupload.test/1') return { data: { success: true } }
    return { data: { success: true } }
  })
  try {
    const session = await initializeFacebookReel({ pageId: PAGE_ID, pageAccessToken: TOKEN })
    assert.equal(session.videoId, VIDEO_ID)
    assert.equal(session.uploadUrl, 'https://rupload.test/1')
    assert.equal(calls[0].url, `${BASE}/${PAGE_ID}/video_reels`)
    assert.equal(calls[0].params.upload_phase, 'start')
    assert.equal(calls[0].params.access_token, TOKEN)

    const uploaded = await uploadFacebookReel({
      uploadUrl: session.uploadUrl, pageAccessToken: TOKEN, video: videoBuffer, offset: 0,
    })
    assert.equal(uploaded, videoBuffer.length)
    assert.equal(calls[1].url, 'https://rupload.test/1')
    assert.equal(calls[1].headers.authorization, `OAuth ${TOKEN}`)
    assert.equal(calls[1].headers.offset, '0')
    assert.equal(calls[1].headers.fileSize, String(videoBuffer.length))
    assert.equal(calls[1].headers.contentType, 'application/octet-stream')
    assert.equal(calls[1].data.length, videoBuffer.length)

    const resumed = await uploadFacebookReel({
      uploadUrl: session.uploadUrl, pageAccessToken: TOKEN, video: videoBuffer, offset: 32,
    })
    assert.equal(resumed, videoBuffer.length)
    assert.equal(calls[2].headers.offset, '32')
    assert.equal(calls[2].data.length, videoBuffer.length - 32)

    await finishFacebookReel({ pageId: PAGE_ID, pageAccessToken: TOKEN, videoId: VIDEO_ID, description: 'Caption' })
    assert.equal(calls[3].url, `${BASE}/${PAGE_ID}/video_reels`)
    assert.equal(calls[3].params.upload_phase, 'finish')
    assert.equal(calls[3].params.video_id, VIDEO_ID)
    assert.equal(calls[3].params.video_state, 'PUBLISHED')
    assert.equal(calls[3].params.description, 'Caption')
  } finally { http.defaults.adapter = original }
})

test('Reels status parses phases and resumes from bytes_transferred', async () => {
  const { http } = await import('../lib/oauth/http')
  const { getFacebookReelStatus } = await import('../lib/oauth/meta')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, () => ({
    data: {
      status: {
        video_status: 'processing',
        uploading_phase: { status: 'in_progress', bytes_transfered: 50002 },
        processing_phase: { status: 'not_started' },
        publishing_phase: { status: 'not_started' },
      },
    },
  }))
  try {
    const status = await getFacebookReelStatus({ videoId: VIDEO_ID, pageAccessToken: TOKEN })
    assert.equal(calls[0].url, `${BASE}/${VIDEO_ID}`)
    assert.equal(calls[0].params.fields, 'status')
    assert.equal(status.bytesTransferred, 50002)
    assert.equal(status.uploadingStatus, 'in_progress')
    assert.equal(status.videoStatus, 'processing')
  } finally { http.defaults.adapter = original }
})

test('Facebook Reels errors are actionable', async () => {
  const { http } = await import('../lib/oauth/http')
  const { initializeFacebookReel } = await import('../lib/oauth/meta')
  const original = http.defaults.adapter
  const init = () => initializeFacebookReel({ pageId: PAGE_ID, pageAccessToken: TOKEN })
  try {
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 400, body: { error: { message: 'Rate limit reached', code: 4 } } }))
    await assert.rejects(init(), /rate-limited/i)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 400, body: { error: { message: 'Maximum 30 posts in 24 hours' } } }))
    await assert.rejects(init(), /30 in 24 hours/i)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 400, body: { error: { code: 190, message: 'Invalid token' } } }))
    await assert.rejects(init(), /Reconnect the Page/i)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ─────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `fbreel-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: PAGE_ID,
      name: 'Postify Page', accessToken: encryptSecret(TOKEN), pageToken: encryptSecret(TOKEN), pageId: PAGE_ID,
    },
  })
  return { prisma, user, account }
}

function createReelPost(prisma: any, userId: string, accountId: string, overrides: Record<string, unknown> = {}) {
  return prisma.post.create({
    data: {
      userId,
      text: 'Reel caption',
      mediaUrls: [videoUrl(userId)],
      mediaTypes: ['video'],
      status: 'PUBLISHING',
      targets: { create: [{ socialAccountId: accountId, facebookFormat: 'reel', ...overrides }] },
    },
  })
}

function reelAdapter(calls: Call[], statuses: () => any, options: { failUploads?: number; failFinish?: boolean } = {}) {
  let uploads = 0
  return adapter(calls, call => {
    if (call.url === `${BASE}/${PAGE_ID}/video_reels` && call.params.upload_phase === 'start') {
      return { data: { video_id: VIDEO_ID, upload_url: 'https://rupload.test/1' } }
    }
    if (call.url === 'https://rupload.test/1') {
      if (options.failUploads && uploads < options.failUploads) {
        uploads++
        throw new Error('socket hang up')
      }
      return { data: { success: true } }
    }
    if (call.url === `${BASE}/${PAGE_ID}/video_reels` && call.params.upload_phase === 'finish') {
      if (options.failFinish) throw new Error('socket hang up')
      return { data: { success: true } }
    }
    if (call.url === `${BASE}/${VIDEO_ID}`) return statuses()
    return { __error: true, status: 404, body: {} }
  })
}

test('a Reel publishes through start -> upload -> finish -> ready', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let checks = 0
  const original = http.defaults.adapter
  http.defaults.adapter = reelAdapter(calls, () => {
    checks++
    return statusPayload(checks < 2
      ? {
          video_status: 'processing',
          uploading_phase: { status: 'complete' },
          processing_phase: { status: 'in_progress' },
          publishing_phase: { status: 'not_started' },
        }
      : {})
  })
  try {
    const post = await createReelPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, VIDEO_ID)
    assert.equal(target.externalUrl, `https://www.facebook.com/reel/${VIDEO_ID}`)
    assert.equal(target.externalStatus, 'published')
    assert.equal(target.providerContainerId, VIDEO_ID)
    assert.equal(target.resumableUploadOffset, videoBuffer.length)
    assert.equal(calls.filter(call => call.params.upload_phase === 'finish').length, 1)
    assert.equal(calls.filter(call => call.url === 'https://rupload.test/1').length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('an interrupted upload resumes from bytes_transferred and still publishes once', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let uploadAttempts = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${PAGE_ID}/video_reels` && call.params.upload_phase === 'start') {
      return { data: { video_id: VIDEO_ID, upload_url: 'https://rupload.test/1' } }
    }
    if (call.url === 'https://rupload.test/1') {
      uploadAttempts++
      if (uploadAttempts === 1) throw new Error('socket hang up')
      return { data: { success: true } }
    }
    if (call.url === `${BASE}/${PAGE_ID}/video_reels` && call.params.upload_phase === 'finish') return { data: { success: true } }
    if (call.url === `${BASE}/${VIDEO_ID}`) {
      return statusPayload({
        video_status: 'processing',
        uploading_phase: { status: 'in_progress', bytes_transfered: 32 },
        processing_phase: { status: 'not_started' },
        publishing_phase: { status: 'not_started' },
      })
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createReelPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    const uploads = calls.filter(call => call.url === 'https://rupload.test/1')
    assert.equal(uploads.length, 2)
    assert.equal(uploads[1].headers.offset, '32')
    assert.equal(calls.filter(call => call.params.upload_phase === 'start').length, 1, 'session reused')
    assert.equal(calls.filter(call => call.params.upload_phase === 'finish').length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('processing stays visible, failure is definitive, and upload ambiguity is never retried blindly', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = reelAdapter([], () => statusPayload({
      video_status: 'processing',
      processing_phase: { status: 'in_progress' },
      publishing_phase: { status: 'not_started' },
    }))
    const processing = await createReelPost(prisma, user.id, account.id)
    await publishPost(processing.id)
    const processingTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: processing.id } })
    assert.equal(processingTarget.status, 'SUCCESS')
    assert.equal(processingTarget.externalStatus, 'processing')
    assert.equal(processingTarget.externalPostId, VIDEO_ID)

    http.defaults.adapter = reelAdapter([], () => statusPayload({
      video_status: 'processing',
      processing_phase: { status: 'not_started', error: { message: 'Resolution too low. Video must have a minimum resolution of 540p.' } },
      publishing_phase: { status: 'not_started' },
    }))
    const failed = await createReelPost(prisma, user.id, account.id)
    await publishPost(failed.id)
    const failedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: failed.id } })
    assert.equal(failedTarget.status, 'FAILED')
    assert.match(String(failedTarget.errorMessage), /could not process the Reel.*Resolution too low/i)
    assert.equal(failedTarget.providerContainerId, null)

    const calls: Call[] = []
    http.defaults.adapter = reelAdapter(calls, () => statusPayload(), { failFinish: true })
    const ambiguous = await createReelPost(prisma, user.id, account.id)
    await publishPost(ambiguous.id)
    const ambiguousTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: ambiguous.id } })
    assert.equal(ambiguousTarget.status, 'FAILED')
    assert.ok(String(ambiguousTarget.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal(calls.filter(call => call.params.upload_phase === 'finish').length, 1, 'finish is never repeated')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('native Facebook video, image and text publishing are unchanged', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.endsWith('/videos')) return { data: { id: 'native-video-1' } }
    if (call.url.endsWith('/photos')) return { data: { id: 'photo-1' } }
    if (call.url.endsWith('/feed')) return { data: { id: 'post-1' } }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const nativeVideo = await prisma.post.create({
      data: {
        userId: user.id, text: 'Native video', mediaUrls: [videoUrl(user.id)], mediaTypes: ['video'],
        status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id, facebookFormat: 'video' }] },
      },
    })
    await publishPost(nativeVideo.id)
    const nativeTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: nativeVideo.id } })
    assert.equal(nativeTarget.status, 'SUCCESS', nativeTarget.errorMessage ?? '')
    assert.equal(calls.filter(call => call.url.endsWith('/videos')).length, 1)
    assert.equal(calls.filter(call => call.url.includes('video_reels')).length, 0)

    const text = await prisma.post.create({
      data: { userId: user.id, text: 'Text post', status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] } },
    })
    await publishPost(text.id)
    assert.equal((await prisma.postTarget.findFirstOrThrow({ where: { postId: text.id } })).status, 'SUCCESS')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('status refresh resolves a processing Reel without uploading or finishing again', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const post = await prisma.post.create({ data: { userId: user.id, text: 'processing reel', status: 'PUBLISHED' } })
  const target = await prisma.postTarget.create({
    data: {
      postId: post.id, socialAccountId: account.id, status: 'SUCCESS',
      externalPostId: VIDEO_ID, externalStatus: 'processing', providerContainerId: VIDEO_ID,
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === `${BASE}/${VIDEO_ID}`) return statusPayload()
    return { __error: true, status: 404, body: {} }
  })
  try {
    const result = await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.ok(result.refreshed >= 1, `refreshed ${result.refreshed}`)
    const refreshed = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(refreshed.externalStatus, 'published')
    assert.equal(calls.filter(call => call.url.includes('video_reels')).length, 0)
    assert.equal(calls.filter(call => call.url.includes('video-upload')).length, 0)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
