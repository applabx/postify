import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.PUBLISH_DRY_RUN = 'false'
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const BOT_TOKEN = '123456789:AAHtestTokenForUnitTestsOnly_123'
const CHAT_ID = '-1001234567890'
const TELEGRAM = 'https://api.telegram.org'

type Call = { method: string; data: any; url: string }

function axiosErr(status: number, data: unknown = {}) {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    response?: unknown
    isAxiosError?: boolean
  }
  err.response = { status, data, headers: {} }
  err.isAxiosError = true
  return err
}

function telegramAdapter(calls: Call[], handler: (method: string, data: any) => any) {
  return (async (config: any) => {
    const url = String(config.url)
    const method = url.split('/').pop() as string
    const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    calls.push({ method, data, url })
    const response = handler(method, data)
    if (response?.error) {
      const status = response.status ?? 400
      throw axiosErr(status, {
        ok: false,
        error_code: status,
        description: response.error,
        ...(response.retryAfter && { parameters: { retry_after: response.retryAfter } }),
      })
    }
    return { data: { ok: true, result: response.result }, status: 200, statusText: 'OK', headers: {}, config }
  }) as any
}

const bot = { id: 123456789, is_bot: true, username: 'postify_test_bot', first_name: 'Postify' }
const channel = { id: Number(CHAT_ID), type: 'channel', title: 'Postify Channel', username: 'postify_channel' }

// ─── Connection verification ────────────────────────────────────────────────

test('connect verifies the bot, the channel and the posting right without sending anything', async () => {
  const { http } = await import('../lib/oauth/http')
  const { inspectTelegramChannel } = await import('../lib/oauth/telegram')

  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = telegramAdapter(calls, method => {
    if (method === 'getMe') return { result: bot }
    if (method === 'getChat') return { result: channel }
    if (method === 'getChatMember') return { result: { status: 'administrator', can_post_messages: true } }
    throw new Error(`unexpected method ${method}`)
  })
  try {
    const connection = await inspectTelegramChannel(BOT_TOKEN, '@postify_channel')
    assert.deepEqual(calls.map(c => c.method), ['getMe', 'getChat', 'getChatMember'])
    assert.equal(connection.bot.username, 'postify_test_bot')
    assert.equal(connection.chat.id, CHAT_ID)
    assert.equal(connection.chat.username, 'postify_channel')
    assert.equal(calls[0].url, `${TELEGRAM}/bot${BOT_TOKEN}/getMe`)
    assert.equal(calls[2].data.user_id, bot.id)
    // The token is a credential: it must never appear in the returned facts.
    assert.ok(!JSON.stringify(connection).includes(BOT_TOKEN))
  } finally { http.defaults.adapter = original }
})

test('connect accepts channel links and numeric ids but rejects malformed input before any call', async () => {
  const { http } = await import('../lib/oauth/http')
  const { inspectTelegramChannel, normalizeTelegramChatRef } = await import('../lib/oauth/telegram')

  assert.equal(normalizeTelegramChatRef('https://t.me/postify_channel'), '@postify_channel')
  assert.equal(normalizeTelegramChatRef('t.me/postify_channel/'), '@postify_channel')
  assert.equal(normalizeTelegramChatRef('@postify_channel'), '@postify_channel')
  assert.equal(normalizeTelegramChatRef(CHAT_ID), CHAT_ID)
  assert.equal(normalizeTelegramChatRef('not a channel!'), null)

  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('must not be called') }) as any
  try {
    await assert.rejects(
      inspectTelegramChannel('not-a-token', '@postify_channel'),
      /does not look like a Telegram bot token/,
    )
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, 'not a channel!'), /@username/)
    assert.equal(calls, 0)
  } finally { http.defaults.adapter = original }
})

