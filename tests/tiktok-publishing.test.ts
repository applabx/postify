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
process.env.NEXT_PUBLIC_APP_URL = 'https://postify.test'
process.env.TIKTOK_CLIENT_KEY = 'test-client-key'
process.env.TIKTOK_CLIENT_SECRET = 'test-client-secret'
process.env.TIKTOK_API_ORIGIN = 'https://tiktok.test'
process.env.TIKTOK_AUTH_ORIGIN = 'https://auth.tiktok.test/authorize'
process.env.TIKTOK_STATUS_INTERVAL_MS = '0'
process.env.TIKTOK_STATUS_CHECKS ||= '2'
process.env.ALLOW_MEDIA_FIXTURES = 'true'
const MEDIA_DIR = mkdtempSync(join(tmpdir(), 'postify-tiktok-'))
process.env.MEDIA_DOWNLOAD_FIXTURE_DIR = MEDIA_DIR

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const PUBLISH_ID = 'v_pub_file~v2-1.123456789'
const VIDEO_NAME = 'dddddddd-eeee-ffff-aaaa-bbbbbbbbbbbb-64'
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
        contentRange: header(config, 'Content-Range'),
      },
    }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: {}, config }
  }) as any
}

const ok = (data: unknown) => ({ data: { data, error: { code: 'ok', message: '' } } })

// ─── OAuth / identity ──────────────────────────────────────────────────────

test('TikTok OAuth URL requests login kit scopes and the callback exchange works', async () => {
  const { getTikTokAuthUrl, exchangeTikTokCode, refreshTikTokToken, getTikTokUser, getTikTokCreatorInfo } = await import('../lib/oauth/tiktok')
  const url = new URL(String(getTikTokAuthUrl('state-1')))
  assert.equal(url.origin, 'https://auth.tiktok.test')
  assert.equal(url.searchParams.get('client_key'), 'test-client-key')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://postify.test/api/oauth/tiktok/callback')
  assert.equal(url.searchParams.get('state'), 'state-1')
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,user.info.profile,video.upload,video.publish')

  const { http } = await import('../lib/oauth/http')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url === 'https://tiktok.test/v2/oauth/token/') {
      return String(call.data).includes('refresh_token')
        ? { data: { access_token: 'refreshed', expires_in: 3600, refresh_token: 'refresh-2' } }
        : { data: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, open_id: 'open-1', scope: 'user.info.basic,video.upload,video.publish' } }
    }
    if (call.url.includes('/v2/user/info/')) {
      return ok({ user: { open_id: 'open-1', display_name: 'Postify Creator', username: 'postify', avatar_url: 'https://cdn.test/a.jpg' } })
    }
    if (call.url.includes('/creator_info/query/')) {
      return ok({
        creator_nickname: 'Postify Creator', creator_username: 'postify', creator_avatar_url: 'https://cdn.test/a.jpg',
        privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
        comment_disabled: false, duet_disabled: true, stitch_disabled: false,
        max_video_post_duration_sec: 180,
      })
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const tokens = await exchangeTikTokCode('auth-code')
    assert.equal(tokens.accessToken, 'access-1')
    assert.equal(tokens.refreshToken, 'refresh-1')
    assert.equal(tokens.openId, 'open-1')
    assert.deepEqual(tokens.scopes, ['user.info.basic', 'video.upload', 'video.publish'])
    assert.equal(calls[0].url, 'https://tiktok.test/v2/oauth/token/')
    assert.equal(String(calls[0].data).includes('grant_type=authorization_code'), true)

    const refreshed = await refreshTikTokToken('refresh-1')
    assert.equal(refreshed.accessToken, 'refreshed')
    assert.equal(refreshed.refreshToken, 'refresh-2')

    const user = await getTikTokUser('access-1')
    assert.equal(user.openId, 'open-1')
    assert.equal(user.username, 'postify')
    assert.equal(calls.at(-1)?.headers.authorization, 'Bearer access-1')

    const creator = await getTikTokCreatorInfo('access-1')
    assert.deepEqual(creator.privacyOptions, ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'])
    assert.equal(creator.duetDisabled, true)
    assert.equal(creator.maxVideoPostDurationSeconds, 180)
  } finally { http.defaults.adapter = original }
})

test('TikTok errors map to actionable messages, including HTTP-200 error codes', async () => {
  const { http } = await import('../lib/oauth/http')
  const { initTikTokDirectPost, getTikTokUser } = await import('../lib/oauth/tiktok')
  const original = http.defaults.adapter
  const init = () => initTikTokDirectPost('token', 64, {
    caption: 'x', privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: false, disableStitch: false,
    brandContent: false, brandOrganic: false, isAigc: false,
  })
  try {
    http.defaults.adapter = adapter([], () => ({ data: { error: { code: 'scope_not_authorized', message: 'scope not approved' } } }))
    await assert.rejects(init(), /approve the required scope|app review/i)
    http.defaults.adapter = adapter([], () => ({ data: { error: { code: 'rate_limit_exceeded', message: 'slow down' } } }))
    await assert.rejects(init(), /rate-limited/i)
    http.defaults.adapter = adapter([], () => ({ data: { error: { code: 'spam_risk_too_many_posts', message: '' } } }))
    await assert.rejects(init(), /daily posting limit/i)
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    await assert.rejects(getTikTokUser('token'), /Reconnect the account/i)
  } finally { http.defaults.adapter = original }
})

