import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.LINKEDIN_API_VERSION = '202611'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    response?: unknown
    isAxiosError?: boolean
  }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

test('LinkedIn member publish: text post returns the restli id and stores it', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: string[] = []
  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls.push(`${config.method} ${config.url}`)
    assert.match(String(config.url), /\/rest\/posts$/)
    return {
      data: {},
      status: 201,
      statusText: 'Created',
      headers: { 'x-restli-id': 'urn:li:share:7001' },
      config,
    }
  }) as any

  const user = await prisma.user.create({ data: { email: `li-member-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id,
        platform: 'LINKEDIN',
        accountType: 'PERSONAL',
        externalId: 'member-123',
        name: 'Member Test',
        accessToken: encryptSecret('member-token'),
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id,
        text: 'LinkedIn member publish',
        mediaUrls: [],
        mediaTypes: [],
        status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })

    const result = await publishPost(post.id)
    assert.equal(result.successCount, 1)
    assert.equal(result.failCount, 0)

    const target = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(target?.status, 'SUCCESS')
    assert.equal(target?.externalPostId, 'urn:li:share:7001')
    assert.equal(calls.length, 1)
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn member publish: image upload flow (initialize → PUT → post with media)', { skip }, async () => {
  const { http } = await import('../lib/oauth/http')
  const {
    initializeLinkedInImageUpload,
    uploadLinkedInImage,
    postToLinkedInMember,
  } = await import('../lib/oauth/linkedin')

  const calls: Array<{ method: string; url: string; body?: any; headers?: any }> = []
  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls.push({ method: String(config.method).toUpperCase(), url: String(config.url), body: config.data, headers: config.headers })
    if (String(config.url).includes('/rest/images?action=initializeUpload')) {
      return { data: { value: { uploadUrl: 'https://upload.linkedin.test/img/1', image: 'urn:li:image:abc' } }, status: 200, headers: {}, config }
    }
    if (String(config.url) === 'https://upload.linkedin.test/img/1') {
      return { data: '', status: 200, headers: {}, config }
    }
    assert.match(String(config.url), /\/rest\/posts$/)
    return { data: {}, status: 201, headers: { 'x-restli-id': 'urn:li:share:7002' }, config }
  }) as any

  try {
    const init = await initializeLinkedInImageUpload('tok', 'urn:li:person:member-123')
    assert.equal(init.imageUrn, 'urn:li:image:abc')
    await uploadLinkedInImage('tok', init.uploadUrl, new Uint8Array([1, 2, 3]), 'image/jpeg')
    const id = await postToLinkedInMember({
      accessToken: 'tok',
      authorUrn: 'urn:li:person:member-123',
      text: 'with image',
      imageUrn: init.imageUrn,
    })
    assert.equal(id, 'urn:li:share:7002')

    assert.equal(calls.length, 3)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[1].method, 'PUT')
    assert.equal(calls[2].method, 'POST')
    // axios serialises object bodies before the adapter sees them
    const rawBody = calls[2].body
    const postBody = (typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody) as any
    assert.equal(postBody.author, 'urn:li:person:member-123')
    assert.equal(postBody.content.media.id, 'urn:li:image:abc')
    assert.equal(postBody.lifecycleState, 'PUBLISHED')
    assert.equal(calls[2].headers['LinkedIn-Version'], '202611')
    assert.equal(calls[2].headers['X-Restli-Protocol-Version'], '2.0.0')
  } finally {
    http.defaults.adapter = originalAdapter
  }
})

test('LinkedIn member publish: 401 fails without retrying; 429 is retried', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const user = await prisma.user.create({ data: { email: `li-errors-${Date.now()}@test.invalid` } })
  const originalAdapter = http.defaults.adapter
  try {
    const mk = async (ext: string) =>
      prisma.socialAccount.create({
        data: {
          userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: ext,
          name: ext, accessToken: encryptSecret('t-' + ext),
          tokenExpiry: new Date(Date.now() + 86_400_000),
        },
      })

    // 401: revoked / invalid token — must not retry
    let attempts401 = 0
    http.defaults.adapter = (async () => {
      attempts401++
      throw axiosErr(401, { message: 'Invalid access token' })
    }) as any

    const unauthorised = await mk('revoked')
    const post401 = await prisma.post.create({
      data: {
        userId: user.id, text: '401 test', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: unauthorised.id }] },
      },
    })
    const r1 = await publishPost(post401.id)
    assert.equal(r1.failCount, 1)
    assert.equal(attempts401, 1, '401 must not be retried')
    const t1 = await prisma.postTarget.findFirst({ where: { postId: post401.id } })
    assert.equal(t1?.status, 'FAILED')
    assert.match(String(t1?.errorMessage), /401/)

    // 429 once then success
    let attempts429 = 0
    http.defaults.adapter = (async (config: any) => {
      attempts429++
      if (attempts429 === 1) throw axiosErr(429, {})
      return { data: {}, status: 201, headers: { 'x-restli-id': 'urn:li:share:7003' }, config }
    }) as any

    const limited = await mk('rate-limited')
    const post429 = await prisma.post.create({
      data: {
        userId: user.id, text: '429 test', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: limited.id }] },
      },
    })
    const r2 = await publishPost(post429.id)
    assert.equal(r2.successCount, 1)
    assert.equal(attempts429, 2, '429 retried once')
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn publish: 201 without a post id is treated as a failed, ambiguous outcome', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => ({
    data: {}, status: 201, headers: {}, config,
  })) as any

  const user = await prisma.user.create({ data: { email: `li-ambiguous-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'ambiguous',
        name: 'ambiguous', accessToken: encryptSecret('t'),
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'ambiguous', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.failCount, 1)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'FAILED')
    assert.match(String(t?.errorMessage), /no post id/i)
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn publish: 5xx and timeouts are ambiguous — no retry, clear failure', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const user = await prisma.user.create({ data: { email: `li-ambiguous5xx-${Date.now()}@test.invalid` } })
  const originalAdapter = http.defaults.adapter
  try {
    const mk = (ext: string) =>
      prisma.socialAccount.create({
        data: {
          userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: ext,
          name: ext, accessToken: encryptSecret('t-' + ext),
          tokenExpiry: new Date(Date.now() + 86_400_000),
        },
      })

    // 5xx: the post may have been created — must NOT be retried
    let attempts5xx = 0
    http.defaults.adapter = (async () => { attempts5xx++; throw axiosErr(503, {}) }) as any
    const acc5xx = await mk('server-error')
    const post5xx = await prisma.post.create({
      data: {
        userId: user.id, text: '503', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc5xx.id }] },
      },
    })
    const r = await publishPost(post5xx.id)
    assert.equal(r.failCount, 1)
    assert.equal(attempts5xx, 1, '5xx on create must not be retried')
    const t = await prisma.postTarget.findFirst({ where: { postId: post5xx.id } })
    assert.equal(t?.status, 'FAILED')
    assert.match(String(t?.errorMessage), /outcome unknown/i)

    // Timeout / no response: same ambiguity
    let attemptsTimeout = 0
    http.defaults.adapter = (async () => {
      attemptsTimeout++
      const err = new Error('timeout of 30000ms exceeded') as Error & { code?: string }
      err.code = 'ECONNABORTED'
      throw err
    }) as any
    const accTimeout = await mk('timeout')
    const postTimeout = await prisma.post.create({
      data: {
        userId: user.id, text: 'timeout', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: accTimeout.id }] },
      },
    })
    const r2 = await publishPost(postTimeout.id)
    assert.equal(r2.failCount, 1)
    assert.equal(attemptsTimeout, 1, 'timeout on create must not be retried')
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn publish: expired token fails fast without calling the API', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('should not be called') }) as any

  const user = await prisma.user.create({ data: { email: `li-expired-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'expired',
        name: 'expired', accessToken: encryptSecret('t'),
        tokenExpiry: new Date(Date.now() - 1000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'expired', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.failCount, 1)
    assert.equal(calls, 0)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.match(String(t?.errorMessage), /expired/i)
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn Company Pages publish as the organization URN stored in pageId', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let url = ''
  let author = ''
  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    url = String(config.url)
    try { author = JSON.parse(String(config.data)).author } catch {}
    return { data: {}, status: 201, headers: { 'x-restli-id': 'urn:li:share:page1' }, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `li-page-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: '1',
        name: 'Org', accessToken: encryptSecret('t'), pageId: 'urn:li:organization:1',
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'page', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.successCount, 1)
    assert.equal(r.failCount, 0)
    assert.match(url, /\/rest\/posts$/)
    assert.equal(author, 'urn:li:organization:1')
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS')
    assert.equal(target.externalPostId, 'urn:li:share:page1')
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('LinkedIn Company Page with a non-organization pageId is refused before contacting LinkedIn', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const originalAdapter = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('should not be called') }) as any

  const user = await prisma.user.create({ data: { email: `li-page-bad-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: 'org-1',
        name: 'Org', accessToken: encryptSecret('t'), pageId: 'not-an-organization-urn',
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'page', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.successCount, 0)
    assert.equal(r.failCount, 1)
    assert.equal(calls, 0)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.match(target.errorMessage ?? '', /Reconnect this LinkedIn Company Page/)
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0: inactive accounts and expired tokens make zero provider calls', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('no provider call expected') }) as any

  const user = await prisma.user.create({ data: { email: `p0-inactive-${Date.now()}@test.invalid` } })
  try {
    const inactive = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'inactive-1',
        name: 'inactive', accessToken: encryptSecret('t'), isActive: false,
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'must not publish', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: inactive.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.failCount, 1)
    assert.equal(calls, 0, 'an inactive account must never reach the provider')
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.match(String(t?.errorMessage), /reconnect|expired/i)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0: a 2xx without an external id is recorded as uncertain, never success', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => ({ data: {}, status: 201, headers: {}, config })) as any

  const user = await prisma.user.create({ data: { email: `p0-noid-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'member-noid',
        name: 'noid', accessToken: encryptSecret('t'),
        tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'no id', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    await publishPost(post.id)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'FAILED')
    assert.equal(t?.externalPostId, null)
    assert.ok(String(t?.errorMessage).startsWith('[UNCERTAIN]'), String(t?.errorMessage))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})


test('LinkedIn validates member URNs and version configuration', async () => {
  const { getLinkedInMemberUrn, linkedInApiVersion, postToLinkedInMember } = await import('../lib/oauth/linkedin')
  assert.equal(getLinkedInMemberUrn('member-123'), 'urn:li:person:member-123')
  assert.equal(getLinkedInMemberUrn('urn:li:person:member-123'), 'urn:li:person:member-123')
  assert.throws(() => getLinkedInMemberUrn('urn:li:organization:123'), /member identity/)
  assert.equal(linkedInApiVersion(''), '202611')
  assert.equal(linkedInApiVersion('202603'), '202603')
  assert.equal(linkedInApiVersion('202506'), '202611')
  assert.throws(() => linkedInApiVersion('202613'), /version configuration/)
  await assert.rejects(postToLinkedInMember({
    accessToken: 'unused', authorUrn: 'urn:li:group:123', text: 'blocked',
  }), /personal-profile or organization author/)
})
