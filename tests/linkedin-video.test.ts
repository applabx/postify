import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.CLOUDINARY_CLOUD_NAME = 'demo'
process.env.LINKEDIN_REST_ORIGIN = 'https://linkedin.test'
process.env.LINKEDIN_VIDEO_INTERVAL_MS = '0'
process.env.LINKEDIN_VIDEO_CHECKS ||= '2'
process.env.ALLOW_MEDIA_FIXTURES = 'true'
const MEDIA_DIR = mkdtempSync(join(tmpdir(), 'postify-li-'))
process.env.MEDIA_DOWNLOAD_FIXTURE_DIR = MEDIA_DIR

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const REST = 'https://linkedin.test/rest'
const MEMBER = 'member-1'
const VIDEO_URN = 'urn:li:video:V1'
const POST_URN = 'urn:li:share:7001'
const VIDEO_NAME = 'ffffffff-1111-2222-3333-444444444444-64'
const videoBuffer = (() => {
  const buffer = Buffer.alloc(64)
  buffer.write('ftypisom', 4, 'ascii')
  return buffer
})()
writeFileSync(join(MEDIA_DIR, `${VIDEO_NAME}.mp4`), videoBuffer)

type Call = { method: string; url: string; data: any; headers: any }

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

function tryJson(value: string): any {
  try { return JSON.parse(value) } catch { return value }
}

function adapter(calls: Call[], handler: (call: Call) => any) {
  return (async (config: any) => {
    const data = typeof config.data === 'string' ? tryJson(config.data) : config.data
    const call: Call = {
      method: String(config.method).toUpperCase(),
      url: String(config.url),
      data,
      headers: {
        authorization: header(config, 'Authorization'),
        contentType: header(config, 'Content-Type'),
        version: header(config, 'LinkedIn-Version'),
        protocol: header(config, 'X-Restli-Protocol-Version'),
      },
    }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: response.headers ?? {}, config }
  }) as any
}

function sessionResponse() {
  return {
    value: {
      uploadUrlsExpireAt: Date.now() + 3_600_000,
      video: VIDEO_URN,
      uploadToken: 'token-1',
      uploadInstructions: [{ uploadUrl: 'https://upload.test/part-0', firstByte: 0, lastByte: 63 }],
    },
  }
}

function videoStatus(status: string, reason?: string) {
  return { status, ...(reason && { processingFailureReason: reason }) }
}

// ─── Protocol ──────────────────────────────────────────────────────────────

test('LinkedIn video init, multipart upload, finalize and status use the versioned API', async () => {
  const { http } = await import('../lib/oauth/http')
  const {
    initializeLinkedInVideoUpload, uploadLinkedInVideoPart, finalizeLinkedInVideoUpload,
    getLinkedInVideoStatus, postToLinkedInMember,
  } = await import('../lib/oauth/linkedin')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/videos?action=initializeUpload')) return { data: sessionResponse() }
    if (call.url === 'https://upload.test/part-0') return { status: 201, headers: { etag: '"etag-0"' }, data: {} }
    if (call.url.includes('/videos?action=finalizeUpload')) return { status: 201, data: {} }
    if (call.url.includes('/videos/urn')) return { data: videoStatus('AVAILABLE') }
    return { status: 200, headers: { 'x-restli-id': POST_URN }, data: {} }
  })
  try {
    const session = await initializeLinkedInVideoUpload('token', `urn:li:person:${MEMBER}`, videoBuffer.length)
    assert.equal(session.videoUrn, VIDEO_URN)
    assert.equal(session.instructions[0].firstByte, 0)
    assert.equal(calls[0].url, `${REST}/videos?action=initializeUpload`)
    assert.equal(calls[0].data.initializeUploadRequest.owner, `urn:li:person:${MEMBER}`)
    assert.equal(calls[0].data.initializeUploadRequest.fileSizeBytes, videoBuffer.length)
    assert.equal(calls[0].headers.version, '202611')
    assert.equal(calls[0].headers.protocol, '2.0.0')

    const etag = await uploadLinkedInVideoPart('token', session.instructions[0].uploadUrl, videoBuffer)
    assert.equal(etag, 'etag-0')
    assert.equal(calls[1].headers.contentType, 'application/octet-stream')

    await finalizeLinkedInVideoUpload('token', session, [etag])
    assert.deepEqual(calls[2].data.finalizeUploadRequest, {
      video: VIDEO_URN, uploadToken: 'token-1', uploadedPartIds: ['etag-0'],
    })

    const status = await getLinkedInVideoStatus('token', VIDEO_URN)
    assert.equal(status.status, 'AVAILABLE')
    assert.equal(calls[3].url, `${REST}/videos/${encodeURIComponent(VIDEO_URN)}`)

    const postUrn = await postToLinkedInMember({
      accessToken: 'token', authorUrn: `urn:li:person:${MEMBER}`, text: 'Video caption',
      videoUrn: VIDEO_URN, videoTitle: 'Video title',
    })
    assert.equal(postUrn, POST_URN)
    assert.deepEqual(calls[4].data.content, { media: { id: VIDEO_URN, title: 'Video title' } })
  } finally { http.defaults.adapter = original }
})