test('connect explains an invalid token, a missing channel and insufficient permissions', async () => {
  const { http } = await import('../lib/oauth/http')
  const { inspectTelegramChannel } = await import('../lib/oauth/telegram')
  const original = http.defaults.adapter
  try {
    http.defaults.adapter = telegramAdapter([], () => ({ status: 401, error: 'Unauthorized' }))
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, '@postify_channel'), /rejected the bot token/i)

    http.defaults.adapter = telegramAdapter([], method =>
      method === 'getMe' ? { result: bot } : { status: 400, error: 'Bad Request: chat not found' })
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, CHAT_ID), /could not find that channel/i)

    http.defaults.adapter = telegramAdapter([], method => {
      if (method === 'getMe') return { result: bot }
      if (method === 'getChat') return { result: channel }
      return { result: { status: 'member', can_post_messages: false } }
    })
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, CHAT_ID), /not a channel administrator/i)

    http.defaults.adapter = telegramAdapter([], method => {
      if (method === 'getMe') return { result: bot }
      if (method === 'getChat') return { result: channel }
      return { result: { status: 'administrator', can_post_messages: false } }
    })
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, CHAT_ID), /enable "Post Messages"/i)

    http.defaults.adapter = telegramAdapter([], method => {
      if (method === 'getMe') return { result: bot }
      return { result: { id: 1, type: 'group', title: 'Group' } }
    })
    await assert.rejects(inspectTelegramChannel(BOT_TOKEN, CHAT_ID), /Only Telegram channels/i)
  } finally { http.defaults.adapter = original }
})

// ─── Publishing ─────────────────────────────────────────────────────────────

async function fixture() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `telegram-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TELEGRAM', accountType: 'CHANNEL',
      externalId: CHAT_ID, name: 'Postify Channel', handle: '@postify_channel',
      accessToken: encryptSecret(BOT_TOKEN), pageId: CHAT_ID,
    },
  })
  return { prisma, user, account }
}

const mediaUrl = (user: string, kind: 'image' | 'video', name: string, bytes = 1200) =>
  `https://res.cloudinary.com/demo/${kind}/upload/v1/postify/${user}/${name}-${bytes}.${kind === 'video' ? 'mp4' : 'jpg'}`

