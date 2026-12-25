import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import {
  canonicalJson,
  captionHash,
  handleInternalAccounts,
  handleInternalPublish,
  loadInternalBrands,
  mediaUrlHash,
  signInternalEnvelope,
  verifyInternalEnvelope,
  type InternalAccountRow,
  type InternalEnvelope,
  type InternalExecutionRow,
  type InternalExecutionStore,
  type InternalPostSubmission,
  type InternalPublishDeps,
  type InternalTargetRow,
} from '../lib/internal-publish'
import { isOpenClawManagedSubmission, openClawSubmissionKey } from '../lib/openclaw-managed'
import { canonicalArticleKey, tagUrlWithUtm } from '../lib/analytics/utm'

const NOW = Date.parse('2026-12-22T10:00:00.000Z')
const SERVICE_SECRET = 'service-test-secret-not-for-production'
const ENVELOPE_SECRET = 'envelope-test-secret-not-for-production'
const AUTH = `Bearer ${SERVICE_SECRET}`
const ARTICLE_URL = 'https://blog.9cv9.com/top-10-best-human-services-software-for-2027/'
const MEDIA_URL = 'https://blog.9cv9.com/wp-content/uploads/2026/12/9cv9-human-services-software-2027-featured.png'
const CAPTION = `A practical look at the tradeoffs teams face when choosing human services software.\n${ARTICLE_URL}\n#9cv9`

function brandConfig(overrides: Record<string, unknown> = {}) {
  return {
    ownerEmail: 'owner@9cv9.test',
    platforms: ['facebook', 'instagram', 'threads', 'telegram'],
    accounts: [
      {
        postifyAccountId: 'acc_fb',
        providerAccountId: '1234567890',
        accountUrl: 'https://www.facebook.com/9cv9.official/',
        openclawAccountId: 'fb-9cv9',
      },
    ],
    articleHosts: ['blog.9cv9.com'],
    mediaHosts: ['blog.9cv9.com'],
    ...overrides,
  }
}

const ENV: Record<string, string | undefined> = {
  POSTIFY_INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
  POSTIFY_INTERNAL_ENVELOPE_SECRET: ENVELOPE_SECRET,
  POSTIFY_INTERNAL_BRANDS: JSON.stringify({ '9cv9': brandConfig() }),
  CLOUDINARY_CLOUD_NAME: 'demo',
  CLOUDINARY_API_KEY: 'key',
  CLOUDINARY_API_SECRET: 'secret',
}

function makePayload(overrides: Partial<InternalEnvelope> = {}): InternalEnvelope {
  const base: InternalEnvelope = {
    v: 1,
    approvalId: 'ap_9fd6610f3a264f18',
    executionId: 'exec_0123456789abcdef0123456789abcdef',
    brandId: '9cv9',
    articleId: 'art_abc123',
    articleUrl: ARTICLE_URL,
    platform: 'facebook',
    accountId: 'fb-9cv9',
    accountUrl: 'https://www.facebook.com/9cv9.official/',
    destinationAccountId: 'acc_fb',
    providerAccountId: '1234567890',
    captionRevision: 1,
    captionHash: captionHash(CAPTION),
    caption: CAPTION,
    mediaUrl: MEDIA_URL,
    mediaHash: mediaUrlHash(MEDIA_URL),
    issuedAt: new Date(NOW - 1000).toISOString(),
    expiresAt: new Date(NOW + 5 * 60_000).toISOString(),
  }
  const merged = { ...base, ...overrides }
  if (overrides.caption !== undefined && overrides.captionHash === undefined) {
    merged.captionHash = captionHash(overrides.caption)
  }
  if (overrides.mediaUrl !== undefined && overrides.mediaHash === undefined) {
    merged.mediaHash = overrides.mediaUrl ? mediaUrlHash(overrides.mediaUrl) : null
  }
  return merged
}

function envelopeBody(payload: InternalEnvelope): { envelope: string } {
  return { envelope: signInternalEnvelope(payload, ENVELOPE_SECRET) }
}

function makeStore() {
  const rows = new Map<string, InternalExecutionRow>()
  let seq = 0
  const store: InternalExecutionStore = {
    async findByExecutionId(executionId) {
      return rows.get(executionId) ?? null
    },
    async findByApproval(approvalId, platform, destinationAccountId) {
      return [...rows.values()].find(row =>
        row.approvalId === approvalId && row.platform === platform && row.destinationAccountId === destinationAccountId,
      ) ?? null
    },
    async create(data) {
      const row: InternalExecutionRow = {
        id: `row_${++seq}`,
        ...data,
        postId: null,
        providerPostId: null,
        providerUrl: null,
        providerStatus: null,
        errorMessage: null,
      }
      rows.set(data.executionId, row)
      return row
    },
    async update(id, data) {
      const row = [...rows.values()].find(item => item.id === id)
      if (!row) throw new Error('missing execution row')
      Object.assign(row, data)
      return row
    },
  }
  return { rows, store }
}

const FACEBOOK_ACCOUNT: InternalAccountRow = {
  id: 'acc_fb',
  userId: 'user_1',
  platform: 'FACEBOOK',
  accountType: 'PAGE',
  externalId: '1234567890',
  name: '9cv9',
  handle: '9cv9.official',
  isActive: true,
  tokenExpiry: null,
}

