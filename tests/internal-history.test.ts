import { test } from 'node:test'
import assert from 'node:assert/strict'
import { http } from '../lib/oauth/http'
import { handleInternalHistory } from '../lib/internal-history'
import { encryptSecret } from '../lib/secrets'

process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

const SERVICE_SECRET = 'history-test-secret-not-for-production'
const AUTH = `Bearer ${SERVICE_SECRET}`
const NOW = Date.parse('2026-12-23T10:00:00.000Z')

const BRANDS = {
  '9cv9': {
    ownerEmail: 'owner@9cv9.test',
    platforms: ['linkedin', 'threads'],
    accounts: [
      { postifyAccountId: 'acc_li', providerAccountId: '13250249', accountUrl: 'https://www.linkedin.com/company/9cv9', openclawAccountId: 'linkedin-company-9cv9' },
      { postifyAccountId: 'acc_th', providerAccountId: '29317874814577975', accountUrl: 'https://www.threads.com/@9cv9official', openclawAccountId: 'threads-9cv9-official' },
    ],
    articleHosts: ['blog.9cv9.com'],
    mediaHosts: ['blog.9cv9.com'],
  },
}

const ENV = {
  POSTIFY_INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
  POSTIFY_INTERNAL_BRANDS: JSON.stringify(BRANDS),
}

const ACCOUNTS: Record<string, any> = {
  acc_li: {
    id: 'acc_li', userId: 'user_1', platform: 'LINKEDIN', accountType: 'PAGE', externalId: '13250249',
    name: '9cv9 | Vietnam Number One Career Platform', handle: '9cv9', isActive: true, tokenExpiry: null,
    accessToken: encryptSecret('fixture-token'), refreshToken: null,
  },
  acc_th: {
    id: 'acc_th', userId: 'user_1', platform: 'THREADS', accountType: 'PERSONAL', externalId: '29317874814577975',
    name: '9cv9', handle: '9cv9official', isActive: true, tokenExpiry: null,
    accessToken: encryptSecret('fixture-token'), refreshToken: null,
  },
}

const baseDeps = {
  env: ENV,
  now: () => NOW,
  findOwnerByEmail: async (email: string) => email.toLowerCase() === 'owner@9cv9.test' ? { id: 'user_1' } : null,
  findAccountById: async (id: string) => ACCOUNTS[id] ?? null,
  logError: () => {},
  fetchLinkedInHistory: async () => ({
    items: [{ providerPublicationId: 'urn:li:share:1', caption: 'Hello https://blog.9cv9.com/a/', publishedAt: '2026-12-20T10:00:00.000Z', url: 'https://www.linkedin.com/feed/update/urn:li:share:1', mediaIds: [], mediaType: 'text' }],
    coverage: { platform: 'linkedin', pages: 1, retrieved: 1, pageSize: 50, truncated: false, paginationComplete: true, incremental: false, stopAtIdFound: null, incrementalComplete: null, missingFields: { caption: 0, publishedAt: 0, url: 0, media: 1 }, oldestPublishedAt: '2026-12-20T10:00:00.000Z', newestPublishedAt: '2026-12-20T10:00:00.000Z', notes: [] },
  }),
  fetchThreadsHistory: async () => ({
    items: [{ providerPublicationId: 'th-1', caption: 'Threads post', publishedAt: '2026-12-21T10:00:00.000Z', url: 'https://www.threads.com/@9cv9official/post/th-1', mediaIds: [], mediaType: 'text' }],
    coverage: { platform: 'threads', pages: 1, retrieved: 1, pageSize: 100, truncated: false, paginationComplete: true, incremental: false, stopAtIdFound: null, incrementalComplete: null, missingFields: { caption: 0, publishedAt: 0, url: 0, media: 1 }, oldestPublishedAt: '2026-12-21T10:00:00.000Z', newestPublishedAt: '2026-12-21T10:00:00.000Z', notes: [] },
  }),
}