test('Telegram text posts use sendMessage and persist the message id', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = telegramAdapter(calls, () => ({ result: { message_id: 42 } }))
  try {
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Hello from Postify https://example.test', status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(post.id, { mediaCloudName: 'demo' })
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(target.externalPostId, '42')
    assert.equal(calls[0].method, 'sendMessage')
    assert.equal(calls[0].data.chat_id, CHAT_ID)
    assert.equal(calls[0].data.text, 'Hello from Postify https://example.test')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Telegram single photo uses sendPhoto with the caption', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = telegramAdapter(calls, () => ({ result: { message_id: 43 } }))
  try {
    const url = mediaUrl(user.id, 'image', 'photo')
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Photo caption', mediaUrls: [url], mediaTypes: ['image'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(post.id, { mediaCloudName: 'demo' })
    const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
    assert.equal(target.status, 'SUCCESS', target.errorMessage ?? '')
    assert.equal(calls[0].method, 'sendPhoto')
    assert.equal(calls[0].data.photo, url)
    assert.equal(calls[0].data.caption, 'Photo caption')
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Telegram video uses sendVideo and multiple photos use sendMediaGroup', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = telegramAdapter(calls, method =>
    method === 'sendMediaGroup'
      ? { result: [{ message_id: 50 }, { message_id: 51 }] }
      : { result: { message_id: 44 } })
  try {
    const video = mediaUrl(user.id, 'video', 'clip')
    const videoPost = await prisma.post.create({
      data: {
        userId: user.id, text: 'Video caption', mediaUrls: [video], mediaTypes: ['video'], status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(videoPost.id, { mediaCloudName: 'demo' })
    const videoTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: videoPost.id } })
    assert.equal(videoTarget.status, 'SUCCESS', videoTarget.errorMessage ?? '')
    assert.equal(calls[0].method, 'sendVideo')
    assert.equal(calls[0].data.video, video)
    assert.equal(calls[0].data.caption, 'Video caption')
    assert.equal(videoTarget.externalPostId, '44')

    const album = [1, 2, 3].map(i => mediaUrl(user.id, 'image', `photo${i}`))
    const albumPost = await prisma.post.create({
      data: {
        userId: user.id, text: 'Album caption', mediaUrls: album, mediaTypes: ['image', 'image', 'image'],
        status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] },
      },
    })
    await publishPost(albumPost.id, { mediaCloudName: 'demo' })
    const albumTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: albumPost.id } })
    assert.equal(albumTarget.status, 'SUCCESS', albumTarget.errorMessage ?? '')
    assert.equal(albumTarget.externalPostId, '50')
    const group = calls.find(c => c.method === 'sendMediaGroup')
    assert.equal(group?.data.media.length, 3)
    assert.equal(group?.data.media[0].caption, 'Album caption')
    assert.ok(group?.data.media.slice(1).every((item: any) => !item.caption))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Telegram publishes alongside Facebook in one multi-destination post', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  const facebook = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'page-tg',
      name: 'Page', accessToken: encryptSecret('t'), pageToken: encryptSecret('p'), pageId: 'page-tg',
    },
  })
  const calls: Call[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = (async (config: any) => {
    const url = String(config.url)
    const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    calls.push({ method: url.split('/').pop() as string, data, url })
    const payload = url.includes('telegram.org')
      ? { ok: true, result: { message_id: 77 } }
      : { id: 'fb-1' }
    return { data: payload, status: 200, headers: {}, config }
  }) as any
  try {
    const post = await prisma.post.create({
      data: {
        userId: user.id, text: 'Shared text', status: 'PUBLISHING',
        targets: { create: [{ socialAccountId: account.id }, { socialAccountId: facebook.id }] },
      },
    })
    await publishPost(post.id)
    const targets = await prisma.postTarget.findMany({ where: { postId: post.id } })
    assert.equal(targets.filter(t => t.status === 'SUCCESS').length, 2, targets.map(t => t.errorMessage).join(' | '))
    assert.equal(calls.filter(c => c.url.includes('telegram.org')).length, 1)
    assert.equal(calls.filter(c => c.url.includes('facebook.com')).length, 1)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Telegram provider failures fail definitively, while network failures stay uncertain', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')

  const original = http.defaults.adapter
  try {
    http.defaults.adapter = telegramAdapter([], () => ({ status: 403, error: 'Forbidden: not enough rights to send text messages to the chat' }))
    const denied = await prisma.post.create({
      data: { userId: user.id, text: 'denied', status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] } },
    })
    await publishPost(denied.id)
    const deniedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: denied.id } })
    assert.equal(deniedTarget.status, 'FAILED')
    assert.match(String(deniedTarget.errorMessage), /administrator with the "Post Messages" permission/i)
    assert.ok(!String(deniedTarget.errorMessage).startsWith('[UNCERTAIN]'))

    http.defaults.adapter = telegramAdapter([], () => ({ status: 429, error: 'Too Many Requests: retry after 7', retryAfter: 7 }))
    const limited = await prisma.post.create({
      data: { userId: user.id, text: 'limited', status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] } },
    })
    await publishPost(limited.id)
    const limitedTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: limited.id } })
    assert.equal(limitedTarget.status, 'FAILED')
    assert.match(String(limitedTarget.errorMessage), /rate-limited this bot.*7 seconds/i)

    http.defaults.adapter = (async () => { throw new Error('socket hang up') }) as any
    const network = await prisma.post.create({
      data: { userId: user.id, text: 'network', status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] } },
    })
    await publishPost(network.id)
    const networkTarget = await prisma.postTarget.findFirstOrThrow({ where: { postId: network.id } })
    assert.equal(networkTarget.status, 'FAILED')
    assert.ok(String(networkTarget.errorMessage).startsWith('[UNCERTAIN]'), String(networkTarget.errorMessage))
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('Telegram validation blocks oversized media and captions before any provider call', { skip }, async () => {
  const { prisma, user, account } = await fixture()
  const { http } = await import('../lib/oauth/http')
  const { publishPost } = await import('../lib/publisher')
  let calls = 0
  const original = http.defaults.adapter
  http.defaults.adapter = (async () => { calls++; throw new Error('must not call Telegram') }) as any
  try {
    const oversizedVideo = mediaUrl(user.id, 'video', 'abcdef12-3456-7890-abcd-ef1234567890', 21_000_000)
    const cases = [
      { text: 'caption', mediaUrls: [oversizedVideo], mediaTypes: ['video'], expect: /20 MB/i },
      { text: 'a'.repeat(1025), mediaUrls: [mediaUrl(user.id, 'image', 'p')], mediaTypes: ['image'], expect: /1024 caption/i },
      { text: 'a'.repeat(4097), mediaUrls: [], mediaTypes: [], expect: /4096 characters/i },
      { text: 'x', mediaUrls: Array.from({ length: 11 }, (_, i) => mediaUrl(user.id, 'image', `p${i}`)), mediaTypes: Array(11).fill('image'), expect: /up to 10 images/i },
    ]
    for (const testCase of cases) {
      const post = await prisma.post.create({
        data: {
          userId: user.id, text: testCase.text, mediaUrls: testCase.mediaUrls, mediaTypes: testCase.mediaTypes,
          status: 'PUBLISHING', targets: { create: [{ socialAccountId: account.id }] },
        },
      })
      await publishPost(post.id, { mediaCloudName: 'demo' })
      const target = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } })
      assert.equal(target.status, 'FAILED', testCase.expect.source)
      assert.match(String(target.errorMessage), testCase.expect)
    }
    assert.equal(calls, 0)
  } finally {
    http.defaults.adapter = original
    await prisma.post.deleteMany({ where: { userId: user.id } })
    await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  }
})