const SUCCESS_TARGET: InternalTargetRow = {
  id: 'target_1',
  status: 'SUCCESS',
  externalPostId: '1234567890_999',
  externalUrl: null,
  externalStatus: 'published',
  errorMessage: null,
  dispatchAttemptId: 'attempt_1',
  attemptStartedAt: new Date(NOW),
  publishedAt: new Date(NOW).toISOString(),
  socialAccount: { handle: '9cv9.official' },
}

function makeDeps(overrides: Partial<InternalPublishDeps> = {}) {
  const { rows, store } = makeStore()
  const calls = {
    createPost: [] as InternalPostSubmission[],
    publishPost: [] as string[],
    ingestMedia: [] as string[],
  }
  const {
    publishPost: publishOverride,
    createPost: createOverride,
    ingestMedia: ingestOverride,
    ...restOverrides
  } = overrides
  const deps: InternalPublishDeps = {
    env: ENV,
    now: () => NOW,
    db: store,
    findOwnerByEmail: async email => email.toLowerCase() === 'owner@9cv9.test' ? { id: 'user_1' } : null,
    findAccountById: async id => id === 'acc_fb' ? FACEBOOK_ACCOUNT : null,
    ingestMedia: async ({ mediaUrl }) => {
      calls.ingestMedia.push(mediaUrl)
      if (ingestOverride) return ingestOverride({ mediaUrl, ownerId: 'user_1', env: ENV })
      return {
        mediaUrls: ['https://res.cloudinary.com/demo/image/upload/v1/postify/user_1/openclaw.png'],
        mediaTypes: ['image'],
      }
    },
    createPost: async input => {
      calls.createPost.push(input)
      if (createOverride) return createOverride(input)
      return { post: { id: 'post_1' } }
    },
    publishPost: async postId => {
      calls.publishPost.push(postId)
      if (publishOverride) return publishOverride(postId)
      return { status: 'PUBLISHED' }
    },
    findTarget: async () => SUCCESS_TARGET,
    getInstagramPermalink: async () => null,
    platformConfigured: () => true,
    mediaConfigured: () => true,
    logError: () => {},
    ...restOverrides,
  }
  return { deps, calls, rows }
}

// ---------------------------------------------------------------------------
// Crypto / envelope verification
// ---------------------------------------------------------------------------

test('canonical JSON sorts object keys deterministically for Python parity', () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: 2, c: ['x', { z: 1, y: 2 }] } }),
    '{"a":{"c":["x",{"y":2,"z":1}],"d":2},"b":1}',
  )
})

test('caption and media hashes match the OpenClaw engine formulas', () => {
  assert.equal(captionHash('hello'), createHash('sha256').update('hello', 'utf8').digest('hex'))
  assert.equal(
    mediaUrlHash(MEDIA_URL),
    createHash('sha256').update(`url:${MEDIA_URL}`, 'utf8').digest('hex'),
  )
  assert.equal(mediaUrlHash(MEDIA_URL), 'cf72015fcb0f8645cb5cb10b7c3be4931cbf5d863a732b17d87e2d4b90829b16')
})

test('signed envelope verifies and binds request hash', () => {
  const payload = makePayload()
  const signed = signInternalEnvelope(payload, ENVELOPE_SECRET)
  const result = verifyInternalEnvelope(signed, ENVELOPE_SECRET, NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.payload, payload)
  assert.equal(result.requestHash.length, 64)
})

test('tampered, wrong-secret and malformed envelopes are rejected', () => {
  const payload = makePayload()
  const signed = signInternalEnvelope(payload, ENVELOPE_SECRET)
  const [body, sig] = signed.split('.')
  const altered = Buffer.from(JSON.stringify({ ...payload, caption: `${CAPTION} altered` }), 'utf8').toString('base64url')
  const tampered = verifyInternalEnvelope(`${altered}.${sig}`, ENVELOPE_SECRET, NOW)
  assert.equal(tampered.ok, false)
  if (!tampered.ok) assert.equal(tampered.status, 401)

  const wrongSecret = verifyInternalEnvelope(signed, 'different-secret', NOW)
  assert.equal(wrongSecret.ok, false)
  if (!wrongSecret.ok) assert.equal(wrongSecret.error, 'envelope_signature_invalid')

  const malformed = verifyInternalEnvelope(body, ENVELOPE_SECRET, NOW)
  assert.equal(malformed.ok, false)
  if (!malformed.ok) assert.equal(malformed.status, 400)
})

