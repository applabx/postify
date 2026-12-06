import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.CLOUDINARY_CLOUD_NAME ||= 'demo'
process.env.NEXT_PUBLIC_APP_URL = 'https://postify.test'
process.env.GOOGLE_CLIENT_ID = 'test-client-id'
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'
process.env.GOOGLE_AUTH_ORIGIN = 'https://oauth.test/auth'
process.env.GOOGLE_TOKEN_ORIGIN = 'https://oauth.test/token'
process.env.YOUTUBE_API_ORIGIN = 'https://yt.test'
process.env.YOUTUBE_PROCESSING_INTERVAL_MS = '0'
process.env.ALLOW_MEDIA_FIXTURES = 'true'
const MEDIA_DIR = mkdtempSync(join(tmpdir(), 'postify-yt-'))
process.env.MEDIA_DOWNLOAD_FIXTURE_DIR = MEDIA_DIR

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const VIDEO_ID = 'dQw4w9WgXcQ'
const videoBuffer = (() => {
  const buffer = Buffer.alloc(64)
  buffer.write('ftypisom', 4, 'ascii')
  return buffer
})()

type Call = { method: string; url: string; data: any; headers: Record<string, any> }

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

function adapter(calls: Call[], handler: (call: Call, config: any) => any) {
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
        uploadContentType: header(config, 'X-Upload-Content-Type'),
        uploadContentLength: header(config, 'X-Upload-Content-Length'),
      },
    }
    calls.push(call)
    const response = await handler(call, config)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: response.headers ?? {}, config }
  }) as any
}

function tryJson(value: string): any {
  try { return JSON.parse(value) } catch { return value }
}

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Test video', description: 'Video description', tags: ['postify', 'test'],
    categoryId: '22', privacy: 'private' as const, privacyStatus: 'private' as const,
    madeForKids: false, syntheticMedia: false,
    ...overrides,
  }
}

// ─── OAuth and channel identity ────────────────────────────────────────────

test('YouTube OAuth URL requests offline upload + read scopes with state', async () => {
  const { getYouTubeAuthUrl, youtubeScopes } = await import('../lib/youtube')
  const url = new URL(String(getYouTubeAuthUrl('state-123')))
  assert.equal(url.origin, 'https://oauth.test')
  assert.equal(url.searchParams.get('client_id'), 'test-client-id')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://postify.test/api/oauth/youtube/callback')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('prompt'), 'consent')
  assert.equal(url.searchParams.get('state'), 'state-123')
  const scopes = String(url.searchParams.get('scope')).split(' ')
  assert.ok(scopes.includes('https://www.googleapis.com/auth/youtube.upload'))
  assert.ok(scopes.includes('https://www.googleapis.com/auth/youtube.readonly'))
  assert.deepEqual(scopes, youtubeScopes())
})

test('code exchange and token refresh use Google endpoints and keep expiry', async () => {
  const { http } = await import('../lib/oauth/http')
  const { exchangeYouTubeCode, refreshYouTubeToken } = await import('../lib/youtube')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => String(call.data).includes('grant_type=refresh_token')
    ? { data: { access_token: 'refreshed-token', expires_in: 3600 } }
    : { data: { access_token: 'access-token', refresh_token: 'refresh-token', expires_in: 3600, scope: 'youtube.upload youtube.readonly' } })
  try {
    const tokens = await exchangeYouTubeCode('auth-code')
    assert.equal(tokens.accessToken, 'access-token')
    assert.equal(tokens.refreshToken, 'refresh-token')
    assert.ok(tokens.tokenExpiry.getTime() > Date.now() + 3000_000)
    assert.deepEqual(tokens.scopes, ['youtube.upload', 'youtube.readonly'])
    assert.equal(String(calls[0].data).includes('grant_type=authorization_code'), true)

    const refreshed = await refreshYouTubeToken('refresh-token')
    assert.equal(refreshed.accessToken, 'refreshed-token')
    assert.equal(refreshed.refreshToken, 'refresh-token')
    assert.equal(String(calls[1].data).includes('grant_type=refresh_token'), true)

    http.defaults.adapter = adapter([], () => ({ __error: true, status: 400, body: { error: 'invalid_grant' } }))
    await assert.rejects(refreshYouTubeToken('bad-token'), /reconnect the youtube channel/i)
  } finally { http.defaults.adapter = original }
})