const LINKEDIN_BODY = { brandId: '9cv9', platform: 'linkedin', postifyAccountId: 'acc_li', providerAccountId: '13250249' }
const THREADS_BODY = { brandId: '9cv9', platform: 'threads', postifyAccountId: 'acc_th', providerAccountId: '29317874814577975' }

test('internal history requires service bearer and allowlisted destination', async () => {
  const noAuth = await handleInternalHistory(LINKEDIN_BODY, null, baseDeps)
  assert.equal(noAuth.status, 401)

  const wrong = await handleInternalHistory(LINKEDIN_BODY, 'Bearer wrong', baseDeps)
  assert.equal(wrong.status, 401)

  const bad = await handleInternalHistory({ ...LINKEDIN_BODY, providerAccountId: '999' }, AUTH, baseDeps)
  assert.equal(bad.status, 403)
  assert.equal(bad.body.error, 'destination_not_authorized')

  const mismatch = await handleInternalHistory(THREADS_BODY, AUTH, {
    ...baseDeps,
    findAccountById: async () => ({ ...ACCOUNTS.acc_th, externalId: 'other' }),
  })
  assert.equal(mismatch.status, 403)
  assert.equal(mismatch.body.error, 'destination_mismatch')
})

test('internal history returns normalized LinkedIn/Threads items and coverage', async () => {
  const li = await handleInternalHistory(LINKEDIN_BODY, AUTH, baseDeps)
  assert.equal(li.status, 200)
  assert.equal(li.body.ok, true)
  assert.equal(li.body.platform, 'linkedin')
  assert.equal((li.body.items as any[]).length, 1)
  assert.equal((li.body.items as any[])[0].providerPublicationId, 'urn:li:share:1')
  assert.equal((li.body.coverage as any).permissionsStatus, 'read_ok')

  const th = await handleInternalHistory(THREADS_BODY, AUTH, baseDeps)
  assert.equal(th.status, 200)
  assert.equal((th.body.items as any[])[0].url, 'https://www.threads.com/@9cv9official/post/th-1')
})

test('internal history fails closed when the token is expired or provider denies access', async () => {
  const expired = await handleInternalHistory(LINKEDIN_BODY, AUTH, {
    ...baseDeps,
    findAccountById: async () => ({ ...ACCOUNTS.acc_li, tokenExpiry: new Date(NOW - 1000) }),
  })
  assert.equal(expired.status, 401)
  assert.equal(expired.body.error, 'provider_token_expired')

  const denied = await handleInternalHistory(LINKEDIN_BODY, AUTH, {
    ...baseDeps,
    fetchLinkedInHistory: async () => {
      const err = new Error('denied') as Error & { response?: unknown }
      err.response = { status: 403, data: {} }
      throw err
    },
  })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'provider_permission_denied')

  const rateLimited = await handleInternalHistory(LINKEDIN_BODY, AUTH, {
    ...baseDeps,
    fetchLinkedInHistory: async () => {
      const err = new Error('limited') as Error & { response?: unknown }
      err.response = { status: 429, headers: { 'retry-after': '60' }, data: {} }
      throw err
    },
  })
  assert.equal(rateLimited.status, 429)
  assert.equal(rateLimited.body.error, 'provider_rate_limited')
  assert.equal(rateLimited.body.retryAfter, '60')
})