test('envelope enforces expiry, TTL, future issuance and content hashes', () => {
  const expired = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({
      issuedAt: new Date(NOW - 120_000).toISOString(),
      expiresAt: new Date(NOW - 1000).toISOString(),
    }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(expired.ok, false)
  if (!expired.ok) assert.equal(expired.status, 410)

  const tooLong = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
    }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(tooLong.ok, false)
  if (!tooLong.ok) assert.equal(tooLong.error, 'envelope_ttl_invalid')

  const future = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({
      issuedAt: new Date(NOW + 5 * 60_000).toISOString(),
      expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
    }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(future.ok, false)
  if (!future.ok) assert.equal(future.error, 'envelope_issued_in_future')

  const badCaptionHash = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({ captionHash: '0'.repeat(64) }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(badCaptionHash.ok, false)
  if (!badCaptionHash.ok) assert.equal(badCaptionHash.error, 'caption_hash_mismatch')

  const badMediaHash = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({ mediaHash: '1'.repeat(64) }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(badMediaHash.ok, false)
  if (!badMediaHash.ok) assert.equal(badMediaHash.error, 'media_hash_mismatch')

  const noUrlInCaption = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({ caption: 'Caption without the approved article URL' }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(noUrlInCaption.ok, false)
  if (!noUrlInCaption.ok) assert.equal(noUrlInCaption.error, 'article_url_not_in_caption')

  const unsupportedPlatform = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({ platform: 'youtube' as never }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(unsupportedPlatform.ok, false)
  if (!unsupportedPlatform.ok) assert.equal(unsupportedPlatform.status, 400)

  const linkedinPlatform = verifyInternalEnvelope(
    signInternalEnvelope(makePayload({
      platform: 'linkedin',
      accountId: 'linkedin-company-9cv9',
      accountUrl: 'https://www.linkedin.com/company/9cv9',
      destinationAccountId: 'acc_li',
      providerAccountId: '13250249',
    }), ENVELOPE_SECRET),
    ENVELOPE_SECRET,
    NOW,
  )
  assert.equal(linkedinPlatform.ok, true)
})

test('brand allowlist config fails closed and normalizes hosts', () => {
  assert.equal(loadInternalBrands({}).ok, false)
  assert.equal(loadInternalBrands({ POSTIFY_INTERNAL_BRANDS: '{bad json' }).ok, false)
  assert.equal(loadInternalBrands({ POSTIFY_INTERNAL_BRANDS: JSON.stringify({ '9cv9': brandConfig({ articleHosts: ['*.9cv9.com'] }) }) }).ok, false)
  assert.equal(loadInternalBrands({
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        accounts: [
          { postifyAccountId: 'acc_fb', providerAccountId: '1' },
          { postifyAccountId: 'acc_fb', providerAccountId: '1' },
        ],
      }),
    }),
  }).ok, false)

  const loaded = loadInternalBrands({ POSTIFY_INTERNAL_BRANDS: JSON.stringify({ '9cv9': brandConfig({ articleHosts: ['Blog.9CV9.com'], mediaHosts: ['blog.9cv9.com'] }) }) })
  assert.equal(loaded.ok, true)
  if (loaded.ok) assert.deepEqual(loaded.brands['9cv9'].articleHosts, ['blog.9cv9.com'])
})

// ---------------------------------------------------------------------------
// Publish handler
// ---------------------------------------------------------------------------

test('service auth and missing secrets fail closed', async () => {
  const { deps, calls } = makeDeps()
  const payload = makePayload()

  const noAuth = await handleInternalPublish(envelopeBody(payload), null, deps)
  assert.equal(noAuth.status, 401)

  const wrong = await handleInternalPublish(envelopeBody(payload), 'Bearer wrong', deps)
  assert.equal(wrong.status, 401)

  const noServiceSecret = await handleInternalPublish(envelopeBody(payload), AUTH, {
    ...deps,
    env: { ...ENV, POSTIFY_INTERNAL_SERVICE_SECRET: '' },
  })
  assert.equal(noServiceSecret.status, 503)

  const noEnvelopeSecret = await handleInternalPublish(envelopeBody(payload), AUTH, {
    ...deps,
    env: { ...ENV, POSTIFY_INTERNAL_ENVELOPE_SECRET: '' },
  })
  assert.equal(noEnvelopeSecret.status, 503)

  assert.equal(calls.publishPost.length, 0)
})

test('publishes synchronously once, records ledger and derives provider URL', async () => {
  const { deps, calls, rows } = makeDeps()
  const payload = makePayload()
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)

  assert.equal(res.status, 201)
  assert.equal(res.body.status, 'published')
  assert.equal(res.body.executionId, payload.executionId)
  assert.equal(res.body.providerPostId, '1234567890_999')
  assert.equal(res.body.providerUrl, 'https://www.facebook.com/1234567890/posts/999')
  assert.equal(res.body.providerStatus, 'published')

  assert.equal(calls.ingestMedia.length, 1)
  assert.equal(calls.ingestMedia[0], MEDIA_URL)
  assert.equal(calls.createPost.length, 1)
  const submission = calls.createPost[0]
  assert.equal(submission.status, 'PUBLISHING')
  assert.equal(submission.scheduledAt, null)
  assert.equal(submission.submissionKey, openClawSubmissionKey(payload.executionId))
  assert.equal(submission.text, CAPTION)
  assert.deepEqual(submission.mediaUrls, ['https://res.cloudinary.com/demo/image/upload/v1/postify/user_1/openclaw.png'])
  assert.deepEqual(submission.mediaTypes, ['image'])
  assert.deepEqual(calls.publishPost, ['post_1'])

  const row = rows.get(payload.executionId)
  assert.ok(row)
  assert.equal(row.status, 'PUBLISHED')
  assert.equal(row.postId, 'post_1')
  assert.equal(row.providerPostId, '1234567890_999')
  assert.equal(row.providerUrl, 'https://www.facebook.com/1234567890/posts/999')
})