test('channel, category and playlist retrieval parse the official shapes', async () => {
  const { http } = await import('../lib/oauth/http')
  const { listYouTubeChannels, listYouTubeCategories, listYouTubePlaylists } = await import('../lib/youtube')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('/channels')) {
      return {
        data: {
          items: [{
            id: 'UC123',
            snippet: { title: 'Postify Channel', customUrl: '@postify', country: 'US', thumbnails: { high: { url: 'https://yt.test/avatar.jpg' } } },
          }],
        },
      }
    }
    if (call.url.includes('/videoCategories')) {
      return { data: { items: [{ id: '22', snippet: { title: 'People & Blogs', assignable: true } }, { id: '99', snippet: { title: 'Rejected', assignable: false } }] } }
    }
    return { data: { items: [{ id: 'PL123', snippet: { title: 'Uploads' }, contentDetails: { itemCount: 4 } }] } }
  })
  try {
    const channels = await listYouTubeChannels('token')
    assert.deepEqual(channels, [{ id: 'UC123', title: 'Postify Channel', handle: 'postify', avatarUrl: 'https://yt.test/avatar.jpg', country: 'US' }])
    assert.equal(calls[0].headers.authorization, 'Bearer token')
    const categories = await listYouTubeCategories('token')
    assert.deepEqual(categories, [{ id: '22', title: 'People & Blogs' }])
    const playlists = await listYouTubePlaylists('token')
    assert.deepEqual(playlists, [{ id: 'PL123', title: 'Uploads', itemCount: 4 }])
  } finally { http.defaults.adapter = original }
})

// ─── Metadata rules ────────────────────────────────────────────────────────

test('video metadata enforces YouTube title, description, tag and declaration limits', async () => {
  const { normalizeYouTubeMeta } = await import('../lib/youtube-meta')
  const ok = normalizeYouTubeMeta(metadata({ tags: 'a, b, a' }))
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.deepEqual(ok.meta.tags, ['a', 'b'])
    assert.equal(ok.meta.madeForKids, false)
    assert.equal(ok.meta.privacy, 'private')
  }
  assert.match(String((normalizeYouTubeMeta(metadata({ title: '' })) as any).error), /video title/)
  assert.match(String((normalizeYouTubeMeta(metadata({ title: 'a'.repeat(101) })) as any).error), /100 characters/)
  assert.match(String((normalizeYouTubeMeta(metadata({ title: 'bad <title>' })) as any).error), /cannot contain/)
  assert.match(String((normalizeYouTubeMeta(metadata({ description: 'a'.repeat(5001) })) as any).error), /5000 characters/)
  assert.match(String((normalizeYouTubeMeta(metadata({ tags: ['a'.repeat(501)] })) as any).error), /500 characters/)
  assert.match(String((normalizeYouTubeMeta(metadata({ categoryId: '' })) as any).error), /category/)
  assert.match(String((normalizeYouTubeMeta(metadata({ privacy: 'friends' })) as any).error), /public, unlisted or private/)
  const noDeclaration = metadata()
  delete (noDeclaration as any).madeForKids
  assert.match(String((normalizeYouTubeMeta(noDeclaration) as any).error), /made for kids/)
  assert.match(String((normalizeYouTubeMeta(metadata({ thumbnailUrl: 'http://insecure.test/a.jpg' })) as any).error), /Upload the thumbnail/)
})

// ─── Resumable upload ──────────────────────────────────────────────────────