// ─── Upload protocol ───────────────────────────────────────────────────────

test('chunk planning follows TikTok size rules', async () => {
  const { tiktokChunkPlan, uploadTikTokChunks } = await import('../lib/oauth/tiktok')
  const MB = 1024 * 1024
  assert.deepEqual(tiktokChunkPlan(4 * MB), { chunkSize: 4 * MB, totalChunkCount: 1 })
  assert.deepEqual(tiktokChunkPlan(64 * MB), { chunkSize: 64 * MB, totalChunkCount: 1 })
  const plan = tiktokChunkPlan(65 * MB)
  assert.equal(plan.chunkSize, 32 * MB)
  assert.equal(plan.totalChunkCount, 2)
  assert.ok(65 * MB - (plan.totalChunkCount - 1) * plan.chunkSize <= 128 * MB)

  const { http } = await import('../lib/oauth/http')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, () => ({ status: 206, data: {} }))
  try {
    const offset = await uploadTikTokChunks({ uploadUrl: 'https://upload.test/1', video: videoBuffer, offset: 0 })
    assert.equal(offset, videoBuffer.length)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'PUT')
    assert.equal(calls[0].url, 'https://upload.test/1')
    assert.equal(calls[0].headers.contentType, 'video/mp4')
    assert.equal(calls[0].headers.contentRange, `bytes 0-${videoBuffer.length - 1}/${videoBuffer.length}`)
    assert.equal(calls[0].data.length, videoBuffer.length)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ─────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `tiktok-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TIKTOK', accountType: 'PERSONAL', externalId: 'open-1',
      name: 'Postify Creator', handle: 'postify', accessToken: encryptSecret('tiktok-token'),
      scopes: ['user.info.basic', 'video.upload', 'video.publish'],
    },
  })
  return { prisma, user, account }
}

const videoUrl = (userId: string) =>
  `https://res.cloudinary.com/demo/video/upload/v1/postify/${userId}/${VIDEO_NAME}.mp4`

function createPost(prisma: any, userId: string, accountId: string, overrides: Record<string, unknown> = {}) {
  return prisma.post.create({
    data: {
      userId,
      text: 'TikTok caption',
      mediaUrls: [videoUrl(userId)],
      mediaTypes: ['video'],
      status: 'PUBLISHING',
      targets: {
        create: [{
          socialAccountId: accountId,
          tiktokDelivery: 'direct',
          tiktokPrivacy: 'PUBLIC_TO_EVERYONE',
          tiktokCommentDisabled: false,
          tiktokDuetDisabled: false,
          tiktokStitchDisabled: true,
          tiktokAigc: false,
          tiktokConsent: true,
          ...overrides,
        }],
      },
    },
  })
}

function tiktokAdapter(calls: Call[], statuses: () => any, options: { failFirstUpload?: boolean } = {}) {
  let uploads = 0
  return adapter(calls, call => {
    if (call.url.includes('/v2/post/publish/video/init/')) {
      return ok({ publish_id: PUBLISH_ID, upload_url: 'https://upload.test/1' })
    }
    if (call.url.includes('/v2/post/publish/inbox/video/init/')) {
      return ok({ publish_id: PUBLISH_ID, upload_url: 'https://upload.test/1' })
    }
    if (call.url === 'https://upload.test/1') {
      uploads++
      if (options.failFirstUpload && uploads === 1) throw new Error('socket hang up')
      return { status: 206, data: {} }
    }
    if (call.url.includes('/v2/post/publish/status/fetch/')) return ok(statuses())
    return { __error: true, status: 404, body: {} }
  })
}

test('Direct Post initializes, uploads, confirms publication and builds a safe link', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let checks = 0
  const original = http.defaults.adapter
  http.defaults.adapter = tiktokAdapter(calls, () => {
    checks++
    return checks < 2
      ? { status: 'PROCESSING_UPLOAD', uploaded_bytes: videoBuffer.length }
      : { status: 'PUBLISH_COMPLETE', publically_available_post_id: ['7351234567890123456'] }
  })
  try {
    const post = await createPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, PUBLISH_ID)
    assert.equal(target.externalStatus, 'published')
    assert.equal(target.externalUrl, 'https://www.tiktok.com/@postify/video/7351234567890123456')

    const init = calls.find(call => call.url.includes('/publish/video/init/'))
    assert.equal(init?.data.post_info.privacy_level, 'PUBLIC_TO_EVERYONE')
    assert.equal(init?.data.post_info.title, 'TikTok caption')
    assert.equal(init?.data.post_info.disable_stitch, true)
    assert.equal(init?.data.source_info.source, 'FILE_UPLOAD')
    assert.equal(init?.data.source_info.video_size, videoBuffer.length)
    assert.equal(calls.filter(call => call.url.includes('/publish/video/init/')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Upload API to the creator inbox is reported as awaiting creator action', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = tiktokAdapter(calls, () => ({ status: 'SEND_TO_USER_INBOX' }))
  try {
    const post = await createPost(prisma, user.id, account.id, {
      tiktokDelivery: 'inbox', tiktokPrivacy: null,
    })
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalStatus, 'inbox')
    assert.equal(target.externalUrl, null)
    assert.equal(target.externalPostId, PUBLISH_ID)
    assert.equal(calls.filter(call => call.url.includes('/inbox/video/init/')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('processing timeouts and retries never re-initialize the upload', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  let finished = false
  let uploads = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/publish/video/init/')) return ok({ publish_id: PUBLISH_ID, upload_url: 'https://upload.test/1' })
    if (call.url === 'https://upload.test/1') {
      uploads++
      if (uploads === 1) throw new Error('socket hang up')
      return { status: 206, data: {} }
    }
    if (call.url.includes('/status/fetch/')) {
      return ok(finished
        ? { status: 'PUBLISH_COMPLETE', publically_available_post_id: ['7351234567890123456'] }
        : { status: 'PROCESSING_UPLOAD', uploaded_bytes: 32 })
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await createPost(prisma, user.id, account.id)
    await publishPost(post.id)
    const processing = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(processing.status, 'SUCCESS')
    assert.equal(processing.externalStatus, 'processing')
    assert.equal(processing.externalPostId, PUBLISH_ID)
    assert.equal(calls.filter(call => call.url.includes('/publish/video/init/')).length, 1)
    assert.equal(calls.filter(call => call.url === 'https://upload.test/1').length, 2, 'upload resumed')

    // A later retry (simulated by reopening) reuses the publish id, no new init.
    finished = true
    await prisma.postTarget.update({ where: { id: processing.id }, data: { status: 'PENDING', errorMessage: null, publishedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    await publishPost(post.id)
    const published = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(published.status, 'SUCCESS', published.errorMessage ?? '')
    assert.equal(published.externalStatus, 'published')
    assert.equal(calls.filter(call => call.url.includes('/publish/video/init/')).length, 1, 'no re-initialization')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('provider rejection clears the session; status refresh resolves processing posts without re-init', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = tiktokAdapter([], () => ({ status: 'FAILED', fail_reason: 'video_format_check_failed' }))
    const failed = await createPost(prisma, user.id, account.id)
    await publishPost(failed.id)
    const failedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: failed.id } })
    assert.equal(failedTarget.status, 'FAILED')
    assert.match(String(failedTarget.errorMessage), /video_format_check_failed/)
    assert.equal(failedTarget.providerContainerId, null)

    // Processing target -> refresh publishes/inboxes without uploading/init.
    const post = await prisma.post.create({ data: { userId: user.id, text: 'refresh me', status: 'PUBLISHED' } })
    const target = await prisma.postTarget.create({
      data: {
        postId: post.id, socialAccountId: account.id, status: 'SUCCESS',
        externalPostId: PUBLISH_ID, externalStatus: 'processing', tiktokDelivery: 'direct',
      },
    })
    const calls: Call[] = []
    http.defaults.adapter = adapter(calls, call => {
      if (call.url.includes('/status/fetch/')) {
        return ok({ status: 'PUBLISH_COMPLETE', publically_available_post_id: ['7351234567890123456'] })
      }
      return { __error: true, status: 404, body: {} }
    })
    const result = await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.ok(result.refreshed >= 1)
    const refreshed = await prisma.postTarget.findUniqueOrThrow({ where: { id: target.id } })
    assert.equal(refreshed.externalStatus, 'published')
    assert.equal(calls.filter(call => call.url.includes('init')).length, 0)
    assert.equal(calls.filter(call => call.url === 'https://upload.test/1').length, 0)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('connection health verifies the TikTok creator without leaking tokens', async () => {
  const { http } = await import('../lib/oauth/http')
  const { baseHealth, probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')
  const account = {
    id: 'tt-1', platform: 'TIKTOK', accountType: 'PERSONAL', name: 'Postify Creator',
    externalId: 'open-1', accessToken: encryptSecret('secret-token'), isActive: true, tokenExpiry: null,
  }
  assert.equal(baseHealth(account).publishingCapability, 'implemented')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ok({ user: { open_id: 'open-1', display_name: 'Postify Creator', username: 'postify' } }))
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.ok(!JSON.stringify(healthy).includes('secret-token'))
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    const rejected = await probeIdentity(account)
    assert.equal(rejected.identity, 'failed')
    assert.equal(rejected.reconnectRequired, true)
  } finally { http.defaults.adapter = original }
})