test('publishes a LinkedIn Company Page post via the bound Postify account', async () => {
  const LINKEDIN_ACCOUNT: InternalAccountRow = {
    id: 'acc_li',
    userId: 'user_1',
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    externalId: '13250249',
    name: '9cv9 | Vietnam Number One Career Platform',
    handle: '9cv9',
    isActive: true,
    tokenExpiry: null,
  }
  const linkedinBrand = brandConfig({
    platforms: ['linkedin'],
    accounts: [
      {
        postifyAccountId: 'acc_li',
        providerAccountId: '13250249',
        accountUrl: 'https://www.linkedin.com/company/9cv9',
        openclawAccountId: 'linkedin-company-9cv9',
      },
    ],
  })
  const { deps, calls, rows } = makeDeps({
    env: { ...ENV, POSTIFY_INTERNAL_BRANDS: JSON.stringify({ '9cv9': linkedinBrand }) },
    findAccountById: async id => id === 'acc_li' ? LINKEDIN_ACCOUNT : null,
    findTarget: async () => ({
      ...SUCCESS_TARGET,
      id: 'target_li',
      externalPostId: 'urn:li:share:1234567890',
      socialAccount: { handle: '9cv9' },
    }),
  })
  const payload = makePayload({
    platform: 'linkedin',
    accountId: 'linkedin-company-9cv9',
    accountUrl: 'https://www.linkedin.com/company/9cv9',
    destinationAccountId: 'acc_li',
    providerAccountId: '13250249',
    mediaUrl: null,
    mediaHash: null,
  })
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)

  assert.equal(res.status, 201)
  assert.equal(res.body.status, 'published')
  assert.equal(res.body.providerPostId, 'urn:li:share:1234567890')
  assert.equal(res.body.providerUrl, 'https://www.linkedin.com/feed/update/urn:li:share:1234567890')
  assert.equal(calls.ingestMedia.length, 0)
  assert.deepEqual(calls.publishPost, ['post_1'])
  assert.equal(rows.get(payload.executionId)?.status, 'PUBLISHED')
})

test('OpenClaw-managed posts never enter the Bull scheduler', () => {
  const source = fs.readFileSync('lib/internal-publish.ts', 'utf8')
  assert.equal(source.includes('@/lib/scheduler'), false)
  assert.equal(source.includes('queueScheduledPost'), false)
  assert.ok(source.includes("status: 'PUBLISHING'"))
  assert.ok(source.includes('scheduledAt: null'))
  const middleware = fs.readFileSync('middleware.ts', 'utf8')
  assert.ok(middleware.includes("'/api/internal/'"))
  assert.ok(middleware.includes('api/internal/'))
  const retry = fs.readFileSync('app/api/posts/[id]/retry/route.ts', 'utf8')
  assert.ok(retry.includes('isOpenClawManagedSubmission'))
  // Worker recovery loops must skip OpenClaw-managed posts; post creation has
  // scheduledAt=null, so schedule recovery and Bull scheduling cannot pick them up.
  for (const file of ['lib/publisher-recovery.ts', 'lib/status-refresh.ts']) {
    const source = fs.readFileSync(file, 'utf8')
    assert.ok(source.includes('isOpenClawManagedSubmission'), `${file} must guard OpenClaw-managed posts`)
  }
  assert.equal(isOpenClawManagedSubmission('openclaw:exec_123'), true)
  assert.equal(isOpenClawManagedSubmission('user-key'), false)
})

test('destination is independently verified against account row and allowlist', async () => {
  // Allowlisted config entry whose providerAccountId does not match the DB row.
  const mismatchedEnv = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        accounts: [
          { postifyAccountId: 'acc_fb', providerAccountId: '1234567890' },
          { postifyAccountId: 'acc_fb', providerAccountId: '999999' },
        ],
      }),
    }),
  }
  const { deps, calls } = makeDeps({ env: mismatchedEnv })
  const res = await handleInternalPublish(
    envelopeBody(makePayload({ providerAccountId: '999999' })),
    AUTH,
    deps,
  )
  assert.equal(res.status, 403)
  assert.equal(res.body.error, 'destination_mismatch')

  const inactive = makeDeps({ findAccountById: async () => ({ ...FACEBOOK_ACCOUNT, isActive: false }) })
  const inactiveRes = await handleInternalPublish(envelopeBody(makePayload()), AUTH, inactive.deps)
  assert.equal(inactiveRes.status, 403)

  const wrongOwner = makeDeps({ findAccountById: async () => ({ ...FACEBOOK_ACCOUNT, userId: 'someone_else' }) })
  const ownerRes = await handleInternalPublish(envelopeBody(makePayload()), AUTH, wrongOwner.deps)
  assert.equal(ownerRes.status, 403)

  const wrongPlatform = makeDeps({ findAccountById: async () => ({ ...FACEBOOK_ACCOUNT, platform: 'INSTAGRAM' }) })
  const platformRes = await handleInternalPublish(envelopeBody(makePayload()), AUTH, wrongPlatform.deps)
  assert.equal(platformRes.status, 403)

  assert.equal(calls.publishPost.length, 0)
  assert.equal(inactive.calls.publishPost.length, 0)
  assert.equal(wrongOwner.calls.publishPost.length, 0)
  assert.equal(wrongPlatform.calls.publishPost.length, 0)
})