test('resumable upload initializes, sends the metadata and completes', async () => {
  const { http } = await import('../lib/oauth/http')
  const { uploadYouTubeVideo } = await import('../lib/youtube')
  const calls: Call[] = []
  const sessions: Array<{ uri: string; offset: number }> = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('uploadType=resumable')) {
      return { status: 200, headers: { location: 'https://upload.test/session/1' }, data: '' }
    }
    if (call.url === 'https://upload.test/session/1') {
      return { status: 200, data: { id: VIDEO_ID, status: { privacyStatus: 'private', uploadStatus: 'uploaded' } } }
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const result = await uploadYouTubeVideo({
      accessToken: 'token',
      video: videoBuffer,
      mimeType: 'video/mp4',
      metadata: metadata(),
      onSession: async session => { sessions.push(session) },
    })
    assert.equal(result.id, VIDEO_ID)
    assert.equal(calls[0].url, 'https://yt.test/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status')
    assert.equal(calls[0].headers.authorization, 'Bearer token')
    assert.equal(calls[0].headers.uploadContentType, 'video/mp4')
    assert.equal(calls[0].data.snippet.title, 'Test video')
    assert.deepEqual(calls[0].data.snippet.tags, ['postify', 'test'])
    assert.equal(calls[0].data.status.privacyStatus, 'private')
    assert.equal(calls[0].data.status.selfDeclaredMadeForKids, false)
    assert.equal(calls[0].data.status.containsSyntheticMedia, false)
    assert.equal(calls[1].headers.contentRange, `bytes 0-${videoBuffer.length - 1}/${videoBuffer.length}`)
    assert.deepEqual(sessions.map(s => s.offset), [0])
  } finally { http.defaults.adapter = original }
})

test('a 308 response resumes from the byte range reported by YouTube', async () => {
  const { http } = await import('../lib/oauth/http')
  const { uploadYouTubeVideo } = await import('../lib/youtube')
  const calls: Call[] = []
  const sessions: number[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('uploadType=resumable')) {
      return { status: 200, headers: { location: 'https://upload.test/session/2' }, data: '' }
    }
    if (call.headers.contentRange === `bytes 0-${videoBuffer.length - 1}/${videoBuffer.length}`) {
      return { status: 308, headers: { range: 'bytes=0-9' }, data: '' }
    }
    return { status: 200, data: { id: VIDEO_ID } }
  })
  try {
    const result = await uploadYouTubeVideo({
      accessToken: 'token', video: videoBuffer, mimeType: 'video/mp4', metadata: metadata(),
      onSession: async session => { sessions.push(session.offset) },
    })
    assert.equal(result.id, VIDEO_ID)
    assert.match(String(calls[2].headers.contentRange), /^bytes 10-/)
    assert.deepEqual(sessions, [0, 10])
  } finally { http.defaults.adapter = original }
})

test('an interrupted upload resumes from the saved session without re-uploading', async () => {
  const { http } = await import('../lib/oauth/http')
  const { uploadYouTubeVideo } = await import('../lib/youtube')
  const calls: Call[] = []
  let interrupted = false
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('uploadType=resumable')) {
      return { status: 200, headers: { location: 'https://upload.test/session/3' }, data: '' }
    }
    if (call.headers.contentRange === `bytes */${videoBuffer.length}`) {
      return { status: 308, headers: { range: 'bytes=0-31' }, data: '' }
    }
    if (!interrupted) {
      interrupted = true
      throw new Error('socket hang up')
    }
    return { status: 200, data: { id: VIDEO_ID } }
  })
  try {
    const result = await uploadYouTubeVideo({ accessToken: 'token', video: videoBuffer, mimeType: 'video/mp4', metadata: metadata() })
    assert.equal(result.id, VIDEO_ID)
    const resumed = calls.find(call => call.headers.contentRange === `bytes 32-${videoBuffer.length - 1}/${videoBuffer.length}`)
    assert.ok(resumed, calls.map(c => c.headers.contentRange).join(' | '))
  } finally { http.defaults.adapter = original }
})

test('quota exhaustion and invalid authorization produce actionable failures', async () => {
  const { http } = await import('../lib/oauth/http')
  const { uploadYouTubeVideo } = await import('../lib/youtube')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 403, body: { error: { errors: [{ reason: 'quotaExceeded' }] } } }))
    await assert.rejects(
      uploadYouTubeVideo({ accessToken: 'token', video: videoBuffer, mimeType: 'video/mp4', metadata: metadata() }),
      /daily quota is exhausted/i,
    )
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    await assert.rejects(
      uploadYouTubeVideo({ accessToken: 'token', video: videoBuffer, mimeType: 'video/mp4', metadata: metadata() }),
      /reconnect the channel/i,
    )
  } finally { http.defaults.adapter = original }
})

