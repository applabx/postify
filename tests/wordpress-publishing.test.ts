import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'
process.env.WORDPRESS_ALLOW_PRIVATE_HOSTS = 'true'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const SITE = 'https://wp.test'
const USER = 'editor'
const APP_PASSWORD = 'abcdEFGH1234ijklMNOP5678'
const BASIC = `Basic ${Buffer.from(`${USER}:${APP_PASSWORD}`).toString('base64')}`

type Call = { method: string; url: string; data: any; headers: any }

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & { response?: unknown; isAxiosError?: boolean }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

function wpAdapter(calls: Call[], handler: (url: string, config: any) => any) {
  return (async (config: any) => {
    const url = String(config.url)
    const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    calls.push({ method: String(config.method).toUpperCase(), url, data, headers: config.headers })
    const response = handler(url, config)
    if (response?.__error) throw axiosErr(response.status, response.body)
    return { data: response, status: response?.__status ?? 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, config }
  }) as any
}

// ─── Formatting and article validation ──────────────────────────────────────

test('article bodies keep headings, lists, links, formatting and pasted HTML', async () => {
  const { articleToHtml } = await import('../lib/wordpress-article')
  const markdown = [
    'Intro paragraph with **bold**, *italic* and a [link](https://example.com/page).',
    '',
    '# Section heading',
    '',
    '- first item',
    '- second item with `code`',
    '',
    '1. ordered one',
    '2. ordered two',
    '',
    '> quoted line',
    '',
    '![alt text](https://example.com/image.jpg)',
  ].join('\n')
  const html = articleToHtml(markdown)
  assert.match(html, /<p>Intro paragraph with <strong>bold<\/strong>, <em>italic<\/em> and a <a href="https:\/\/example.com\/page">link<\/a>.<\/p>/)
  assert.match(html, /<h2>Section heading<\/h2>/)
  assert.match(html, /<ul><li>first item<\/li><li>second item with <code>code<\/code><\/li><\/ul>/)
  assert.match(html, /<ol><li>ordered one<\/li><li>ordered two<\/li><\/ol>/)
  assert.match(html, /<blockquote><p>quoted line<\/p><\/blockquote>/)
  assert.match(html, /<img src="https:\/\/example.com\/image.jpg" alt="alt text" \/>/)
  // Scripts are escaped in Markdown mode.
  assert.match(articleToHtml('<script>alert(1)</script>'), /&lt;script&gt;/)

  const pasted = '<h2>Raw</h2><table><tr><td>cell</td></tr></table>'
  assert.equal(articleToHtml(pasted), pasted)
  assert.equal(articleToHtml('   '), '')
})

test('article fields are normalized and validated before storage', async () => {
  const { normalizeArticle } = await import('../lib/wordpress-article')
  const base = { title: '  My article  ', content: 'Body', categories: [3, 3, 5], tags: [] }
  const ok = normalizeArticle(base)
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  assert.equal(ok.article.title, 'My article')
  assert.deepEqual(ok.article.categories, [3, 5])
  assert.equal(ok.article.status, 'publish')

  assert.match(String((normalizeArticle({ ...base, title: '  ' }) as any).error), /article title/)
  assert.match(String((normalizeArticle({ ...base, content: '' }) as any).error), /article content/)
  assert.match(String((normalizeArticle({ ...base, slug: 'Not A Slug' }) as any).error), /lowercase slug/)
  assert.match(String((normalizeArticle({ ...base, title: 'a'.repeat(201) }) as any).error), /200 characters/)
  assert.match(String((normalizeArticle({ ...base, categories: [0] }) as any).error), /categories/)
  assert.match(String((normalizeArticle({ ...base, featuredImageUrl: 'http://insecure.test/a.jpg' }) as any).error), /Upload the featured image/)
  const draft = normalizeArticle({ ...base, status: 'draft' })
  assert.equal(draft.ok && draft.article.status, 'draft')
})

