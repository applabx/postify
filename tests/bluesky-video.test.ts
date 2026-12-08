import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.CLOUDINARY_CLOUD_NAME = 'demo'
process.env.NEXT_PUBLIC_APP_URL = 'https://postify.test'
process.env.BLUESKY_API_ORIGIN = 'https://pds.test'
process.env.BLUESKY_VIDEO_ORIGIN = 'https://video.test'
process.env.BLUESKY_VIDEO_POLL_INTERVAL_MS = '0'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

// Managed-media fixture seam: tiny valid MP4/JPEG headers served from disk.
const mediaDir = mkdtempSync(join(tmpdir(), 'postify-bluesky-'))
const mp4Bytes = Buffer.alloc(32)
mp4Bytes.writeUInt32BE(24, 0)
mp4Bytes.write('ftyp', 4, 'ascii')
mp4Bytes.write('isom', 8, 'ascii')
writeFileSync(join(mediaDir, 'clip.mp4'), mp4Bytes)
writeFileSync(join(mediaDir, 'pic.jpg'), Buffer.from('ffd8ffe000104a4649460001', 'hex'))
process.env.ALLOW_MEDIA_FIXTURES = 'true'
process.env.MEDIA_DOWNLOAD_FIXTURE_DIR = mediaDir

after(async () => {
  process.env.ALLOW_MEDIA_FIXTURES = 'false'
  rmSync(mediaDir, { recursive: true, force: true })
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const PDS = 'https://pds.test'
const VIDEO = 'https://video.test'
const DID = 'did:plc:testuser'
const HANDLE = 'postify.bsky.social'
const URI = 'at://did:plc:testuser/app.bsky.feed.post/3jzabcdef'
const BLOB = { $type: 'blob', ref: { $link: 'bafkreivideo' }, mimeType: 'video/mp4', size: 1234 }

type Call = { method: string; url: string; data: any; params: any; headers: any }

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
    const data = Buffer.isBuffer(config.data) ? config.data
      : typeof config.data === 'string' ? tryJson(config.data) : config.data
    const call: Call = {
      method: String(config.method).toUpperCase(),
      url: String(config.url),
      data,
      params: config.params ?? {},
      headers: config.headers ?? {},
    }
    calls.push(call)
    const response = await handler(call)
    if (response?.__error) throw axiosErr(response.status, response.body)
    if (response?.__networkError) throw new Error('socket hang up')
    return { data: response.data, status: response.status ?? 200, statusText: 'OK', headers: {}, config }
  }) as any
}

const callsOf = (calls: Call[], suffix: string) => calls.filter(call => call.url.includes(suffix))

function blueskyAdapter(
  calls: Call[],
  overrides: {
    session?: Record<string, unknown>
    limits?: Record<string, unknown>
    job?: (attempt: number) => { state: string; blob?: unknown; failureCode?: string; message?: string }
    uploadError?: { status: number; body?: unknown }
    createRecordError?: 'network' | 'http'
    createRecordStatus?: number
    uploadResponse?: Record<string, unknown>
    imageBlob?: unknown
  } = {},
) {
  let jobAttempts = 0
  return adapter(calls, call => {
    if (call.url === `${PDS}/xrpc/com.atproto.server.getSession`) {
      return {
        data: {
          did: DID,
          handle: HANDLE,
          emailConfirmed: true,
          didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.test' }] },
          ...overrides.session,
        },
      }
    }
    if (call.url === `${PDS}/xrpc/com.atproto.server.getServiceAuth`) {
      return { data: { token: `service-${call.params.lxm}` } }
    }
    if (call.url === `${VIDEO}/xrpc/app.bsky.video.getUploadLimits`) {
      return { data: { canUpload: true, remainingDailyVideos: 100, remainingDailyBytes: 40_000_000_000, ...overrides.limits } }
    }
    if (call.url.startsWith(`${VIDEO}/xrpc/app.bsky.video.uploadVideo`)) {
      if (overrides.uploadError) return { __error: true, ...overrides.uploadError }
      return { data: overrides.uploadResponse ?? { jobStatus: { jobId: 'job-1', did: DID, state: 'JOB_STATE_CREATED' } } }
    }
    if (call.url === `${VIDEO}/xrpc/app.bsky.video.getJobStatus`) {
      const next = overrides.job?.(++jobAttempts) ?? { state: 'JOB_STATE_ENCODING' }
      return { data: { jobStatus: { jobId: 'job-1', did: DID, progress: 50, ...next } } }
    }
    if (call.url === `${PDS}/xrpc/com.atproto.repo.uploadBlob`) {
      return { data: { blob: overrides.imageBlob ?? { $type: 'blob', ref: { $link: 'bafkreiimage' }, mimeType: 'image/jpeg', size: 12 } } }
    }
    if (call.url === `${PDS}/xrpc/com.atproto.repo.createRecord`) {
      if (overrides.createRecordError === 'network') return { __networkError: true }
      if (overrides.createRecordError === 'http') return { __error: true, status: overrides.createRecordStatus ?? 400, body: { error: 'InvalidRequest', message: 'bad record' } }
      return { data: { uri: URI, cid: 'bafyreicid' } }
    }
    return { __error: true, status: 404, body: { error: 'NotFound', message: call.url } }
  })
}