// ─── Delivery orchestration ────────────────────────────────────────────────

function uploadAdapter(calls: Call[], status: (id?: string) => any) {
  return adapter(calls, call => {
    if (call.url.includes('uploadType=resumable')) {
      return { status: 200, headers: { location: 'https://upload.test/session/x' }, data: '' }
    }
    if (call.url.startsWith('https://upload.test/session')) {
      return { status: 200, data: { id: VIDEO_ID, status: { privacyStatus: 'public' } } }
    }
    if (call.url.includes('/videos?part=status')) {
      return { data: { items: [{ id: VIDEO_ID, status: status(VIDEO_ID), processingDetails: status(VIDEO_ID).processing }] } }
    }
    if (call.url.includes('thumbnails/set')) return { data: {} }
    if (call.url.includes('playlistItems')) return { data: { id: 'PLI1' } }
    return { __error: true, status: 404, body: {} }
  })
}

test('delivery reports the privacy YouTube actually granted, not the request', async () => {
  const { http } = await import('../lib/oauth/http')
  const { publishYouTubeVideo } = await import('../lib/youtube')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = uploadAdapter(calls, () => ({ privacyStatus: 'private', uploadStatus: 'uploaded', processing: { processingStatus: 'succeeded' } }))
  try {
    const result = await publishYouTubeVideo({
      accessToken: 'token',
      videoUrl: 'https://res.cloudinary.com/demo/video/upload/v1/postify/owner/clip.mp4',
      meta: { ...metadata({ privacy: 'public' }) },
      targetId: 'target-1',
      scope: { ownerId: 'owner', cloudName: 'demo' },
      downloadVideo: async () => ({ buffer: videoBuffer, mimeType: 'video/mp4' }),
    })
    assert.equal(result.videoId, VIDEO_ID)
    assert.equal(result.externalStatus, 'private')
    assert.equal(result.url, `https://www.youtube.com/watch?v=${VIDEO_ID}`)
  } finally { http.defaults.adapter = original }
})

test('processing stays pending rather than pretending the video is live', async () => {
  const { http } = await import('../lib/oauth/http')
  const { publishYouTubeVideo } = await import('../lib/youtube')
  const original = http.defaults.adapter
  http.defaults.adapter = uploadAdapter([], () => ({ privacyStatus: 'public', uploadStatus: 'uploaded', processing: { processingStatus: 'processing' } }))
  try {
    const result = await publishYouTubeVideo({
      accessToken: 'token', videoUrl: 'https://res.cloudinary.com/demo/video/upload/v1/postify/owner/clip.mp4',
      meta: { ...metadata({ privacy: 'public' }) }, targetId: 'target-1', scope: { ownerId: 'owner', cloudName: 'demo' },
      downloadVideo: async () => ({ buffer: videoBuffer, mimeType: 'video/mp4' }),
      processingAttempts: 2,
    })
    assert.equal(result.externalStatus, 'processing')
  } finally { http.defaults.adapter = original }
})

test('processing rejection fails definitively and thumbnails being refused does not', async () => {
  const { http } = await import('../lib/oauth/http')
  const { publishYouTubeVideo } = await import('../lib/youtube')
  const base = {
    accessToken: 'token', videoUrl: 'https://res.cloudinary.com/demo/video/upload/v1/postify/owner/clip.mp4',
    targetId: 'target-1', scope: { ownerId: 'owner', cloudName: 'demo' },
    downloadVideo: async () => ({ buffer: videoBuffer, mimeType: 'video/mp4' }),
    downloadImage: async () => ({ buffer: Buffer.from('ffd8ffe001020304', 'hex'), mimeType: 'image/jpeg' }),
    processingAttempts: 1,
  }
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = uploadAdapter([], () => ({
      privacyStatus: 'private', uploadStatus: 'failed', processing: { processingStatus: 'failed' },
      failureReason: 'codec',
    }))
    await assert.rejects(publishYouTubeVideo({ ...base, meta: metadata() }), /rejected the video during processing/i)

    const calls: Call[] = []
    http.defaults.adapter = adapter(calls, call => {
      if (call.url.includes('uploadType=resumable')) return { status: 200, headers: { location: 'https://upload.test/session/x' }, data: '' }
      if (call.url.startsWith('https://upload.test/session')) return { status: 200, data: { id: VIDEO_ID } }
      if (call.url.includes('/videos?part=status')) {
        return { data: { items: [{ id: VIDEO_ID, status: { privacyStatus: 'public', uploadStatus: 'uploaded' }, processingDetails: { processingStatus: 'succeeded' } }] } }
      }
      if (call.url.includes('thumbnails/set')) return { __error: true, status: 403, body: {} }
      return { data: {} }
    })
    const result = await publishYouTubeVideo({
      ...base, meta: { ...metadata({ privacy: 'public', thumbnailUrl: 'https://res.cloudinary.com/demo/image/upload/v1/postify/owner/thumb.jpg', playlistId: 'PL1234567890' }) },
    })
    assert.equal(result.externalStatus, 'public')
    assert.ok(calls.some(call => call.url.includes('thumbnails/set')))
    assert.ok(calls.some(call => call.url.includes('playlistItems')))
  } finally { http.defaults.adapter = original }
})