test('LinkedIn provider history paginates with start/count and normalizes fields', async () => {
  const original = http.defaults.adapter
  const starts: string[] = []
  http.defaults.adapter = (async (config: any) => {
    assert.equal(config.method, 'get')
    assert.ok(String(config.url).startsWith('https://api.linkedin.com/rest/posts?'))
    const query = new URL(String(config.url)).searchParams
    assert.equal(query.get('q'), 'author')
    assert.equal(query.get('author'), 'urn:li:organization:13250249')
    starts.push(String(query.get('start')))
    if (String(query.get('start')) === '0') {
      return {
        data: {
          elements: [{
            id: 'urn:li:share:101',
            commentary: 'First post https://blog.9cv9.com/a/',
            publishedAt: Date.parse('2026-12-20T10:00:00Z'),
            content: { media: { id: 'urn:li:image:abc' } },
          }],
          paging: { links: [{ rel: 'next' }] },
        },
        status: 200, headers: {}, config,
      }
    }
    return {
      data: { elements: [{ id: 'urn:li:share:102', commentary: 'Second post', createdAt: Date.parse('2026-12-21T10:00:00Z') }] },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchLinkedInOrganizationHistory } = await import('../lib/internal-history')
    const res = await fetchLinkedInOrganizationHistory('token', '13250249', { pageSize: 1 })
    assert.deepEqual(starts, ['0', '1'])
    assert.equal(res.items.length, 2)
    assert.equal(res.items[0].url, 'https://www.linkedin.com/feed/update/urn:li:share:101')
    assert.deepEqual(res.items[0].mediaIds, ['urn:li:image:abc'])
    assert.equal(res.items[1].caption, 'Second post')
    assert.equal(res.coverage.pages, 2)
    assert.equal(res.coverage.paginationComplete, true)
  } finally {
    http.defaults.adapter = original
  }
})

test('LinkedIn provider history supports resumable startOffset and reports nextStart when capped', async () => {
  const original = http.defaults.adapter
  const starts: string[] = []
  http.defaults.adapter = (async (config: any) => {
    const url = new URL(String(config.url))
    starts.push(String(url.searchParams.get('start')))
    return {
      data: {
        elements: [{ id: `urn:li:share:${url.searchParams.get('start')}`, commentary: 'Post' }],
        paging: { links: [{ rel: 'next' }] },
      },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchLinkedInOrganizationHistory } = await import('../lib/internal-history')
    const res = await fetchLinkedInOrganizationHistory('token', '13250249', { pageSize: 1, maxPages: 1, startOffset: 500 })
    assert.deepEqual(starts, ['500'])
    assert.equal(res.items[0].providerPublicationId, 'urn:li:share:500')
    assert.equal(res.coverage.truncated, true)
    assert.equal(res.coverage.startOffset, 500)
    assert.equal(res.coverage.nextStart, 501)
  } finally {
    http.defaults.adapter = original
  }
})

test('Threads provider history follows cursors and normalizes fields', async () => {
  const original = http.defaults.adapter
  const cursors: string[] = []
  http.defaults.adapter = (async (config: any) => {
    assert.equal(config.method, 'get')
    assert.match(String(config.url), /^https:\/\/graph\.threads\.net\/v1\.0\/29317874814577975\/threads$/)
    cursors.push(String(config.params.after ?? 'first'))
    if (!config.params.after) {
      return {
        data: {
          data: [{ id: 'th-1', text: 'First', timestamp: '2026-12-20T10:00:00+0000', permalink: 'https://www.threads.com/@9cv9official/post/th-1', media_type: 'TEXT_POST' }],
          paging: { cursors: { after: 'cursor-2' }, next: 'https://graph.threads.net/v1.0/29317874814577975/threads?after=cursor-2' },
        },
        status: 200, headers: {}, config,
      }
    }
    return {
      data: {
        data: [{ id: 'th-2', text: 'Second', timestamp: '2026-12-21T10:00:00+0000', permalink: 'https://www.threads.com/@9cv9official/post/th-2', media_type: 'IMAGE', media_url: 'https://scontent.example/img.jpg' }],
        paging: { cursors: { after: 'cursor-3' } },
      },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchThreadsUserHistory } = await import('../lib/internal-history')
    const res = await fetchThreadsUserHistory('token', '29317874814577975', { pageSize: 1 })
    assert.deepEqual(cursors, ['first', 'cursor-2'])
    assert.equal(res.items.length, 2)
    assert.equal(res.items[0].publishedAt, '2026-12-20T10:00:00.000Z')
    assert.deepEqual(res.items[1].mediaIds, ['https://scontent.example/img.jpg'])
    assert.equal(res.coverage.truncated, false)
  } finally {
    http.defaults.adapter = original
  }
})

test('Facebook Page provider history follows cursors and normalizes posts', async () => {
  const original = http.defaults.adapter
  const afters: string[] = []
  http.defaults.adapter = (async (config: any) => {
    assert.equal(config.method, 'get')
    assert.match(String(config.url), /^https:\/\/graph\.facebook\.com\/v23\.0\/1782279662065630\/posts$/)
    assert.match(String(config.headers.Authorization), /^Bearer /)
    afters.push(String(config.params.after ?? 'first'))
    if (!config.params.after) {
      return {
        data: {
          data: [{
            id: '1782279662065630_101',
            message: 'Page post https://blog.9cv9.com/page-history/',
            created_time: '2026-12-20T10:00:00+0000',
            permalink_url: 'https://www.facebook.com/1782279662065630/posts/101',
            full_picture: 'https://scontent.example/pic.jpg',
            attachments: { data: [{ type: 'photo', media_type: 'photo', url: 'https://blog.9cv9.com/page-history/' }] },
          }],
          paging: { cursors: { after: 'fb-cursor-2' }, next: 'https://graph.facebook.com/v23.0/next' },
        },
        status: 200, headers: {}, config,
      }
    }
    return {
      data: {
        data: [{
          id: '1782279662065630_102',
          created_time: '2026-12-21T10:00:00+0000',
          permalink_url: 'https://www.facebook.com/1782279662065630/posts/102',
        }],
      },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchFacebookPageHistory } = await import('../lib/internal-history')
    const res = await fetchFacebookPageHistory('page-token', '1782279662065630', {})
    assert.deepEqual(afters, ['first', 'fb-cursor-2'])
    assert.equal(res.items.length, 2)
    assert.equal(res.items[0].caption, 'Page post https://blog.9cv9.com/page-history/')
    assert.equal(res.items[0].publishedAt, '2026-12-20T10:00:00.000Z')
    assert.deepEqual(res.items[0].mediaIds, ['https://scontent.example/pic.jpg'])
    assert.equal(res.items[0].mediaType, 'photo')
    assert.deepEqual(res.items[0].links, ['https://blog.9cv9.com/page-history/'])
    assert.equal(res.coverage.platform, 'facebook')
    assert.equal(res.coverage.pages, 2)
    assert.equal(res.coverage.paginationComplete, true)
  } finally {
    http.defaults.adapter = original
  }
})

test('Instagram provider history follows cursors and normalizes media', async () => {
  const original = http.defaults.adapter
  const afters: string[] = []
  http.defaults.adapter = (async (config: any) => {
    assert.equal(config.method, 'get')
    assert.match(String(config.url), /^https:\/\/graph\.facebook\.com\/v23\.0\/17841444379383183\/media$/)
    afters.push(String(config.params.after ?? 'first'))
    if (!config.params.after) {
      return {
        data: {
          data: [{
            id: 'ig-1',
            caption: 'Instagram post https://blog.9cv9.com/ig-history/',
            permalink: 'https://www.instagram.com/p/ABC123/',
            timestamp: '2026-12-20T10:00:00+0000',
            media_type: 'IMAGE',
            media_url: 'https://scontent.example/ig.jpg',
          }],
          paging: { cursors: { after: 'ig-cursor-2' }, next: 'https://graph.facebook.com/v23.0/next' },
        },
        status: 200, headers: {}, config,
      }
    }
    return {
      data: { data: [{ id: 'ig-2', caption: 'Second', timestamp: '2026-12-21T10:00:00+0000', media_type: 'VIDEO', thumbnail_url: 'https://scontent.example/thumb.jpg' }] },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchInstagramUserHistory } = await import('../lib/internal-history')
    const res = await fetchInstagramUserHistory('page-token', '17841444379383183', {})
    assert.deepEqual(afters, ['first', 'ig-cursor-2'])
    assert.equal(res.items.length, 2)
    assert.equal(res.items[0].url, 'https://www.instagram.com/p/ABC123/')
    assert.deepEqual(res.items[0].mediaIds, ['https://scontent.example/ig.jpg'])
    assert.equal(res.items[1].mediaType, 'VIDEO')
    assert.deepEqual(res.items[1].mediaIds, ['https://scontent.example/thumb.jpg'])
    assert.equal(res.coverage.platform, 'instagram')
    assert.equal(res.coverage.pages, 2)
  } finally {
    http.defaults.adapter = original
  }
})

test('Bluesky provider history uses public AppView, skips reposts/replies and maps media', async () => {
  const original = http.defaults.adapter
  const cursors: string[] = []
  const did = 'did:plc:zpueuw2rkwmbzunwgvmkrt5u'
  http.defaults.adapter = (async (config: any) => {
    assert.equal(config.method, 'get')
    assert.equal(String(config.url), 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed')
    assert.equal(config.params.actor, did)
    assert.equal(config.params.filter, 'posts_no_replies')
    cursors.push(String(config.params.cursor ?? 'first'))
    if (!config.params.cursor) {
      return {
        data: {
          feed: [
            {
              post: {
                uri: `at://${did}/app.bsky.feed.post/3kabc`,
                author: { did, handle: '9cv9recruitment.bsky.social' },
                record: { text: 'Bluesky post blog.9cv9.com/top-10-best-...', createdAt: '2026-12-20T10:00:00.000Z', facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://blog.9cv9.com/bsky-history/' }] }] },
                indexedAt: '2026-12-20T10:00:01.000Z',
                embed: { $type: 'app.bsky.embed.images#view', images: [{ fullsize: 'https://cdn.bsky.app/img.jpg' }] },
              },
            },
            {
              reason: { $type: 'app.bsky.feed.defs#reasonRepost' },
              post: { uri: `at://${did}/app.bsky.feed.post/repost`, author: { did: 'did:plc:other' }, record: { text: 'repost' } },
            },
            {
              post: {
                uri: `at://${did}/app.bsky.feed.post/reply`,
                author: { did, handle: '9cv9recruitment.bsky.social' },
                record: { text: 'reply', reply: { parent: {} } },
              },
            },
          ],
          cursor: 'bsky-cursor-2',
        },
        status: 200, headers: {}, config,
      }
    }
    return {
      data: {
        feed: [{
          post: {
            uri: `at://${did}/app.bsky.feed.post/3kdef`,
            author: { did, handle: '9cv9recruitment.bsky.social' },
            record: { text: 'Second post', createdAt: '2026-12-21T10:00:00.000Z' },
          },
        }],
      },
      status: 200, headers: {}, config,
    }
  }) as any
  try {
    const { fetchBlueskyAuthorHistory } = await import('../lib/internal-history')
    const res = await fetchBlueskyAuthorHistory('9cv9recruitment.bsky.social', did, {})
    assert.deepEqual(cursors, ['first', 'bsky-cursor-2'])
    assert.equal(res.items.length, 2)
    assert.equal(res.items[0].providerPublicationId, `at://${did}/app.bsky.feed.post/3kabc`)
    assert.equal(res.items[0].caption, 'Bluesky post blog.9cv9.com/top-10-best-...')
    assert.deepEqual(res.items[0].links, ['https://blog.9cv9.com/bsky-history/'])
    assert.equal(res.items[0].url, 'https://bsky.app/profile/9cv9recruitment.bsky.social/post/3kabc')
    assert.deepEqual(res.items[0].mediaIds, ['https://cdn.bsky.app/img.jpg'])
    assert.equal(res.items[0].mediaType, 'image')
    assert.equal(res.coverage.platform, 'bluesky')
    assert.equal(res.coverage.pages, 2)
  } finally {
    http.defaults.adapter = original
  }
})

test('internal history authorizes facebook/instagram/bluesky with decrypted Page tokens', async () => {
  const env = {
    ...ENV,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': {
        ...BRANDS['9cv9'],
        platforms: ['linkedin', 'threads', 'facebook', 'instagram', 'bluesky'],
        accounts: [
          ...BRANDS['9cv9'].accounts,
          { postifyAccountId: 'acc_fb', providerAccountId: '1782279662065630', accountUrl: 'https://www.facebook.com/1782279662065630', openclawAccountId: 'facebook-9cv9-singapore' },
          { postifyAccountId: 'acc_ig', providerAccountId: '17841444379383183', accountUrl: 'https://www.instagram.com/9cv9official/', openclawAccountId: 'instagram-9cv9-official' },
          { postifyAccountId: 'acc_bsky', providerAccountId: 'did:plc:zpueuw2rkwmbzunwgvmkrt5u', accountUrl: 'https://bsky.app/profile/9cv9recruitment.bsky.social', openclawAccountId: 'bluesky-9cv9-recruitment' },
        ],
      },
    }),
  }
  const accounts: Record<string, any> = {
    acc_fb: { id: 'acc_fb', userId: 'user_1', platform: 'FACEBOOK', accountType: 'PAGE', externalId: '1782279662065630', name: '9cv9 Singapore', handle: null, isActive: true, tokenExpiry: null, accessToken: encryptSecret('user-token'), refreshToken: null, pageId: '1782279662065630', pageToken: encryptSecret('fb-page-token') },
    acc_ig: { id: 'acc_ig', userId: 'user_1', platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: '17841444379383183', name: '9cv9', handle: '9cv9official', isActive: true, tokenExpiry: null, accessToken: encryptSecret('user-token'), refreshToken: null, pageId: '1782279662065630', pageToken: encryptSecret('ig-page-token') },
    acc_bsky: { id: 'acc_bsky', userId: 'user_1', platform: 'BLUESKY', accountType: 'PERSONAL', externalId: 'did:plc:zpueuw2rkwmbzunwgvmkrt5u', name: '9cv9recruitment.bsky.social', handle: '9cv9recruitment.bsky.social', isActive: true, tokenExpiry: new Date(NOW - 1000), accessToken: encryptSecret('expired-bluesky-jwt'), refreshToken: null },
  }
  const seenTokens: string[] = []
  const stub = (platform: string) => async () => ({
    items: [{ providerPublicationId: 'p1', caption: `${platform} history https://blog.9cv9.com/${platform}/`, publishedAt: '2026-12-20T10:00:00.000Z', url: `https://example.test/${platform}/p1`, mediaIds: [], mediaType: 'text' }],
    coverage: { platform, pages: 1, retrieved: 1, pageSize: 100, truncated: false, paginationComplete: true, incremental: false, stopAtIdFound: null, incrementalComplete: null, startOffset: 0, nextStart: null, missingFields: { caption: 0, publishedAt: 0, url: 0, media: 1 }, oldestPublishedAt: '2026-12-20T10:00:00.000Z', newestPublishedAt: '2026-12-20T10:00:00.000Z', notes: [] },
  })
  const deps = {
    env,
    now: () => NOW,
    findOwnerByEmail: async () => ({ id: 'user_1' }),
    findAccountById: async (id: string) => accounts[id] ?? null,
    fetchFacebookHistory: async (token: string) => { seenTokens.push(token); return stub('facebook')() },
    fetchInstagramHistory: async (token: string) => { seenTokens.push(token); return stub('instagram')() },
    fetchBlueskyHistory: async () => stub('bluesky')(),
    logError: () => {},
  }
  for (const [platform, id, provider] of [
    ['facebook', 'acc_fb', '1782279662065630'],
    ['instagram', 'acc_ig', '17841444379383183'],
    ['bluesky', 'acc_bsky', 'did:plc:zpueuw2rkwmbzunwgvmkrt5u'],
  ] as const) {
    const res = await handleInternalHistory({ brandId: '9cv9', platform, postifyAccountId: id, providerAccountId: provider }, AUTH, deps)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    assert.equal(res.body.platform, platform)
    assert.equal((res.body.items as any[]).length, 1)
  }
  assert.deepEqual(seenTokens, ['fb-page-token', 'ig-page-token'])
})

test('Pinterest board history paginates with bookmarks and normalizes Pins', async () => {
  const original = http.defaults.adapter
  const bookmarks: Array<string | undefined> = []
  http.defaults.adapter = (async (config: any) => {
    assert.equal(String(config.method).toLowerCase(), 'get')
    assert.equal(config.url, 'https://api.pinterest.com/v5/boards/board-123/pins')
    assert.equal(String(config.headers?.Authorization ?? config.headers?.get?.('Authorization')), 'Bearer pin-token')
    bookmarks.push(config.params?.bookmark)
    if (!config.params?.bookmark) {
      return {
        status: 200, headers: {}, config,
        data: {
          items: [
            {
              id: 'pin-1', created_at: '2026-12-22T10:00:00Z',
              title: 'Hiring guide', description: 'Full caption https://blog.9cv9.com/a/',
              link: 'https://blog.9cv9.com/a/',
              media: {
                media_type: 'IMAGE',
                images: {
                  '150x150': { url: 'https://i.pinimg.com/150.jpg' },
                  '600x': { url: 'https://i.pinimg.com/600.jpg' },
                },
              },
            },
            { id: 'pin-2', created_at: '2026-12-21T10:00:00Z', title: 'Title only' },
          ],
          bookmark: 'next-bookmark',
        },
      }
    }
    return {
      status: 200, headers: {}, config,
      data: { items: [{ id: 'pin-3', created_at: '2026-12-20T10:00:00Z', description: 'Last pin' }], bookmark: null },
    }
  }) as any
  try {
    const { fetchPinterestBoardHistory } = await import('../lib/internal-history')
    const res = await fetchPinterestBoardHistory('pin-token', 'board-123', { maxPages: 5 }, {
      PINTEREST_API_ORIGIN: 'https://api.pinterest.com/v5',
    })
    assert.deepEqual(bookmarks, [undefined, 'next-bookmark'])
    assert.equal(res.coverage.platform, 'pinterest')
    assert.equal(res.coverage.pages, 2)
    assert.equal(res.coverage.paginationComplete, true)
    assert.equal(res.coverage.truncated, false)
    assert.equal(res.items.length, 3)
    assert.equal(res.items[0].providerPublicationId, 'pin-1')
    assert.equal(res.items[0].caption, 'Full caption https://blog.9cv9.com/a/')
    assert.equal(res.items[0].url, 'https://www.pinterest.com/pin/pin-1/')
    assert.deepEqual(res.items[0].links, ['https://blog.9cv9.com/a/'])
    assert.deepEqual(res.items[0].mediaIds, ['https://i.pinimg.com/150.jpg', 'https://i.pinimg.com/600.jpg'])
    assert.equal(res.items[1].caption, 'Title only')
    assert.deepEqual(res.items[1].mediaIds, [])
  } finally {
    http.defaults.adapter = original
  }
})

test('internal history routes allowlisted Pinterest boards to the Pinterest fetcher', async () => {
  const env = {
    POSTIFY_INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': {
        ownerEmail: 'owner@9cv9.test',
        platforms: ['pinterest'],
        accounts: [{ postifyAccountId: 'acc_pin', providerAccountId: 'board-123' }],
        articleHosts: ['blog.9cv9.com'],
        mediaHosts: ['blog.9cv9.com'],
      },
    }),
  }
  const account = {
    id: 'acc_pin', userId: 'user_1', platform: 'PINTEREST', accountType: 'BOARD',
    externalId: 'board-123', name: '9cv9 official', handle: '9cv9official', isActive: true,
    tokenExpiry: null, accessToken: encryptSecret('pin-token'), refreshToken: encryptSecret('pin-refresh'),
  }
  const { fetchPinterestBoardHistory } = await import('../lib/internal-history')
  const res = await handleInternalHistory(
    { brandId: '9cv9', platform: 'pinterest', postifyAccountId: 'acc_pin', providerAccountId: 'board-123' },
    AUTH,
    {
      env,
      now: () => NOW,
      findOwnerByEmail: async () => ({ id: 'user_1' }),
      findAccountById: async () => account,
      fetchPinterestHistory: async (token) => {
        assert.equal(token, 'pin-token')
        return {
          items: [{ providerPublicationId: 'pin-9', caption: 'Pin caption https://blog.9cv9.com/p/', publishedAt: '2026-12-22T10:00:00.000Z', url: 'https://www.pinterest.com/pin/pin-9/', mediaIds: [], mediaType: 'image', links: ['https://blog.9cv9.com/p/'] }],
          coverage: { platform: 'pinterest', pages: 1, retrieved: 1, pageSize: 100, truncated: false, paginationComplete: true, incremental: false, stopAtIdFound: null, incrementalComplete: null, startOffset: 0, nextStart: null, missingFields: { caption: 0, publishedAt: 0, url: 0, media: 1 }, oldestPublishedAt: '2026-12-22T10:00:00.000Z', newestPublishedAt: '2026-12-22T10:00:00.000Z', notes: [] },
        }
      },
      logError: () => {},
    },
  )
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.platform, 'pinterest')
  assert.equal((res.body.items as any[])[0].url, 'https://www.pinterest.com/pin/pin-9/')
  assert.equal((res.body.coverage as any).permissionsStatus, 'read_ok')
  assert.equal(typeof fetchPinterestBoardHistory, 'function')
})