test('unauthorized brand, platform, article host and media host are rejected', async () => {
  const { deps, calls } = makeDeps()
  const unknownBrand = await handleInternalPublish(
    envelopeBody(makePayload({ brandId: 'otherbrand' })),
    AUTH,
    deps,
  )
  assert.equal(unknownBrand.status, 403)
  assert.equal(unknownBrand.body.error, 'brand_not_authorized')

  const facebookOnly = makeDeps({
    env: {
      ...ENV,
      POSTIFY_INTERNAL_BRANDS: JSON.stringify({ '9cv9': brandConfig({ platforms: ['facebook'] }) }),
    },
  })
  const platformNotAllowed = await handleInternalPublish(
    envelopeBody(makePayload({ platform: 'telegram' })),
    AUTH,
    facebookOnly.deps,
  )
  assert.equal(platformNotAllowed.status, 403)
  assert.equal(platformNotAllowed.body.error, 'platform_not_authorized')

  const otherArticle = 'https://evil.example/article/'
  const articleNotAllowed = await handleInternalPublish(
    envelopeBody(makePayload({ articleUrl: otherArticle, caption: `Read ${otherArticle}` })),
    AUTH,
    deps,
  )
  assert.equal(articleNotAllowed.status, 403)
  assert.equal(articleNotAllowed.body.error, 'article_url_not_authorized')

  const otherMedia = 'https://evil.example/image.png'
  const mediaNotAllowed = await handleInternalPublish(
    envelopeBody(makePayload({ mediaUrl: otherMedia, mediaHash: mediaUrlHash(otherMedia) })),
    AUTH,
    deps,
  )
  assert.equal(mediaNotAllowed.status, 403)
  assert.equal(mediaNotAllowed.body.error, 'media_url_not_authorized')

  assert.equal(calls.ingestMedia.length, 0)
  assert.equal(calls.publishPost.length, 0)
})

test('media preparation failure is definitive and never dispatches', async () => {
  const { deps, calls, rows } = makeDeps({
    ingestMedia: async () => {
      throw new Error('Cloudinary unavailable')
    },
  })
  const res = await handleInternalPublish(envelopeBody(makePayload()), AUTH, deps)
  assert.equal(res.status, 503)
  assert.equal(res.body.error, 'media_preparation_failed')
  assert.equal(res.body.definitive, true)
  assert.equal(calls.createPost.length, 0)
  assert.equal(calls.publishPost.length, 0)
  assert.equal(rows.size, 0)
})

test('destination content validation rejects before creating a post', async () => {
  const threadsEnv = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        accounts: [{
          postifyAccountId: 'acc_threads',
          providerAccountId: '777',
          accountUrl: 'https://www.threads.net/@9cv9',
          openclawAccountId: 'th-9cv9',
        }],
      }),
    }),
  }
  const longCaption = `${'A'.repeat(520)}\n${ARTICLE_URL}`
  const { deps, calls } = makeDeps({
    env: threadsEnv,
    findAccountById: async () => ({
      id: 'acc_threads',
      userId: 'user_1',
      platform: 'THREADS',
      accountType: 'PERSONAL',
      externalId: '777',
      name: '9cv9 Threads',
      handle: '9cv9',
      isActive: true,
      tokenExpiry: null,
    }),
  })
  const res = await handleInternalPublish(
    envelopeBody(makePayload({
      platform: 'threads',
      accountId: 'th-9cv9',
      accountUrl: 'https://www.threads.net/@9cv9',
      destinationAccountId: 'acc_threads',
      providerAccountId: '777',
      caption: longCaption,
      mediaUrl: null,
      mediaHash: null,
    })),
    AUTH,
    deps,
  )
  assert.equal(res.status, 422)
  assert.equal(res.body.error, 'content_rejected')
  assert.equal(res.body.definitive, true)
  assert.equal(calls.createPost.length, 0)
  assert.equal(calls.publishPost.length, 0)
})

test('replay protection: idempotent retry returns stored result, conflicts are rejected', async () => {
  const { deps, calls } = makeDeps()
  const payload = makePayload()
  const body = envelopeBody(payload)
  const first = await handleInternalPublish(body, AUTH, deps)
  assert.equal(first.status, 201)

  const replay = await handleInternalPublish(body, AUTH, deps)
  assert.equal(replay.status, 200)
  assert.equal(replay.body.duplicate, true)
  assert.equal(replay.body.providerPostId, '1234567890_999')
  assert.equal(calls.publishPost.length, 1, 'replay must not dispatch again')

  const conflictingPayload = makePayload({
    caption: `${CAPTION} Updated caption`,
    expiresAt: new Date(NOW + 6 * 60_000).toISOString(),
  })
  const conflict = await handleInternalPublish(envelopeBody(conflictingPayload), AUTH, deps)
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.error, 'execution_id_conflict')
  assert.equal(calls.publishPost.length, 1)

  const newExecutionSameApproval = makePayload({
    executionId: 'exec_fedcba9876543210fedcba9876543210',
  })
  const reusedApproval = await handleInternalPublish(envelopeBody(newExecutionSameApproval), AUTH, deps)
  assert.equal(reusedApproval.status, 409)
  assert.equal(reusedApproval.body.error, 'approval_already_used')
  assert.equal(calls.publishPost.length, 1)
})