// ─── Database publishing ───────────────────────────────────────────────────

const VIDEO_NAME = '11111111-2222-3333-4444-555555555555-64'
writeFileSync(join(MEDIA_DIR, `${VIDEO_NAME}.mp4`), videoBuffer)

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `yt-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'YOUTUBE', accountType: 'CHANNEL', externalId: 'UC123',
      name: 'Postify Channel', handle: 'postify', accessToken: encryptSecret('yt-access-token'),
    },
  })
  return { prisma, user, account }
}

function videoUrl(userId: string) {
  return `https://res.cloudinary.com/demo/video/upload/v1/postify/${userId}/${VIDEO_NAME}.mp4`
}

test('YouTube publish persists the video id, URL and actual status', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = uploadAdapter(calls, () => ({
    privacyStatus: 'private', uploadStatus: 'uploaded', processing: { processingStatus: 'succeeded' },
  }))
  try {
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Shared caption', mediaUrls: [videoUrl(user.id)], mediaTypes: ['video'],
        status: 'PUBLISHING',
        targets: {
          create: [{
            socialAccountId: account.id,
            youtubeTitle: 'My YouTube video',
            youtubeDescription: 'A description',
            youtubeTags: ['postify', 'video'],
            youtubeCategoryId: '22',
            youtubePrivacy: 'public',
            youtubeMadeForKids: false,
            youtubeSynthetic: true,
          }],
        },
      },
    })
    await publishPost(post.id, { mediaCloudName: 'demo' })
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, VIDEO_ID)
    assert.equal(target.externalUrl, `https://www.youtube.com/watch?v=${VIDEO_ID}`)
    assert.equal(target.externalStatus, 'private')
    const init = calls.find(call => call.url.includes('uploadType=resumable'))
    assert.equal(init?.data.snippet.title, 'My YouTube video')
    assert.equal(init?.data.status.privacyStatus, 'public')
    assert.equal(init?.data.status.containsSyntheticMedia, true)
    const put = calls.find(call => call.method === 'PUT' && call.url.startsWith('https://upload.test/session'))
    assert.equal(put?.data.length, videoBuffer.length)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('YouTube publishes alongside Telegram and respects future schedules', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const telegram = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: '-1001234567890',
      name: 'Channel', accessToken: encryptSecret('123456789:AAHtestTokenForUnitTestsOnly_123'),
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    if (call.url.includes('telegram.org')) return { data: { ok: true, result: { message_id: 5 } } }
    if (call.url.includes('uploadType=resumable')) return { status: 200, headers: { location: 'https://upload.test/session/x' }, data: '' }
    if (call.url.startsWith('https://upload.test/session')) return { status: 200, data: { id: VIDEO_ID } }
    if (call.url.includes('/videos?part=status')) {
      return { data: { items: [{ id: VIDEO_ID, status: { privacyStatus: 'unlisted', uploadStatus: 'uploaded' }, processingDetails: { processingStatus: 'succeeded' } }] } }
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const future = await prisma.post.create({
      data: {
        userId: user.id, text: 'Scheduled caption', mediaUrls: [videoUrl(user.id)], mediaTypes: ['video'],
        // Well beyond the schedule-recovery horizon so a concurrent recovery
        // test never enqueues (or counts) this fixture post.
        status: 'SCHEDULED', scheduledAt: new Date(Date.now() + 3 * 24 * 3_600_000),
        targets: { create: [{
          socialAccountId: account.id, youtubeTitle: 'Future video', youtubeCategoryId: '22',
          youtubePrivacy: 'unlisted', youtubeMadeForKids: false,
        }] },
      },
    })
    await publishPost(future.id, { mediaCloudName: 'demo' })
    assert.equal(calls.length, 0, 'a future schedule must not upload early')
    assert.equal((await prisma.postTarget.findFirstOrThrow({ where: { postId: future.id } })).status, 'PENDING')

    const due = await prisma.post.create({
      data: {
        userId: user.id, text: 'Shared caption', mediaUrls: [videoUrl(user.id)], mediaTypes: ['video'],
        status: 'PUBLISHING',
        targets: { create: [
          { socialAccountId: account.id, youtubeTitle: 'Multi video', youtubeCategoryId: '22', youtubePrivacy: 'unlisted', youtubeMadeForKids: false },
          { socialAccountId: telegram.id },
        ] },
      },
    })
    await publishPost(due.id, { mediaCloudName: 'demo' })
    const targets = await prisma.postTarget.findMany({ where: { postId: due.id } })
    assert.equal(targets.filter(t => t.status === 'SUCCESS').length, 2, targets.map(t => t.errorMessage).join(' | '))
    assert.equal(targets.find(t => t.socialAccountId === account.id)?.externalStatus, 'unlisted')
    assert.equal(targets.find(t => t.socialAccountId === telegram.id)?.externalPostId, '5')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('quota exhaustion fails with an actionable message; network loss stays uncertain', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const original = http.defaults.adapter
  const create = () => prisma.post.create({
    data: {
      userId: user.id, text: 'caption', mediaUrls: [videoUrl(user.id)], mediaTypes: ['video'], status: 'PUBLISHING',
      targets: { create: [{ socialAccountId: account.id, youtubeTitle: 'Quota video', youtubeCategoryId: '22', youtubePrivacy: 'private', youtubeMadeForKids: false }] },
    },
  })
  try {
    http.defaults.adapter = adapter([], () => ({ __error: true, status: 403, body: { error: { errors: [{ reason: 'quotaExceeded' }] } } }))
    const quota = await create()
    await publishPost(quota.id, { mediaCloudName: 'demo' })
    const quotaTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: quota.id } })
    assert.equal(quotaTarget.status, 'FAILED')
    assert.match(String(quotaTarget.errorMessage), /quota is exhausted/i)

    http.defaults.adapter = (async () => { throw new Error('socket hang up') }) as any
    const network = await create()
    await publishPost(network.id, { mediaCloudName: 'demo' })
    const networkTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: network.id } })
    assert.equal(networkTarget.status, 'FAILED')
    assert.ok(String(networkTarget.errorMessage).startsWith('[UNCERTAIN]'))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('connection health verifies the YouTube channel without leaking tokens', async () => {
  const { http } = await import('../lib/oauth/http')
  const { baseHealth, probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')
  const account = {
    id: 'yt-1', platform: 'YOUTUBE', accountType: 'CHANNEL', name: 'Postify Channel',
    externalId: 'UC123', accessToken: encryptSecret('secret-token'), isActive: true, tokenExpiry: null,
  }
  assert.equal(baseHealth(account).publishingCapability, 'implemented')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = adapter([], () => ({ data: { items: [{ id: 'UC123', snippet: { title: 'Postify Channel' } }] } }))
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.equal(healthy.identityDetail, 'Postify Channel')
    assert.ok(!JSON.stringify(healthy).includes('secret-token'))

    http.defaults.adapter = adapter([], () => ({ __error: true, status: 401, body: {} }))
    const rejected = await probeIdentity(account)
    assert.equal(rejected.identity, 'failed')
    assert.equal(rejected.reconnectRequired, true)
  } finally { http.defaults.adapter = original }
})