// ─── Service auth / limits ─────────────────────────────────────────────────

test('Bluesky service auth scopes upload to the PDS and limits/status to the video service', async () => {
  const { http } = await import('../lib/oauth/http')
  const { getBlueskyServiceToken, getBlueskyVideoLimits, getBlueskyVideoJob } = await import('../lib/oauth/bluesky')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls)
  try {
    await getBlueskyServiceToken({ accessJwt: 'jwt', aud: 'did:web:pds.test', lxm: 'com.atproto.repo.uploadBlob', expSeconds: 1800 })
    const limitToken = await getBlueskyServiceToken({ accessJwt: 'jwt', aud: 'did:web:video.bsky.app', lxm: 'app.bsky.video.getUploadLimits' })
    assert.equal(limitToken, 'service-app.bsky.video.getUploadLimits')
    await getBlueskyVideoLimits('jwt')
    await getBlueskyVideoJob('jwt', 'job-1')

    const authCalls = callsOf(calls, '/com.atproto.server.getServiceAuth')
    assert.equal(authCalls[0].params.aud, 'did:web:pds.test')
    assert.equal(authCalls[0].params.lxm, 'com.atproto.repo.uploadBlob')
    assert.ok(Number(authCalls[0].params.exp) > Math.floor(Date.now() / 1000) + 1700)
    assert.equal(authCalls[1].params.aud, 'did:web:video.bsky.app')
    assert.equal(authCalls[2].params.lxm, 'app.bsky.video.getUploadLimits')
    assert.equal(authCalls[3].params.lxm, 'app.bsky.video.getJobStatus')
    assert.equal(callsOf(calls, '/app.bsky.video.getUploadLimits')[0].headers.Authorization, 'Bearer service-app.bsky.video.getUploadLimits')
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ────────────────────────────────────────────────────────────

async function fixture({ media = 'video', alt = 'A short clip', width = 1080, height = 1920 }: {
  media?: 'video' | 'image' | 'text'
  alt?: string
  width?: number
  height?: number
} = {}) {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `bluesky-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'BLUESKY', accountType: 'PERSONAL', externalId: DID,
      name: 'Postify Bluesky', handle: HANDLE, accessToken: encryptSecret('access-token'),
      refreshToken: encryptSecret('refresh-token'),
    },
  })
  const mediaUrls = media === 'video'
    ? [`https://res.cloudinary.com/demo/video/upload/v1/postify/${user.id}/clip.mp4`]
    : media === 'image'
      ? [`https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/pic.jpg`]
      : []
  const post = await prisma.post.create({
    data: {
      userId: user.id,
      text: 'Bluesky native video e2e https://example.test #postify @friend.bsky.social',
      mediaUrls,
      mediaTypes: media === 'text' ? [] : [media],
      status: 'PUBLISHING',
      targets: {
        create: [{
          socialAccountId: account.id,
          blueskyVideoAlt: media === 'video' ? alt : null,
          blueskyVideoWidth: media === 'video' ? width : null,
          blueskyVideoHeight: media === 'video' ? height : null,
        }],
      },
    },
  })
  return { prisma, user, account, post }
}

async function cleanup(prisma: any, user: any) {
  await prisma.post.deleteMany({ where: { userId: user.id } })
  await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
}

test('Bluesky uploads once, waits for processing, and creates a native video embed', { skip }, async () => {
  const { prisma, user, post } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls, {
    job: attempt => attempt === 1
      ? { state: 'JOB_STATE_ENCODING' }
      : { state: 'JOB_STATE_COMPLETED', blob: BLOB },
  })
  try {
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, URI)
    assert.equal(target.externalUrl, `https://bsky.app/profile/${HANDLE}/post/3jzabcdef`)
    assert.equal(target.providerContainerId, 'job-1')
    assert.equal((target.providerUploadState as any).published, true)

    const uploads = callsOf(calls, '/app.bsky.video.uploadVideo')
    assert.equal(uploads.length, 1)
    const uploadUrl = new URL(uploads[0].url)
    assert.equal(uploadUrl.searchParams.get('did'), DID)
    assert.match(String(uploadUrl.searchParams.get('name')), /^postify-.+\.mp4$/)
    assert.equal(uploads[0].headers['Content-Type'], 'video/mp4')
    assert.ok(Buffer.isBuffer(uploads[0].data) && uploads[0].data.length === mp4Bytes.length)

    const statusCalls = callsOf(calls, '/app.bsky.video.getJobStatus')
    assert.ok(statusCalls.length >= 2, 'processing was polled')

    const creates = callsOf(calls, '/com.atproto.repo.createRecord')
    assert.equal(creates.length, 1)
    const record = creates[0].data.record
    assert.equal(record.text, 'Bluesky native video e2e https://example.test #postify @friend.bsky.social')
    assert.equal(record.embed.$type, 'app.bsky.embed.video')
    assert.deepEqual(record.embed.video, BLOB)
    assert.equal(record.embed.alt, 'A short clip')
    assert.deepEqual(record.embed.aspectRatio, { width: 1080, height: 1920 })
  } finally {
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('Bluesky processing timeout keeps the job and refresh publishes without re-uploading', { skip }, async () => {
  process.env.BLUESKY_VIDEO_POLL_ATTEMPTS = '1'
  const { prisma, user, post } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const calls: Call[] = []
  let complete = false
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls, {
    job: () => complete
      ? { state: 'JOB_STATE_COMPLETED', blob: BLOB }
      : { state: 'JOB_STATE_ENCODING' },
  })
  try {
    await publishPost(post.id)
    const pending = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(pending.status, 'FAILED')
    assert.equal(pending.externalStatus, 'processing')
    assert.equal(pending.providerContainerId, 'job-1')
    assert.equal(callsOf(calls, '/app.bsky.video.uploadVideo').length, 1)
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 0)

    complete = true
    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    const published = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(published.status, 'SUCCESS', published.errorMessage ?? '')
    assert.equal(published.externalPostId, URI)
    assert.equal(callsOf(calls, '/app.bsky.video.uploadVideo').length, 1, 'refresh reuses the uploaded job')
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 1)
  } finally {
    process.env.BLUESKY_VIDEO_POLL_ATTEMPTS = '2'
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('Bluesky processing failure clears the job for a safe retry', { skip }, async () => {
  const { prisma, user, post } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls, {
    job: () => ({ state: 'JOB_STATE_FAILED', failureCode: 'encoding_failure', message: 'unsupported codec' }),
  })
  try {
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(String(target.errorMessage), /encoding_failure/)
    assert.equal(target.providerContainerId, null)
    assert.equal(target.providerUploadState, null)
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 0)
  } finally {
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('verified email, account upload limits and provider rate limits block with actionable errors', { skip }, async () => {
  const { prisma, user, post } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const original = http.defaults.adapter
  try {
    const unverifiedCalls: Call[] = []
    http.defaults.adapter = blueskyAdapter(unverifiedCalls, { session: { emailConfirmed: false } })
    await publishPost(post.id)
    let target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(String(target.errorMessage), /verified email/i)
    assert.equal(callsOf(unverifiedCalls, '/app.bsky.video.uploadVideo').length, 0)

    await prisma.postTarget.updateMany({ where: { postId: post.id }, data: { status: 'PENDING', errorMessage: null, dispatchAttemptId: null, attemptStartedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    const limitedCalls: Call[] = []
    http.defaults.adapter = blueskyAdapter(limitedCalls, { limits: { canUpload: false, message: 'Daily limit reached' } })
    await publishPost(post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(String(target.errorMessage), /Daily limit reached/)
    assert.equal(callsOf(limitedCalls, '/app.bsky.video.uploadVideo').length, 0)

    await prisma.postTarget.updateMany({ where: { postId: post.id }, data: { status: 'PENDING', errorMessage: null, dispatchAttemptId: null, attemptStartedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    const rateCalls: Call[] = []
    http.defaults.adapter = adapter(rateCalls, call => {
      if (call.url.includes('com.atproto.server.getSession')) return { data: { did: DID, handle: HANDLE, emailConfirmed: true } }
      if (call.url.includes('com.atproto.server.getServiceAuth')) return { data: { token: 'svc' } }
      if (call.url.includes('/app.bsky.video.getUploadLimits')) return { __error: true, status: 429, body: {} }
      return { __error: true, status: 404, body: {} }
    })
    await publishPost(post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(String(target.errorMessage), /rate-limited/i)
    assert.equal(callsOf(rateCalls, '/app.bsky.video.uploadVideo').length, 0)

    await prisma.postTarget.updateMany({ where: { postId: post.id }, data: { status: 'PENDING', errorMessage: null, dispatchAttemptId: null, attemptStartedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    const authCalls: Call[] = []
    http.defaults.adapter = adapter(authCalls, call => {
      if (call.url.includes('com.atproto.server.getSession')) return { data: { did: DID, handle: HANDLE, emailConfirmed: true } }
      if (call.url.includes('com.atproto.server.getServiceAuth')) return { __error: true, status: 401, body: {} }
      return { __error: true, status: 404, body: {} }
    })
    await publishPost(post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.match(String(target.errorMessage), /REAUTH_REQUIRED|Reconnect/i)
  } finally {
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('an ambiguous createRecord is uncertain and is never repeated', { skip }, async () => {
  const { prisma, user, post } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const { refreshDeliveredStatuses } = await import('../lib/status-refresh')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls, {
    job: () => ({ state: 'JOB_STATE_COMPLETED', blob: BLOB }),
    createRecordError: 'network',
  })
  try {
    await publishPost(post.id)
    let target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.ok(String(target.errorMessage).startsWith('[UNCERTAIN]'))
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 1)

    await prisma.postTarget.updateMany({ where: { postId: post.id }, data: { status: 'PENDING', errorMessage: null, dispatchAttemptId: null, attemptStartedAt: null } })
    await prisma.post.update({ where: { id: post.id }, data: { status: 'PUBLISHING' } })
    await publishPost(post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'FAILED')
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 1, 'a second createRecord is never sent')

    await refreshDeliveredStatuses({ limit: 10, now: Date.now() + 1000 })
    assert.equal(callsOf(calls, '/com.atproto.repo.createRecord').length, 1)
  } finally {
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('text, links and images still publish without a video embed', { skip }, async () => {
  const { prisma, user, post } = await fixture({ media: 'text' })
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = blueskyAdapter(calls)
  try {
    await publishPost(post.id)
    let target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    let record = callsOf(calls, '/com.atproto.repo.createRecord')[0].data.record
    assert.equal(record.text, 'Bluesky native video e2e https://example.test #postify @friend.bsky.social')
    assert.equal(record.embed, undefined)

    const image = await fixture({ media: 'image' })
    calls.length = 0
    await publishPost(image.post.id)
    target = await prisma.postTarget.findFirstOrThrow({ where: { postId: image.post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    record = callsOf(calls, '/com.atproto.repo.createRecord')[0].data.record
    assert.equal(record.embed.$type, 'app.bsky.embed.images')
    assert.equal(record.embed.images.length, 1)
    assert.equal(callsOf(calls, '/com.atproto.repo.uploadBlob').length, 1)
    await cleanup(prisma, image.user)
  } finally {
    http.defaults.adapter = original
    await cleanup(prisma, user)
  }
})

test('multiple Bluesky accounts publish their own video alt text', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const user = await prisma.user.create({ data: { email: `bluesky-multi-${Date.now()}@test.invalid` } })
  const didB = 'did:plc:seconduser'
  const handleB = 'second.bsky.social'
  const accountA = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'BLUESKY', accountType: 'PERSONAL', externalId: DID,
      name: 'Postify Bluesky', handle: HANDLE, accessToken: encryptSecret('token-a'),
    },
  })
  const accountB = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'BLUESKY', accountType: 'PERSONAL', externalId: didB,
      name: 'Second Bluesky', handle: handleB, accessToken: encryptSecret('token-b'),
    },
  })
  const mediaUrl = `https://res.cloudinary.com/demo/video/upload/v1/postify/${user.id}/clip.mp4`
  const post = await prisma.post.create({
    data: {
      userId: user.id, text: 'Two Bluesky accounts', mediaUrls: [mediaUrl], mediaTypes: ['video'],
      status: 'PUBLISHING',
      targets: {
        create: [
          { socialAccountId: accountA.id, blueskyVideoAlt: 'Alt A', blueskyVideoWidth: 320, blueskyVideoHeight: 176 },
          { socialAccountId: accountB.id, blueskyVideoAlt: 'Alt B', blueskyVideoWidth: 320, blueskyVideoHeight: 176 },
        ],
      },
    },
  })
  const calls: Call[] = []
  const jobs = new Map<string, { did: string; bytes: number }>()
  let uploads = 0
  let records = 0
  const original = http.defaults.adapter
  http.defaults.adapter = adapter(calls, call => {
    const auth = String(call.headers.Authorization || '')
    if (call.url.includes('com.atproto.server.getSession')) {
      const second = auth === 'Bearer token-b'
      return {
        data: {
          did: second ? didB : DID,
          handle: second ? handleB : HANDLE,
          emailConfirmed: true,
          didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.test' }] },
        },
      }
    }
    if (call.url.includes('com.atproto.server.getServiceAuth')) return { data: { token: 'svc' } }
    if (call.url.includes('app.bsky.video.getUploadLimits')) {
      return { data: { canUpload: true, remainingDailyVideos: 100, remainingDailyBytes: 40_000_000_000 } }
    }
    if (call.url.startsWith(`${VIDEO}/xrpc/app.bsky.video.uploadVideo`)) {
      const jobId = `multi-job-${++uploads}`
      const did = new URL(call.url).searchParams.get('did') || ''
      jobs.set(jobId, { did, bytes: call.data.length })
      return { data: { jobStatus: { jobId, did, state: 'JOB_STATE_ENCODING' } } }
    }
    if (call.url.includes('app.bsky.video.getJobStatus')) {
      const jobId = call.params.jobId
      const job = jobs.get(jobId)
      return {
        data: {
          jobStatus: {
            jobId, did: job?.did, state: 'JOB_STATE_COMPLETED',
            blob: { $type: 'blob', ref: { $link: `blob-${jobId}` }, mimeType: 'video/mp4', size: job?.bytes },
          },
        },
      }
    }
    if (call.url.includes('com.atproto.repo.createRecord')) {
      const rkey = `3jzmulti${++records}`
      return { data: { uri: `at://${call.data.repo}/app.bsky.feed.post/${rkey}`, cid: `cid-${records}` } }
    }
    return { __error: true, status: 404, body: {} }
  })
  try {
    await publishPost(post.id)
    const targets = await prisma.postTarget.findMany({ where: { postId: post.id } })
    assert.equal(targets.length, 2)
    assert.ok(targets.every(target => target.status === 'SUCCESS'), targets.map(target => target.errorMessage).join('; '))
    assert.equal(targets.filter(target => target.externalUrl?.includes(handleB)).length, 1)
    assert.equal(targets.filter(target => target.externalUrl?.includes(HANDLE)).length, 1)
    const created = calls.filter(call => call.url.includes('com.atproto.repo.createRecord'))
    assert.equal(created.length, 2)
    const alts = created.map(call => call.data.record.embed.alt).sort()
    assert.deepEqual(alts, ['Alt A', 'Alt B'])
    assert.equal(calls.filter(call => call.url.startsWith(`${VIDEO}/xrpc/app.bsky.video.uploadVideo`)).length, 2)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

// ─── Health ────────────────────────────────────────────────────────────────

test('Bluesky connection health surfaces video eligibility without leaking credentials', async () => {
  const { http } = await import('../lib/oauth/http')
  const { probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')
  const account = {
    id: 'bsky-1', platform: 'BLUESKY', accountType: 'PERSONAL', name: 'Postify Bluesky',
    externalId: DID, handle: HANDLE, accessToken: encryptSecret('secret-token'), isActive: true,
    tokenExpiry: new Date(Date.now() + 86_400_000),
  }
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = blueskyAdapter([], { limits: { canUpload: true, remainingDailyVideos: 42, remainingDailyBytes: 12_500_000_000 } })
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.equal(healthy.identityDetail, HANDLE)
    assert.match(String(healthy.videoDetail), /eligible/)
    assert.match(String(healthy.videoDetail), /42 videos/)
    assert.ok(!JSON.stringify(healthy).includes('secret-token'))

    http.defaults.adapter = blueskyAdapter([], { session: { emailConfirmed: false } })
    const unverified = await probeIdentity(account)
    assert.equal(unverified.identity, 'confirmed')
    assert.match(String(unverified.videoDetail), /verify/i)

    http.defaults.adapter = blueskyAdapter([], { limits: { canUpload: false, message: 'too many uploads' } })
    const blocked = await probeIdentity(account)
    assert.equal(blocked.identity, 'confirmed')
    assert.match(String(blocked.videoDetail), /blocked.*too many uploads/i)
  } finally {
    http.defaults.adapter = original
  }
})