test('uncertain provider outcome returns 202 and is never re-dispatched on replay', async () => {
  const uncertainTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    status: 'FAILED',
    externalPostId: null,
    externalStatus: null,
    errorMessage: '[UNCERTAIN] Publication may have reached the provider. Verify it on the platform.',
    dispatchAttemptId: 'attempt_uncertain',
    attemptStartedAt: new Date(NOW),
    publishedAt: null,
  }
  const { deps, calls, rows } = makeDeps({ findTarget: async () => uncertainTarget })
  const body = envelopeBody(makePayload())
  const first = await handleInternalPublish(body, AUTH, deps)
  assert.equal(first.status, 202)
  assert.equal(first.body.status, 'uncertain')
  assert.equal(first.body.definitive, false)
  assert.equal(rows.get('exec_0123456789abcdef0123456789abcdef')?.status, 'UNCERTAIN')
  assert.equal(calls.publishPost.length, 1)

  const replay = await handleInternalPublish(body, AUTH, deps)
  assert.equal(replay.status, 202)
  assert.equal(replay.body.duplicate, true)
  assert.equal(calls.publishPost.length, 1, 'uncertain execution must never be re-dispatched')
})

test('exception during dispatch becomes uncertain, not failed', async () => {
  const { deps, calls, rows } = makeDeps({
    publishPost: async () => {
      throw new Error('socket hang up')
    },
  })
  const res = await handleInternalPublish(envelopeBody(makePayload()), AUTH, deps)
  assert.equal(res.status, 202)
  assert.equal(res.body.status, 'uncertain')
  assert.equal(rows.get('exec_0123456789abcdef0123456789abcdef')?.status, 'UNCERTAIN')
  assert.equal(calls.publishPost.length, 1)
})

test('definitive provider rejection returns 422 and replay stays definitive', async () => {
  const failedTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    status: 'FAILED',
    externalPostId: null,
    externalStatus: null,
    errorMessage: 'Facebook rejected the caption length.',
    // A fenced definitive rejection (attempt id present, attemptStartedAt null).
    dispatchAttemptId: 'attempt_definitive',
    attemptStartedAt: null,
    publishedAt: null,
  }
  const { deps, calls, rows } = makeDeps({ findTarget: async () => failedTarget })
  const body = envelopeBody(makePayload())
  const res = await handleInternalPublish(body, AUTH, deps)
  assert.equal(res.status, 422)
  assert.equal(res.body.status, 'failed')
  assert.equal(res.body.definitive, true)
  assert.equal(rows.get('exec_0123456789abcdef0123456789abcdef')?.status, 'FAILED')

  const replay = await handleInternalPublish(body, AUTH, deps)
  assert.equal(replay.status, 422)
  assert.equal(replay.body.duplicate, true)
  assert.equal(calls.publishPost.length, 1)
})

test('archived-brand preflight block is a definitive 422 rejection (not uncertain)', async () => {
  const blockedTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    status: 'FAILED',
    externalPostId: null,
    externalStatus: null,
    errorMessage: 'Brand is archived in Postify. Reactivate the brand before publishing.',
    dispatchAttemptId: 'attempt_archived_block',
    attemptStartedAt: null,
    publishedAt: null,
  }
  const { deps, calls, rows } = makeDeps({ findTarget: async () => blockedTarget })
  const body = envelopeBody(makePayload())
  const res = await handleInternalPublish(body, AUTH, deps)
  assert.equal(res.status, 422)
  assert.equal(res.body.status, 'failed')
  assert.equal(res.body.definitive, true)
  assert.equal(res.body.error, 'provider_rejected')
  assert.equal(rows.get('exec_0123456789abcdef0123456789abcdef')?.status, 'FAILED')
  assert.equal(calls.publishPost.length, 1)
})

test('post creation failure is definitive and leaves no provider dispatch', async () => {
  const { deps, calls, rows } = makeDeps({
    createPost: async () => {
      throw new Error('database refused insert')
    },
  })
  const res = await handleInternalPublish(envelopeBody(makePayload()), AUTH, deps)
  assert.equal(res.status, 422)
  assert.equal(res.body.error, 'post_create_failed')
  assert.equal(res.body.definitive, true)
  assert.equal(calls.publishPost.length, 0)
  assert.equal(rows.get('exec_0123456789abcdef0123456789abcdef')?.status, 'FAILED')
})

test('missing platform or media configuration fails before dispatch', async () => {
  const noPlatform = makeDeps({ platformConfigured: () => false })
  const platformRes = await handleInternalPublish(envelopeBody(makePayload()), AUTH, noPlatform.deps)
  assert.equal(platformRes.status, 503)
  assert.equal(platformRes.body.error, 'platform_not_configured')
  assert.equal(platformRes.body.definitive, true)

  const noMedia = makeDeps({ mediaConfigured: () => false })
  const mediaRes = await handleInternalPublish(envelopeBody(makePayload()), AUTH, noMedia.deps)
  assert.equal(mediaRes.status, 503)
  assert.equal(mediaRes.body.error, 'media_not_configured')
  assert.equal(mediaRes.body.definitive, true)
  assert.equal(noPlatform.calls.publishPost.length, 0)
  assert.equal(noMedia.calls.publishPost.length, 0)
})