test('connection health verifies Telegram identity and posting rights without leaking the token', async () => {
  const { http } = await import('../lib/oauth/http')
  const { baseHealth, probeIdentity } = await import('../lib/connection-health')
  const { encryptSecret } = await import('../lib/secrets')

  const account = {
    id: 'tg-1', platform: 'TELEGRAM', accountType: 'CHANNEL', name: 'Postify Channel',
    externalId: CHAT_ID, accessToken: encryptSecret(BOT_TOKEN), isActive: true, tokenExpiry: null,
  }
  assert.equal(baseHealth(account).publishingCapability, 'implemented')

  const original = http.defaults.adapter
  try {
    http.defaults.adapter = telegramAdapter([], method => {
      if (method === 'getMe') return { result: bot }
      if (method === 'getChat') return { result: channel }
      return { result: { status: 'administrator', can_post_messages: true } }
    })
    const healthy = await probeIdentity(account)
    assert.equal(healthy.identity, 'confirmed')
    assert.equal(healthy.identityDetail, '@postify_test_bot')
    assert.ok(!JSON.stringify(healthy).includes(BOT_TOKEN))

    http.defaults.adapter = telegramAdapter([], method => {
      if (method === 'getMe') return { result: bot }
      if (method === 'getChat') return { result: channel }
      return { result: { status: 'member' } }
    })
    const noRights = await probeIdentity(account)
    assert.equal(noRights.identity, 'failed')
    assert.match(String(noRights.error), /not a channel administrator/i)
    assert.equal(noRights.reconnectRequired, false)

    http.defaults.adapter = telegramAdapter([], () => ({ status: 401, error: 'Unauthorized' }))
    const rejected = await probeIdentity(account)
    assert.equal(rejected.identity, 'failed')
    assert.equal(rejected.reconnectRequired, true)
  } finally { http.defaults.adapter = original }
})