test('site URLs normalize to an origin and private hosts are refused', async () => {
  const { normalizeWordPressSite, assertReachableSite } = await import('../lib/oauth/wordpress')
  assert.equal(normalizeWordPressSite('wp.test'), 'https://wp.test')
  assert.equal(normalizeWordPressSite('https://wp.test/'), 'https://wp.test')
  assert.equal(normalizeWordPressSite('https://wp.test/blog/wp-json/wp/v2/'), 'https://wp.test/blog')
  assert.equal(normalizeWordPressSite('ftp://wp.test'), null)
  assert.equal(normalizeWordPressSite('https://user:pass@wp.test'), null)
  assert.equal(normalizeWordPressSite('   '), null)

  delete process.env.WORDPRESS_ALLOW_PRIVATE_HOSTS
  try {
    await assert.rejects(assertReachableSite('http://wp.test'), /https:\/\//)
    await assert.rejects(assertReachableSite('https://127.0.0.1:8443'), /public https/)
    await assert.rejects(assertReachableSite('https://192.168.1.5'), /public https/)
  } finally {
    process.env.WORDPRESS_ALLOW_PRIVATE_HOSTS = 'true'
  }
})

// ─── Connection verification ────────────────────────────────────────────────

test('connect verifies the site, identity and publishing capability', async () => {
  const { http } = await import('../lib/oauth/http')
  const { inspectWordPressSite } = await import('../lib/oauth/wordpress')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, url => {
    if (url === `${SITE}/wp-json/`) {
      return { name: 'Postify Blog', description: 'News', url: SITE, namespaces: ['wp/v2', 'oembed/1.0'] }
    }
    if (url.includes('/wp/v2/users/me')) {
      return { id: 7, name: 'Editor', slug: 'editor', capabilities: { publish_posts: true, edit_posts: true, upload_files: true } }
    }
    return { __error: true, status: 404, body: { code: 'rest_no_route', message: 'No route' } }
  })
  try {
    const identity = await inspectWordPressSite({ siteUrl: 'wp.test', username: USER, applicationPassword: APP_PASSWORD })
    assert.equal(identity.site.name, 'Postify Blog')
    assert.equal(identity.user.name, 'Editor')
    assert.equal(identity.canPublish, true)
    assert.equal(identity.publishingVerified, true)
    assert.equal(identity.canUpload, true)
    assert.equal(calls[0].url, `${SITE}/wp-json/`)
    assert.equal(calls[0].headers.Authorization, BASIC)
    assert.match(calls[1].url, /users\/me\?context=edit$/)
    assert.ok(!JSON.stringify(identity).includes(APP_PASSWORD))
  } finally { http.defaults.adapter = original }
})

test('connect explains bad credentials, missing permissions and an unavailable REST API', async () => {
  const { http } = await import('../lib/oauth/http')
  const { inspectWordPressSite } = await import('../lib/oauth/wordpress')
  const original = http.defaults.adapter
  const inspect = () => inspectWordPressSite({ siteUrl: SITE, username: USER, applicationPassword: APP_PASSWORD })
  try {
    http.defaults.adapter = wpAdapter([], () => ({ __error: true, status: 401, body: { code: 'rest_cannot_read', message: 'Not authenticated' } }))
    await assert.rejects(inspect(), /rejected the username or application password/i)

    http.defaults.adapter = wpAdapter([], url => url.endsWith('/wp-json/')
      ? { name: 'Site', namespaces: ['wp/v2'] }
      : { id: 7, name: 'Subscriber', capabilities: { publish_posts: false, edit_posts: false } })
    await assert.rejects(inspect(), /cannot publish posts/i)

    http.defaults.adapter = wpAdapter([], () => ({ __error: true, status: 404, body: { message: 'Not found' } }))
    await assert.rejects(inspect(), /REST API was not found/i)

    http.defaults.adapter = (async (config: any) => ({
      data: '<html><body>Not JSON</body></html>',
      status: 200,
      headers: { 'content-type': 'text/html' },
      config,
    })) as any
    await assert.rejects(inspect(), /did not return JSON/i)

    // Capabilities hidden: an authenticated posts read proves edit access.
    const calls: Call[] = []
    http.defaults.adapter = wpAdapter(calls, url => {
      if (url === `${SITE}/wp-json/`) return { name: 'Site', namespaces: ['wp/v2'] }
      if (url.includes('/users/me')) return { id: 7, name: 'Editor', slug: 'editor' }
      if (url.includes('/wp/v2/posts?context=edit')) return []
      return { __error: true, status: 404, body: {} }
    })
    const identity = await inspect()
    assert.equal(identity.publishingVerified, false)
    assert.match(calls.map(c => c.url).join(','), /wp\/v2\/posts\?context=edit/)
  } finally { http.defaults.adapter = original }
})