// ---------------------------------------------------------------------------
// Read-only accounts handler
// ---------------------------------------------------------------------------

test('internal accounts endpoint requires service auth and never exposes credentials', async () => {
  const accountsDeps = {
    env: ENV,
    now: () => NOW,
    findOwnerByEmail: async () => ({ id: 'user_1' }),
    listAccountsForOwner: async () => [
      FACEBOOK_ACCOUNT,
      {
        id: 'acc_threads',
        platform: 'THREADS',
        accountType: 'PERSONAL',
        externalId: '777',
        name: '9cv9 Threads',
        handle: '9cv9',
        isActive: true,
        tokenExpiry: new Date(NOW + 3600_000),
      },
    ],
    platformConfigured: () => true,
    mediaConfigured: () => true,
  }
  const unauthorized = await handleInternalAccounts(null, accountsDeps)
  assert.equal(unauthorized.status, 401)

  const res = await handleInternalAccounts(AUTH, accountsDeps)
  assert.equal(res.status, 200)
  const body = res.body as { ok: boolean; brands: Array<{ accounts: Array<{ postifyAccountId: string; allowlisted: boolean }> }> }
  assert.equal(body.ok, true)
  assert.equal(body.brands[0].accounts.length, 2)
  assert.equal(body.brands[0].accounts[0].allowlisted, true)
  assert.equal(body.brands[0].accounts[1].allowlisted, false)
  const serialized = JSON.stringify(res.body)
  assert.equal(serialized.includes('accessToken'), false)
  assert.equal(serialized.includes('refreshToken'), false)
  assert.equal(serialized.includes('SECRET'), false)
})

test('internal publish accepts allowlisted Bluesky destination and returns bsky.app URL', async () => {
  const did = 'did:plc:zpueuw2rkwmbzunwgvmkrt5u'
  const handle = '9cv9recruitment.bsky.social'
  const accountUrl = `https://bsky.app/profile/${handle}`
  const caption = `Bluesky short update https://blog.9cv9.com/top-10-best-human-services-software-for-2027/\n#9cv9`
  const env = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        platforms: ['bluesky'],
        accounts: [{
          postifyAccountId: 'acc_bsky',
          providerAccountId: did,
          accountUrl,
          openclawAccountId: 'bluesky-9cv9-recruitment',
        }],
      }),
    }),
  }
  const bskyAccount: InternalAccountRow = {
    id: 'acc_bsky', userId: 'user_1', platform: 'BLUESKY', accountType: 'PERSONAL',
    externalId: did, name: handle, handle, isActive: true, tokenExpiry: null,
  }
  const bskyTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    externalPostId: `at://${did}/app.bsky.feed.post/3kabc`,
    externalUrl: `https://bsky.app/profile/${handle}/post/3kabc`,
    externalStatus: 'published',
    socialAccount: { handle },
  }
  const { deps, calls } = makeDeps({
    env,
    findAccountById: async id => id === 'acc_bsky' ? bskyAccount : null,
    findTarget: async () => bskyTarget,
  })
  const payload = makePayload({
    platform: 'bluesky',
    accountId: 'bluesky-9cv9-recruitment',
    accountUrl,
    destinationAccountId: 'acc_bsky',
    providerAccountId: did,
    caption,
    mediaUrl: null,
    mediaHash: null,
  })
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  assert.equal(res.body.platform, 'bluesky')
  assert.equal(res.body.providerUrl, `https://bsky.app/profile/${handle}/post/3kabc`)
  assert.equal(calls.publishPost.length, 1)
  assert.equal(calls.ingestMedia.length, 0)
})

test('internal publish accepts allowlisted Tumblr blog destination and returns post URL', async () => {
  const blog = '9cv9recruitmentagency'
  const handle = `${blog}.tumblr.com`
  const accountUrl = `https://${handle}`
  const caption = `Short Tumblr update https://blog.9cv9.com/top-10-best-human-services-software-for-2027/\n#9cv9`
  const env = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        platforms: ['tumblr'],
        accounts: [{
          postifyAccountId: 'acc_tb', providerAccountId: blog, accountUrl,
          openclawAccountId: 'tumblr-9cv9-recruitmentagency',
        }],
      }),
    }),
  }
  const tbAccount: InternalAccountRow = {
    id: 'acc_tb', userId: 'user_1', platform: 'TUMBLR', accountType: 'BLOG',
    externalId: blog, name: '9cv9 Recruitment Agency', handle, isActive: true, tokenExpiry: null,
  }
  const tbTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    externalPostId: '123456', externalUrl: null,
    socialAccount: { handle },
  }
  const { deps, calls } = makeDeps({
    env,
    findAccountById: async id => id === 'acc_tb' ? tbAccount : null,
    findTarget: async () => tbTarget,
  })
  const payload = makePayload({
    platform: 'tumblr',
    accountId: 'tumblr-9cv9-recruitmentagency',
    accountUrl,
    destinationAccountId: 'acc_tb',
    providerAccountId: blog,
    caption,
    mediaUrl: null,
    mediaHash: null,
  })
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  assert.equal(res.body.platform, 'tumblr')
  assert.equal(res.body.providerUrl, `https://${handle}/post/123456`)
  assert.equal(calls.publishPost.length, 1)
})


