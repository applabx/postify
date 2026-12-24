import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.META_GRAPH_VERSION ||= 'v23.0'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION}`

// axios may hand the adapter a serialised body; normalise for assertions.
function body(data: unknown): any {
  return typeof data === 'string' ? JSON.parse(data) : data
}

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    response?: unknown
    isAxiosError?: boolean
  }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

test('Facebook Page: text post hits /{pageId}/feed with the page token', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: Array<{ url: string; data: any }> = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls.push({ url: String(config.url), data: config.data })
    return { data: { id: 'fb-post-1' }, status: 200, headers: {}, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `fb-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-1',
        name: 'Page', accessToken: encryptSecret('user-token'),
        pageToken: encryptSecret('page-token'), pageId: 'page-1',
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'hello facebook', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.successCount, 1)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${GRAPH}/page-1/feed`)
    assert.equal(body(calls[0].data).message, 'hello facebook')
    assert.equal(body(calls[0].data).access_token, 'page-token')
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.externalPostId, 'fb-post-1')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Facebook Page: single image goes to /{pageId}/photos with the URL', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: Array<{ url: string; data: any }> = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls.push({ url: String(config.url), data: config.data })
    return { data: { id: 'fb-photo-1' }, status: 200, headers: {}, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `fbimg-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-2',
        name: 'Page 2', accessToken: encryptSecret('t'), pageToken: encryptSecret('pt'), pageId: 'page-2',
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'image post', mediaUrls: [`https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/a.jpg`],
        mediaTypes: ['image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id, { mediaCloudName: 'demo' })
    assert.equal(r.successCount, 1)
    assert.equal(calls[0].url, `${GRAPH}/page-2/photos`)
    assert.equal(body(calls[0].data).url, `https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/a.jpg`)
    assert.equal(body(calls[0].data).caption, 'image post')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Instagram: container then publish, uses the professional account id', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: string[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    const url = String(config.url)
    calls.push(`${config.method} ${url}`)
    if (url.endsWith('/media')) return { data: { id: 'container-1' }, status: 200, headers: {}, config }
    if (url.endsWith('/container-1')) return { data: { status_code: 'FINISHED' }, status: 200, headers: {}, config }
    if (url.endsWith('/media_publish')) return { data: { id: 'ig-post-1' }, status: 200, headers: {}, config }
    throw new Error('unexpected url ' + url)
  }) as any

  const user = await prisma.user.create({ data: { email: `ig-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-123',
        name: 'IG', accessToken: encryptSecret('ut'), pageToken: encryptSecret('pt'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'ig caption', mediaUrls: [`https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/b.jpg`],
        mediaTypes: ['image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id, { mediaCloudName: 'demo' })
    assert.equal(r.successCount, 1)
    assert.equal(calls.length, 3)
    assert.match(calls[0], /ig-123\/media$/)
    assert.match(calls[1], /container-1$/)
    assert.match(calls[2], /ig-123\/media_publish$/)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.externalPostId, 'ig-post-1')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Instagram: rejects a post without media and never calls the API', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('no calls expected') }) as any

  const user = await prisma.user.create({ data: { email: `igempty-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-empty',
        name: 'IG', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'no media', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.failCount, 1)
    assert.equal(calls, 0)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.match(String(t?.errorMessage), /requires at least one image/i)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Facebook/Instagram: provider errors surface as FAILED with the status', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { throw axiosErr(403, { error: { message: 'permission denied' } }) }) as any

  const user = await prisma.user.create({ data: { email: `fb403-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-403',
        name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-403',
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'denied', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const r = await publishPost(post.id)
    assert.equal(r.failCount, 1)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'FAILED')
    assert.match(String(t?.errorMessage), /403/)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('concurrent workers publish a target exactly once (claim protection)', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls++
    await new Promise((r) => setTimeout(r, 100))
    return { data: { data: { id: 'tweet-once' } }, status: 201, headers: {}, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `conc-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-conc',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'concurrent', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const [a, b] = await Promise.all([publishPost(post.id), publishPost(post.id)])
    assert.equal(calls, 1, 'the platform must be called once even with two workers')
    const targets = await prisma.postTarget.findMany({ where: { postId: post.id } })
    assert.equal(targets.length, 1)
    assert.equal(targets[0].status, 'SUCCESS')
    assert.ok(a.successCount + b.successCount >= 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('per-destination content override is published instead of the shared text', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const sent: any[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    sent.push({ url: String(config.url), data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data })
    return { data: { id: 'fb-override' }, status: 200, headers: {}, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `override-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-ov',
        name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-ov',
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'shared text', mediaUrls: [], mediaTypes: [], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id, content: 'custom for this page' }] },
      },
    })
    await publishPost(post.id)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].data.message, 'custom for this page')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('drafts are storage-only: publishing a draft never calls a provider', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('must not publish a draft') }) as any

  const user = await prisma.user.create({ data: { email: `draft-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-draft',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'draft text', mediaUrls: [], mediaTypes: [], status: 'DRAFT',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    const result = await publishPost(post.id)
    assert.equal(calls, 0)
    assert.equal(result.successCount, 0)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('P0 capability gate: X attachments and LinkedIn multi-image are rejected before any provider call', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('provider must not be called') }) as any

  const user = await prisma.user.create({ data: { email: `p0-cap-${Date.now()}@test.invalid` } })
  try {
    const x = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-cap',
        name: 'x', accessToken: encryptSecret('ok'),
      },
    })
    const li = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'LINKEDIN', accountType: 'PERSONAL', externalId: 'li-cap',
        name: 'li', accessToken: encryptSecret('t'), tokenExpiry: new Date(Date.now() + 86_400_000),
      },
    })
    const images = [`https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/a.jpg`, `https://res.cloudinary.com/demo/image/upload/v1/postify/${user.id}/b.jpg`]

    const xPost = await prisma.post.create({
      data: {
        userId: user.id, text: 'x with image', mediaUrls: [images[0]], mediaTypes: ['image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: x.id }] },
      },
    })
    const liPost = await prisma.post.create({
      data: {
        userId: user.id, text: 'li with two', mediaUrls: images, mediaTypes: ['image', 'image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: li.id }] },
      },
    })

    const rx = await publishPost(xPost.id, { mediaCloudName: 'demo' })
    const rl = await publishPost(liPost.id, { mediaCloudName: 'demo' })
    assert.equal(rx.failCount, 1)
    assert.equal(rl.failCount, 1)
    assert.equal(calls, 0, 'unsupported media must be rejected before the provider is contacted')

    const tx = await prisma.postTarget.findFirst({ where: { postId: xPost.id } })
    assert.match(String(tx?.errorMessage), /media publishing is not available/i)
    const tl = await prisma.postTarget.findFirst({ where: { postId: liPost.id } })
    assert.match(String(tl?.errorMessage), /single image/i)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Facebook Page: managed video posts to /{pageId}/videos with caption', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: Array<{ url: string; data: any }> = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    calls.push({ url: String(config.url), data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data })
    return { data: { id: 'fb-video-1' }, status: 200, headers: {}, config }
  }) as any

  const user = await prisma.user.create({ data: { email: `fbvid-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-vid',
        name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-vid',
      },
    })
    const videoUrl = `https://res.cloudinary.com/demo/video/upload/v1/postify/${user.id}/clip.mp4`
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'video caption', mediaUrls: [videoUrl], mediaTypes: ['video'],
        status: 'PUBLISHING', targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    await publishPost(post.id, { mediaCloudName: 'demo' })
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'SUCCESS', `rejected: ${t?.errorMessage}`)
    assert.equal(calls[0].url, `${GRAPH}/page-vid/videos`)
    assert.equal(calls[0].data.file_url, videoUrl)
    assert.equal(calls[0].data.description, 'video caption')
    assert.equal(t?.externalPostId, 'fb-video-1')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Facebook Page: multiple videos are rejected before any provider call', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('must not call provider') }) as any

  const user = await prisma.user.create({ data: { email: `fbvid2-${Date.now()}@test.invalid` } })
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-v2',
        name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-v2',
      },
    })
    const base = `https://res.cloudinary.com/demo/video/upload/v1/postify/${user.id}`
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'two videos', mediaUrls: [`${base}/a.mp4`, `${base}/b.mp4`],
        mediaTypes: ['video', 'video'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: acc.id }] },
      },
    })
    await publishPost(post.id, { mediaCloudName: 'demo' })
    assert.equal(calls, 0)
    const t = await prisma.postTarget.findFirst({ where: { postId: post.id } })
    assert.equal(t?.status, 'FAILED')
    assert.match(String(t?.errorMessage), /single video/i)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})