test('LinkedIn video errors are actionable', async () => {
  const { http } = await import('../lib/oauth/http')
  const { initializeLinkedInVideoUpload } = await import('../lib/oauth/linkedin')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    await assert.rejects(initializeLinkedInVideoUpload('token', `urn:li:person:${MEMBER}`, 64), /Reconnect the account/i)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 403, body: { message: 'forbidden' } }))
    await assert.rejects(initializeLinkedInVideoUpload('token', `urn:li:person:${MEMBER}`, 64), /w_member_social/)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 429, body: {} }))
    await assert.rejects(initializeLinkedInVideoUpload('token', `urn:li:person:${MEMBER}`, 64), /rate-limited/i)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `li-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: MEMBER,
      name: 'LinkedIn Member', handle: 'member', accessToken: encryptSecret('token'),
    },
  })
  return { prisma, user, account }
}

const videoUrl = (userId: string) =>
  `https://res.cloudinary.com/demo/video/upload/v1/postify/${userId}/${VIDEO_NAME}.mp4`

function createVideoPost(prisma: any, userId: string, accountId: string) {
  return prisma.post.create({
    data: {
      userId,
      text: 'LinkedIn video caption',
      mediaUrls: [videoUrl(userId)],
      mediaTypes: ['video'],
      status: 'PUBLISHING',
      targets: { create: [{ socialAccountId: accountId, linkedinVideoTitle: 'My LinkedIn video' }] },
    },
  })
}