test('Tumblr provider history paginates with offset and normalizes posts', async () => {
  const { fetchTumblrBlogHistory } = await import('../lib/internal-history')
  const calls: Array<{ blog: string; limit?: number; offset?: number }> = []
  const page1 = Array.from({ length: 20 }, (_, i) => ({
    id_string: `100${i}`, type: 'text', summary: `Tumblr post ${i} https://blog.9cv9.com/tumblr-${i}/`,
    timestamp: 1798000000 + i, post_url: `https://9cv9recruitmentagency.tumblr.com/post/${100 + i}`,
  }))
  const page2 = [{
    id_string: '200', type: 'photo', body: 'Second page post https://blog.9cv9.com/tumblr-200/',
    timestamp: 1798001000, post_url: 'https://9cv9recruitmentagency.tumblr.com/post/200',
    photos: [{ alt_sizes: [{ url: 'https://64.media.tumblr.com/a.jpg' }] }],
  }]
  const clientFactory = ({ consumerKey, consumerSecret, token, tokenSecret }: any) => {
    assert.equal(consumerKey, 'ck')
    assert.equal(consumerSecret, 'cs')
    assert.equal(token, 'tok')
    assert.equal(tokenSecret, 'toksecret')
    return {
      blogPosts(blog: string, params: any, cb: (err: unknown, data: unknown) => void) {
        calls.push({ blog, limit: params.limit, offset: params.offset })
        cb(null, { response: { posts: params.offset === 0 ? page1 : page2, total_posts: 21 } })
      },
    }
  }
  const res = await fetchTumblrBlogHistory('tok', 'toksecret', '9cv9recruitmentagency', {}, {
    TUMBLR_CONSUMER_KEY: 'ck', TUMBLR_CONSUMER_SECRET: 'cs',
  }, clientFactory as any)
  assert.deepEqual(calls, [
    { blog: '9cv9recruitmentagency', limit: 20, offset: 0 },
    { blog: '9cv9recruitmentagency', limit: 20, offset: 20 },
  ])
  assert.equal(res.items.length, 21)
  assert.equal(res.items[0].providerPublicationId, '1000')
  assert.equal(res.items[0].caption, 'Tumblr post 0 https://blog.9cv9.com/tumblr-0/')
  assert.equal(res.items[0].url, 'https://9cv9recruitmentagency.tumblr.com/post/100')
  assert.equal(res.items[20].mediaType, 'photo')
  assert.deepEqual(res.items[20].mediaIds, ['https://64.media.tumblr.com/a.jpg'])
  assert.equal(res.coverage.platform, 'tumblr')
  assert.equal(res.coverage.pages, 2)
  assert.equal(res.coverage.paginationComplete, true)
  assert.equal(res.coverage.truncated, false)
})