test('differently UTM-tagged versions of the same article cannot bypass approval/destination duplicate safeguards', async () => {
  const tagged = tagUrlWithUtm(ARTICLE_URL, {
    source: 'linkedin',
    medium: 'organic_social',
    campaign: 'launch',
    content: 'pf.li.111111.aaaaaaaa',
  })
  assert.equal(canonicalArticleKey(tagged.taggedUrl), canonicalArticleKey(ARTICLE_URL), 'canonical article identity ignores UTM tags')
  assert.notEqual(tagged.taggedUrl, ARTICLE_URL)
  const first = makeDeps()
  const created = await handleInternalPublish(envelopeBody(makePayload()), AUTH, first.deps)
  assert.equal(created.status, 201)
  assert.equal(first.calls.publishPost.length, 1)

  // Same approvalId + destination but a differently tagged version of the same
  // article (different executionId/caption URL/request hash) must still be
  // rejected by the approval duplicate safeguard before any dispatch.
  const taggedCaption = `A practical look at the tradeoffs teams face when choosing human services software.\n${tagged.taggedUrl}\n#9cv9`
  const replay = await handleInternalPublish(
    envelopeBody(makePayload({
      executionId: 'exec_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      articleUrl: tagged.taggedUrl,
      caption: taggedCaption,
      captionHash: captionHash(taggedCaption),
    })),
    AUTH,
    first.deps,
  )
  assert.equal(replay.status, 409)
  assert.equal(replay.body.error, 'approval_already_used')
  assert.equal(first.calls.publishPost.length, 1, 'tagged variant never dispatches a second publication')
  assert.equal(first.calls.createPost.length, 1, 'tagged variant never creates a second Post')
})

test('internal publish accepts allowlisted Pinterest board destination and returns pin URL', async () => {
  const boardId = 'board-123'
  const accountUrl = 'https://www.pinterest.com/9cv9official/'
  const caption = `New hiring guide for teams https://blog.9cv9.com/top-10-best-human-services-software-for-2027/\n#9cv9 #HR`
  const env = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': brandConfig({
        platforms: ['pinterest'],
        accounts: [{
          postifyAccountId: 'acc_pin', providerAccountId: boardId, accountUrl,
          openclawAccountId: 'pinterest-9cv9official',
        }],
      }),
    }),
  }
  const pinAccount: InternalAccountRow = {
    id: 'acc_pin', userId: 'user_1', platform: 'PINTEREST', accountType: 'BOARD',
    externalId: boardId, name: '9cv9 official', handle: '9cv9official', isActive: true, tokenExpiry: null,
  }
  const pinTarget: InternalTargetRow = {
    ...SUCCESS_TARGET,
    externalPostId: '123456789', externalUrl: null,
    socialAccount: { handle: '9cv9official' },
  }
  const { deps, calls } = makeDeps({
    env,
    findAccountById: async id => id === 'acc_pin' ? pinAccount : null,
    findTarget: async () => pinTarget,
  })
  const payload = makePayload({
    platform: 'pinterest',
    accountId: 'pinterest-9cv9official',
    accountUrl,
    destinationAccountId: 'acc_pin',
    providerAccountId: boardId,
    caption,
  })
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  assert.equal(res.body.platform, 'pinterest')
  assert.equal(res.body.providerUrl, 'https://www.pinterest.com/pin/123456789/')
  assert.equal(calls.publishPost.length, 1)
  assert.equal(calls.ingestMedia.length, 1)
})

test('internal publish accepts standalone campaign envelope without article URL', async () => {
  const caption = 'Merry Christmas from 9cv9!\nWishing you a joyful season and a successful year ahead.\n#9cv9 #MerryChristmas'
  const { deps, calls } = makeDeps()
  const payload = makePayload({
    articleId: 'christmas_2026',
    articleUrl: null,
    contentType: 'campaign',
    campaignId: 'christmas_2026',
    caption,
    mediaUrl: null,
    mediaHash: null,
  })
  const res = await handleInternalPublish(envelopeBody(payload), AUTH, deps)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  assert.equal(res.body.ok, true)
  assert.equal(calls.createPost.length, 1)
  assert.equal(calls.createPost[0].text, caption)
  assert.equal(calls.publishPost.length, 1)
})

test('campaign envelope rejects articleUrl present or missing campaignId', async () => {
  const caption = 'Merry Christmas from 9cv9!\n#9cv9 #MerryChristmas'
  const base = makePayload({ articleUrl: null, contentType: 'campaign', campaignId: 'christmas_2026', caption, mediaUrl: null, mediaHash: null })
  const { deps } = makeDeps()
  const missingId = await handleInternalPublish(envelopeBody({ ...base, campaignId: undefined } as any), AUTH, deps)
  assert.equal(missingId.status, 400)
  const withUrl = await handleInternalPublish(envelopeBody({ ...base, articleUrl: ARTICLE_URL } as any), AUTH, deps)
  assert.equal(withUrl.status, 400)
})