test('native video uploads, finalizes, waits for processing and posts with the title', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let checks = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/videos?action=initializeUpload')) return { data: sessionResponse() }
    if (call.url === 'https://upload.test/part-0') return { status: 201, headers: { etag: '"etag-0"' }, data: {} }
    if (call.url.includes('/videos?action=finalizeUpload')) return { status: 201, data: {} }
    if (call.url.includes('/videos/urn')) {
      checks++
      return { data: videoStatus(checks < 2 ? 'PROCESSING' : 'AVAILABLE') }
    }
    if (call.url.endsWith('/posts')) return { status: 201, headers: { 'x-restli-id': POST_URN }, data: {} }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, POST_URN)
    assert.equal(target.externalStatus, 'published')
    assert.equal(target.providerContainerId, VIDEO_URN)
    assert.equal((target.providerUploadState as any)?.finalized, true)
    const postCall = calls.find(call => call.url.endsWith('/posts'))
    assert.deepEqual(postCall?.data.content, { media: { id: VIDEO_URN, title: 'My LinkedIn video' } })
    assert.equal(calls.filter(call => call.url.includes('initializeUpload')).length, 1)
    assert.equal(calls.filter(call => call.url.includes('finalizeUpload')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('an interrupted part upload retries without a new video session or post', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let failUploads = true
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/videos?action=initializeUpload')) return { data: sessionResponse() }
    if (call.url === 'https://upload.test/part-0') {
      if (failUploads) throw new Error('socket hang up')
      return { status: 201, headers: { etag: '"etag-0"' }, data: {} }
    }
    if (call.url.includes('/videos?action=finalizeUpload')) return { status: 201, data: {} }
    if (call.url.includes('/videos/urn')) return { data: videoStatus('AVAILABLE') }
    if (call.url.endsWith('/posts')) return { status: 201, headers: { 'x-restli-id': POST_URN }, data: {} }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const failed = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(failed.status, 'FAILED')
    assert.equal(failed.attemptStartedAt, null)
    assert.ok(failed.providerContainerId)
    assert.equal(calls.filter(call => call.url.includes('/posts')).length, 0)

    failUploads = false
    await prisma.postTarget.update({ where: { id: failed.id }, data: { status: 'PENDING', errorMessage: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    await publishPost(post.id)
    const success = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(success.status, 'SUCCESS', success.errorMessage ?? '')
    assert.equal(calls.filter(call => call.url.includes('initializeUpload')).length, 1, 'video session reused')
    assert.equal(calls.filter(call => call.url.endsWith('/posts')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('processing timeout keeps the video for automatic continuation; failure clears it', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], call => {
      if (call.url.includes('/videos?action=initializeUpload')) return { data: sessionResponse() }
      if (call.url === 'https://upload.test/part-0') return { status: 201, headers: { etag: '"etag-0"' }, data: {} }
      if (call.url.includes('/videos?action=finalizeUpload')) return { status: 201, data: {} }
      if (call.url.includes('/videos/urn')) return { data: videoStatus('PROCESSING') }
      return { __error: true, status: 404, body: {} }
    })
    const post = await createVideoPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const processing = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(processing.status, 'FAILED')
    assert.equal(processing.externalStatus, 'processing')
    assert.equal(processing.providerContainerId, VIDEO_URN)
    assert.match(String(processing.errorMessage), /still processing/i)

    http.defaults.adapter = adapter([], call => {
      if (call.url.includes('/videos?action=initializeUpload')) return { data: sessionResponse() }
      if (call.url === 'https://upload.test/part-0') return { status: 201, headers: { etag: '"etag-0"' }, data: {} }
      if (call.url.includes('/videos?action=finalizeUpload')) return { status: 201, data: {} }
      if (call.url.includes('/videos/urn')) return { data: videoStatus('PROCESSING_FAILED', 'unsupported_codec') }
      return { __error: true, status: 404, body: {} }
    })
    const failedPost = await createVideoPost(prisma, user.id, account.id)
    await publishPost(failedPost.id)
    const failed = await prisma.postTarget.findFirstOrThrow({ where: { postId: failedPost.id } })
    assert.equal(failed.status, 'FAILED')
    assert.match(String(failed.errorMessage), /unsupported_codec/)
    assert.equal(failed.providerContainerId, null)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('status refresh continues a processing LinkedIn video and publishes once', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const post = await prisma.post.create({ data: { userId: user.id, text: 'refresh video', status: 'FAILED' } })
  await prisma.postTarget.create({
    data: {
      postId: post.id, socialAccountId: account.id, status: 'FAILED', externalStatus: 'processing',
      providerContainerId: VIDEO_URN,
      providerUploadState: {
        videoUrn: VIDEO_URN, uploadToken: 'token-1', uploadUrlsExpireAt: Date.now() + 3_600_000,
        instructions: [{ uploadUrl: 'https://upload.test/part-0', firstByte: 0, lastByte: 63 }],
        parts: { '0': 'etag-0' }, finalized: true,
      },
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/videos/urn')) return { data: videoStatus('AVAILABLE') }
    if (call.url.endsWith('/posts')) return { status: 201, headers: { 'x-restli-id': POST_URN }, data: {} }
    return { __error: true, status: 404, body: {} }
  })
  try {
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, POST_URN)
    assert.equal(calls.filter(call => call.url.includes('initializeUpload')).length, 0)
    assert.equal(calls.filter(call => call.url.startsWith('https://upload.test')).length, 0)
    assert.equal(calls.filter(call => call.url.endsWith('/posts')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