test('category and tag retrieval returns existing terms only', async () => {
  const { http } = await import('../lib/oauth/http')
  const { listWordPressTerms } = await import('../lib/oauth/wordpress')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, url => url.includes('/wp/v2/tags')
    ? [{ id: 4, name: 'release', slug: 'release', count: 3 }, { id: 'bad', name: 'ignored' }]
    : [{ id: 2, name: 'News', slug: 'news', count: 9 }])
  try {
    const tags = await listWordPressTerms(SITE, { username: USER, password: APP_PASSWORD }, 'tags')
    assert.deepEqual(tags, [{ id: 4, name: 'release', slug: 'release', count: 3 }])
    assert.match(calls[0].url, /\/wp\/v2\/tags\?per_page=100.*_fields=id,name,slug,count$/)
    assert.equal(calls[0].headers.Authorization, BASIC)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ─────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `wp-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'WORDPRESS', accountType: 'BLOG',
      externalId: SITE, name: 'Postify Blog', handle: USER,
      accessToken: encryptSecret(`${USER}:${APP_PASSWORD}`),
    },
  })
  return { prisma, user, account }
}

async function createArticlePost(prisma: any, userId: string, accountId: string, overrides: {
  text?: string
  article?: any
  status?: string
  scheduledAt?: Date | null
  extraAccountId?: string
} = {}) {
  const article = {
    title: 'My article', content: 'Hello article', status: 'publish',
    categories: [2], tags: [4], excerpt: 'Short excerpt', slug: 'my-article',
    ...overrides.article,
  }
  return prisma.post.create({
    data: {
      userId,
      text: overrides.text ?? 'Social caption',
      status: overrides.status ?? 'PUBLISHING',
      scheduledAt: overrides.scheduledAt ?? null,
      targets: {
        create: [
          {
            socialAccountId: accountId,
            content: article.content,
            articleTitle: article.title,
            articleExcerpt: article.excerpt,
            articleSlug: article.slug,
            articleStatus: article.status,
            articleCategories: article.categories,
            articleTags: article.tags,
          },
          ...(overrides.extraAccountId ? [{ socialAccountId: overrides.extraAccountId }] : []),
        ],
      },
    },
  })
}

test('WordPress immediate publish stores the post id and canonical URL', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, url => url.endsWith('/wp/v2/posts')
    ? { id: 321, link: `${SITE}/my-article/`, status: 'publish' }
    : { __error: true, status: 404, body: {} })
  try {
    const post = await createArticlePost(prisma, user.id, account.id)
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, '321')
    assert.equal(target.externalUrl, `${SITE}/my-article/`)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].headers.Authorization, BASIC)
    const payload = calls[0].data
    assert.equal(payload.title, 'My article')
    assert.equal(payload.content, '<p>Hello article</p>')
    assert.equal(payload.status, 'publish')
    assert.equal(payload.slug, 'my-article')
    assert.equal(payload.excerpt, 'Short excerpt')
    assert.deepEqual(payload.categories, [2])
    assert.deepEqual(payload.tags, [4])
    assert.equal(payload.featured_media, undefined)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('WordPress drafts are delivered as drafts without a public link', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, () => ({ id: 322, link: `${SITE}?p=322&preview=true`, status: 'draft' }))
  try {
    const post = await createArticlePost(prisma, user.id, account.id, { article: { status: 'draft' } })
    await publishPost(post.id)
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.articleStatus, 'draft')
    assert.equal(target.externalPostId, '322')
    assert.equal(target.externalUrl, null, 'drafts must not expose a public article link')
    assert.equal(calls[0].data.status, 'draft')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('featured images upload to the site media library before the article', async () => {
  const { http } = await import('../lib/oauth/http')
  const { publishWordPressArticle } = await import('../lib/oauth/wordpress')
  const { articleToHtml } = await import('../lib/wordpress-article')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, url => {
    if (url.endsWith('/wp/v2/media')) return { id: 55, source_url: `${SITE}/upload/featured.jpg` }
    if (url.endsWith('/wp/v2/posts')) return { id: 323, link: `${SITE}/with-image/`, status: 'publish' }
    return { __error: true, status: 404, body: {} }
  })
  const jpeg = Buffer.from('ffd8ffe001020304', 'hex')
  try {
    const created = await publishWordPressArticle({
      site: SITE,
      credential: { username: USER, password: APP_PASSWORD },
      article: {
        title: 'With image', content: 'Body', categories: [], tags: [], status: 'publish',
        featuredImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/postify/owner/photo-1200.jpg',
      },
      targetId: 'target-1',
      scope: { ownerId: 'owner', cloudName: 'demo' },
      downloadImage: async () => ({ buffer: jpeg, mimeType: 'image/jpeg' }),
    })
    assert.equal(created.id, '323')
    assert.equal(calls[0].url, `${SITE}/wp-json/wp/v2/media`)
    assert.ok(calls[0].data instanceof FormData)
    assert.equal((calls[0].data as FormData).getAll('file').length, 1)
    assert.equal(calls[1].data.featured_media, 55)
    assert.equal(calls[1].data.content, articleToHtml('Body'))
  } finally { http.defaults.adapter = original }
})

test('multiple WordPress sites and a social destination publish independently', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const otherSite = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'WORDPRESS', accountType: 'BLOG',
      externalId: 'https://second.test', name: 'Second Site', handle: 'editor2',
      accessToken: encryptSecret(`editor2:${APP_PASSWORD}`),
    },
  })
  const facebook = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-wp',
      name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-wp',
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = wpAdapter(calls, url => {
    if (url.includes('second.test')) return { id: 501, link: 'https://second.test/second/', status: 'publish' }
    if (url.includes('/wp/v2/posts')) return { id: 500, link: `${SITE}/first/`, status: 'publish' }
    if (url.includes('facebook.com')) return { id: 'fb-1' }
    return { __error: true, status: 404, body: {} }
  })
  try {
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Shared caption', status: 'PUBLISHING',
        targets: {
          create: [
            { socialAccountId: account.id, content: 'First body', articleTitle: 'First', articleStatus: 'publish' },
            { socialAccountId: otherSite.id, content: 'Second body', articleTitle: 'Second', articleStatus: 'publish' },
            { socialAccountId: facebook.id },
          ],
        },
      },
    })
    await publishPost(post.id)
    const targets = await prisma.postTarget.findMany({ where: { postId: post.id } })
    assert.equal(targets.filter(t => t.status === 'SUCCESS').length, 3, targets.map(t => t.errorMessage).join(' | '))
    const wpPayloads = calls.filter(c => c.url.endsWith('/wp/v2/posts')).map(c => c.data)
    assert.deepEqual(wpPayloads.map(p => p.title).sort(), ['First', 'Second'])
    assert.equal(calls.filter(c => c.url.includes('facebook.com')).length, 1)
    assert.equal(targets.find(t => t.socialAccountId === facebook.id)?.externalPostId, 'fb-1')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('WordPress future schedules wait, due schedules publish, and failures are classified', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const original = http.defaults.adapter
  try {
    let calls = 0
    http.defaults.adapter = (async () => { calls++; return { data: { id: 600, link: `${SITE}/x/`, status: 'publish' }, status: 200, headers: { 'content-type': 'application/json' } } }) as any
    // Far beyond the schedule-recovery horizon so parallel recovery tests do
    // not enqueue (or count) this fixture post.
    const future = await createArticlePost(prisma, user.id, account.id, { scheduledAt: new Date(Date.now() + 3 * 24 * 3_600_000), status: 'SCHEDULED' })
    await publishPost(future.id)
    assert.equal(calls, 0, 'a future schedule must not publish early')
    const futureTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: future.id } })
    assert.equal(futureTarget.status, 'PENDING')

    const due = await createArticlePost(prisma, user.id, account.id, { scheduledAt: new Date(Date.now() - 60_000), status: 'PUBLISHING' })
    await publishPost(due.id)
    assert.equal(calls, 1)
    const dueTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: due.id } })
    assert.equal(dueTarget.status, 'SUCCESS')

    http.defaults.adapter = wpAdapter([], () => ({ __error: true, status: 401, body: { message: 'Not authenticated' } }))
    const denied = await createArticlePost(prisma, user.id, account.id)
    await publishPost(denied.id)
    const deniedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: denied.id } })
    assert.equal(deniedTarget.status, 'FAILED')
    assert.match(String(deniedTarget.errorMessage), /rejected the username or application password/i)

    http.defaults.adapter = (async () => { throw new Error('socket hang up') }) as any
    const network = await createArticlePost(prisma, user.id, account.id)
    await publishPost(network.id)
    const networkTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: network.id } })
    assert.equal(networkTarget.status, 'FAILED')
    assert.ok(String(networkTarget.errorMessage).startsWith('[UNCERTAIN]'))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('connection health verifies a WordPress site without leaking the credential', async () => {
  const { http } = await import('../lib/oauth/http')
  const { baseHealth, probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')

  const account = {
    id: 'wp-1', platform: 'WORDPRESS', accountType: 'BLOG', name: 'Postify Blog',
    externalId: SITE, accessToken: encryptSecret(`${USER}:${APP_PASSWORD}`), isActive: true, tokenExpiry: null,
  }
  assert.equal(baseHealth(account).publishingCapability, 'implemented')

  const original = http.defaults.adapter
  try {
    http.defaults.adapter = wpAdapter([], url => {
      if (url === `${SITE}/wp-json/`) return { name: 'Postify Blog', namespaces: ['wp/v2'] }
      if (url.includes('/users/me')) return { id: 7, name: 'Editor', slug: 'editor', capabilities: { publish_posts: true } }
      return { __error: true, status: 404, body: {} }
    })
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.match(String(healthy.identityDetail), /Postify Blog/)
    assert.ok(!JSON.stringify(healthy).includes(APP_PASSWORD))

    http.defaults.adapter = wpAdapter([], () => ({ __error: true, status: 401, body: {} }))
    const rejected = await probeIdentity(account)
    assert.equal(rejected.identity, 'failed')
    assert.equal(rejected.reconnectRequired, true)
  } finally { http.defaults.adapter = original }
})
