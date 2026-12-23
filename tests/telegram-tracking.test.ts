import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

import {
  evaluateTelegramTrackingHealth,
  extractHttpUrlsFromText,
  generateTelegramWebhookSecret,
  handleInternalTelegramTracking,
  handleTelegramWebhook,
  normalizeTelegramMessage,
  parseTelegramUpdate,
  resolveTelegramWebhookUrl,
  telegramWebhookSecretHash,
} from '../lib/telegram-tracking'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect().catch(() => {})
})

const SERVICE_SECRET = 'telegram-tracking-test-secret-not-for-production'
const AUTH = `Bearer ${SERVICE_SECRET}`
const BOT_TOKEN = '123456789:AAHtestTokenForUnitTestsOnly_123'
const CHAT_ID = '-1005740077743'

type Call = { method: string; data: any; url: string }

function telegramAdapter(calls: Call[], handler: (method: string, data: any) => any) {
  return (async (config: any) => {
    const url = String(config.url)
    const method = url.split('/').pop() as string
    const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    calls.push({ method, data, url })
    const response = handler(method, data)
    if (response?.error) {
      const status = response.status ?? 400
      const err = new Error(`Request failed with status code ${status}`) as Error & { response?: unknown; isAxiosError?: boolean }
      err.response = {
        status,
        headers: {},
        data: { ok: false, error_code: status, description: response.error },
      }
      err.isAxiosError = true
      throw err
    }
    return { data: { ok: true, result: response.result }, status: 200, statusText: 'OK', headers: {}, config }
  }) as any
}

// ─── Pure parsing / health logic ────────────────────────────────────────────

test('Telegram message normalisation extracts text, media, entities and service messages', () => {
  const textPost = normalizeTelegramMessage({
    message_id: 42,
    date: 1798048652,
    edit_date: 1798048752,
    chat: { id: Number(CHAT_ID), type: 'channel' },
    text: 'Read more https://blog.9cv9.com/a/?utm_source=telegram',
    entities: [{ type: 'text_link', url: 'https://blog.9cv9.com/hidden-target/' }],
    media_group_id: 'grp-1',
    author_signature: '9cv9',
  })
  assert.equal(textPost.providerChatId, CHAT_ID)
  assert.equal(textPost.providerMessageId, '42')
  assert.equal(textPost.postedAt?.toISOString(), '2026-12-23T17:57:32.000Z')
  assert.equal(textPost.editedAt?.toISOString(), '2026-12-23T17:59:12.000Z')
  assert.equal(textPost.isServiceMessage, false)
  assert.ok(textPost.linkUrls.includes('https://blog.9cv9.com/a/?utm_source=telegram'))
  assert.ok(textPost.linkUrls.includes('https://blog.9cv9.com/hidden-target/'))
  assert.equal(textPost.mediaGroupId, 'grp-1')

  const photoPost = normalizeTelegramMessage({
    message_id: 43,
    date: 1798048700,
    chat: { id: Number(CHAT_ID), type: 'channel' },
    caption: 'Photo caption https://blog.9cv9.com/photo/',
    photo: [{ file_id: 'small' }, { file_id: 'large' }],
    caption_entities: [{ type: 'url' }],
  })
  assert.equal(photoPost.caption, 'Photo caption https://blog.9cv9.com/photo/')
  assert.deepEqual(photoPost.mediaIds, ['large'])
  assert.equal(photoPost.mediaType, 'photo')
  assert.equal(photoPost.isServiceMessage, false)

  const service = normalizeTelegramMessage({
    message_id: 44,
    date: 1798048700,
    chat: { id: Number(CHAT_ID), type: 'channel' },
    new_chat_title: '9cv9 Official',
  })
  assert.equal(service.isServiceMessage, true)
  assert.equal(service.caption, null)

  assert.deepEqual(extractHttpUrlsFromText('x https://blog.9cv9.com/a. and http://bad'), ['https://blog.9cv9.com/a', 'http://bad'])
})

test('Telegram update parser accepts channel posts/edits and rejects malformed payloads', () => {
  const post = parseTelegramUpdate({ update_id: 101, channel_post: { message_id: 1 } })
  assert.equal(post?.updateId, BigInt(101))
  assert.equal(post?.updateType, 'channel_post')
  const edit = parseTelegramUpdate({ update_id: 102, edited_channel_post: { message_id: 1 } })
  assert.equal(edit?.updateType, 'edited_channel_post')
  const other = parseTelegramUpdate({ update_id: 103, message: { text: 'private' } })
  assert.equal(other?.updateType, 'other')
  assert.equal(parseTelegramUpdate({ update_id: -1, channel_post: {} }), null)
  assert.equal(parseTelegramUpdate({ update_id: '101', channel_post: {} }), null)
  assert.equal(parseTelegramUpdate(null), null)
})

test('Telegram tracking health evaluates webhook health, baseline, pending updates and missed update ids', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const activated = new Date(now - 3600_000)
  const baseInfo = {
    url: 'https://postify.test/api/oauth/telegram/webhook',
    allowed_updates: ['channel_post', 'edited_channel_post'],
    pending_update_count: 0,
  }
  const healthy = evaluateTelegramTrackingHealth({
    trackingStartedAt: activated,
    baselineComplete: true,
    expectedWebhookUrl: baseInfo.url,
    allowedUpdates: ['channel_post', 'edited_channel_post'],
    info: baseInfo,
    firstUpdateId: BigInt(101),
    lastUpdateId: BigInt(103),
    receiptRangeCount: 3,
    lastUpdateReceivedAt: new Date(now - 10_000),
    nowMs: now,
  })
  assert.equal(healthy.reliable, true)
  assert.deepEqual(healthy.issues, [])

  const pending = evaluateTelegramTrackingHealth({
    trackingStartedAt: activated,
    baselineComplete: true,
    expectedWebhookUrl: baseInfo.url,
    allowedUpdates: ['channel_post', 'edited_channel_post'],
    info: { ...baseInfo, pending_update_count: 2, last_error_date: Math.floor(now / 1000) - 5, last_error_message: 'timeout' },
    firstUpdateId: BigInt(101),
    lastUpdateId: BigInt(103),
    receiptRangeCount: 3,
    lastUpdateReceivedAt: new Date(now - 10_000),
    nowMs: now,
  })
  assert.equal(pending.reliable, false)
  assert.ok(pending.issues.includes('webhook_pending_updates:2'))
  assert.ok(pending.issues.includes('webhook_delivery_failing'))

  const mismatch = evaluateTelegramTrackingHealth({
    trackingStartedAt: activated,
    baselineComplete: false,
    expectedWebhookUrl: baseInfo.url,
    allowedUpdates: ['channel_post', 'edited_channel_post'],
    info: { ...baseInfo, url: 'https://other.test/hook', allowed_updates: ['channel_post'] },
    firstUpdateId: BigInt(101),
    lastUpdateId: BigInt(103),
    receiptRangeCount: 3,
    lastUpdateReceivedAt: new Date(now - 10_000),
    nowMs: now,
  })
  assert.ok(mismatch.issues.includes('webhook_url_mismatch'))
  assert.ok(mismatch.issues.includes('webhook_allowed_updates_incomplete'))
  assert.ok(mismatch.issues.includes('pre_tracking_baseline_not_confirmed'))
  assert.equal(mismatch.reliable, false)

  const missing = evaluateTelegramTrackingHealth({
    trackingStartedAt: activated,
    baselineComplete: true,
    expectedWebhookUrl: baseInfo.url,
    allowedUpdates: ['channel_post', 'edited_channel_post'],
    info: baseInfo,
    firstUpdateId: BigInt(101),
    lastUpdateId: BigInt(105),
    receiptRangeCount: 3,
    lastUpdateReceivedAt: new Date(now - 300_000),
    nowMs: now,
  })
  assert.equal(missing.missingReceiptCount, 2)
  assert.ok(missing.issues.includes('missed_updates_suspected:2'))
  const grace = evaluateTelegramTrackingHealth({
    trackingStartedAt: activated,
    baselineComplete: true,
    expectedWebhookUrl: baseInfo.url,
    allowedUpdates: ['channel_post', 'edited_channel_post'],
    info: baseInfo,
    firstUpdateId: BigInt(101),
    lastUpdateId: BigInt(105),
    receiptRangeCount: 3,
    lastUpdateReceivedAt: new Date(now - 10_000),
    nowMs: now,
  })
  assert.equal(grace.missedUpdatesPendingGrace, true)
  assert.equal(grace.issues.includes('missed_updates_suspected:2'), false)
})

test('Telegram webhook URL resolution requires a public HTTPS origin and supports an explicit override', () => {
  assert.equal(resolveTelegramWebhookUrl({ NEXT_PUBLIC_APP_URL: 'https://postify.applabx.com' }), 'https://postify.applabx.com/api/oauth/telegram/webhook')
  assert.equal(resolveTelegramWebhookUrl({ TELEGRAM_WEBHOOK_URL: 'https://hooks.example.test/tg' }), 'https://hooks.example.test/tg')
  assert.throws(() => resolveTelegramWebhookUrl({ NEXT_PUBLIC_APP_URL: 'http://postify.test' }), /not_https/)
  assert.throws(() => resolveTelegramWebhookUrl({}), /not_configured/)
  const secret = generateTelegramWebhookSecret()
  assert.match(secret, /^[a-f0-9]{48}$/)
  assert.equal(telegramWebhookSecretHash(secret), createHash('sha256').update(secret).digest('hex'))
})

test('internal Telegram tracking handler rejects missing auth and invalid payloads before provider calls', async () => {
  const env = {
    POSTIFY_INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': {
        ownerEmail: 'owner@9cv9.test',
        platforms: ['telegram'],
        accounts: [{ postifyAccountId: 'acc_tg', providerAccountId: CHAT_ID }],
        articleHosts: ['blog.9cv9.com'],
        mediaHosts: ['blog.9cv9.com'],
      },
    }),
    NEXT_PUBLIC_APP_URL: 'https://postify.test',
  }
  const noAuth = await handleInternalTelegramTracking({ action: 'status', brandId: '9cv9', postifyAccountId: 'acc_tg', providerAccountId: CHAT_ID }, null, { env })
  assert.equal(noAuth.status, 401)
  const bad = await handleInternalTelegramTracking({ action: 'nope' }, AUTH, { env })
  assert.equal(bad.status, 400)
  const mismatch = await handleInternalTelegramTracking(
    { action: 'status', brandId: '9cv9', postifyAccountId: 'acc_tg', providerAccountId: '-100999' },
    AUTH,
    { env, findOwnerByEmail: async () => ({ id: 'user_1' }), findAccountById: async () => null },
  )
  assert.equal(mismatch.status, 403)
  assert.equal(mismatch.body.error, 'destination_not_authorized')
})

// ─── DB-backed integration tests (mocked Telegram HTTP) ─────────────────────

async function fixtureAccount() {
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const user = await prisma.user.create({ data: { email: `telegram-tracking-${suffix}@test.invalid` } })
  const account = await prisma.socialAccount.create({
    data: {
      userId: user.id, platform: 'TELEGRAM', accountType: 'CHANNEL',
      externalId: CHAT_ID, name: '9cv9 Official', handle: '@ninecvnineofficial',
      accessToken: encryptSecret(BOT_TOKEN), pageId: CHAT_ID,
    },
  })
  const env = {
    POSTIFY_INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
    POSTIFY_INTERNAL_BRANDS: JSON.stringify({
      '9cv9': {
        ownerEmail: user.email,
        platforms: ['telegram'],
        accounts: [{ postifyAccountId: account.id, providerAccountId: CHAT_ID, openclawAccountId: 'telegram-9cv9-official' }],
        articleHosts: ['blog.9cv9.com'],
        mediaHosts: ['blog.9cv9.com'],
      },
    }),
    NEXT_PUBLIC_APP_URL: 'https://postify.test',
  }
  const cleanup = async () => {
    await prisma.post.deleteMany({ where: { userId: user.id } }).catch(() => null)
    await prisma.telegramBotTracker.deleteMany({ where: { providerBotId: '123456789' } }).catch(() => null)
    await prisma.socialAccount.delete({ where: { id: account.id } }).catch(() => null)
    await prisma.user.delete({ where: { id: user.id } }).catch(() => null)
  }
  return { prisma, user, account, env, cleanup }
}

test('Telegram webhook enable, ingest, edit, dedupe, health and history coverage work end to end', { skip }, async () => {
  const { prisma, user, account, env, cleanup } = await fixtureAccount()
  const { http } = await import('../lib/oauth/http')
  const { handleInternalHistory } = await import('../lib/internal-history')
  const original = http.defaults.adapter
  let webhookSecret = ''
  let webhookInfo: any = {
    url: 'https://postify.test/api/oauth/telegram/webhook',
    allowed_updates: ['channel_post', 'edited_channel_post'],
    pending_update_count: 0,
  }
  const calls: Call[] = []
  http.defaults.adapter = telegramAdapter(calls, (method, data) => {
    if (method === 'getMe') return { result: { id: 123456789, is_bot: true, username: 'ninecvnine_bot' } }
    if (method === 'setWebhook') {
      webhookSecret = data.secret_token
      assert.equal(data.url, 'https://postify.test/api/oauth/telegram/webhook')
      assert.deepEqual(data.allowed_updates, ['channel_post', 'edited_channel_post'])
      assert.equal(data.drop_pending_updates, false)
      return { result: true }
    }
    if (method === 'getWebhookInfo') return { result: webhookInfo }
    throw new Error(`unexpected Telegram method ${method}`)
  })
  try {
    const enabled = await handleInternalTelegramTracking(
      { action: 'enable', brandId: '9cv9', postifyAccountId: account.id, providerAccountId: CHAT_ID },
      AUTH,
      { env, now: () => Date.parse('2026-12-24T01:00:00Z') },
    )
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body))
    assert.equal(enabled.body.trackingConfigured, true)
    assert.equal((enabled.body.coverage as any).baselineComplete, false)
    assert.equal((enabled.body.coverage as any).trackingReliable, false)
    assert.ok((enabled.body.coverage as any).reliabilityIssues.includes('pre_tracking_baseline_not_confirmed'))
    assert.equal(webhookSecret.length, 48)
    assert.equal(JSON.stringify(enabled.body).includes(webhookSecret), false)
    assert.equal(JSON.stringify(enabled.body).includes(BOT_TOKEN), false)

    // Seed Postify's own verified publication (the first Telegram canary).
    const canaryPost = await prisma.post.create({
      data: {
        userId: user.id,
        text: 'Insight engines canary https://blog.9cv9.com/top-10-best-insight-engines-software-for-2027/',
        mediaUrls: [],
        mediaTypes: [],
        status: 'PUBLISHED',
        publishedAt: new Date('2026-12-23T17:57:36.000Z'),
      },
    })
    await prisma.postTarget.create({
      data: {
        postId: canaryPost.id,
        socialAccountId: account.id,
        status: 'SUCCESS',
        externalPostId: '3',
        externalUrl: 'https://t.me/ninecvnineofficial/3',
        publishedAt: new Date('2026-12-23T17:57:36.000Z'),
      },
    })

    const baseline = await handleInternalTelegramTracking(
      {
        action: 'confirm-baseline', brandId: '9cv9', postifyAccountId: account.id, providerAccountId: CHAT_ID,
        baselineConfirmed: true, baselineNote: 'Owner confirmed the channel had only the known Postify publication before tracking.',
      },
      AUTH,
      { env, now: () => Date.parse('2026-12-24T01:01:00Z') },
    )
    assert.equal(baseline.status, 200, JSON.stringify(baseline.body))
    assert.equal((baseline.body.coverage as any).baselineComplete, true)
    assert.equal((baseline.body.coverage as any).trackingReliable, true)
    assert.deepEqual((baseline.body.coverage as any).reliabilityIssues, [])

    // Wrong secret is rejected; malformed body is rejected.
    const wrongSecret = await handleTelegramWebhook({ update_id: 1, channel_post: { message_id: 1 } }, 'wrong-secret')
    assert.equal(wrongSecret.status, 401)
    const malformed = await handleTelegramWebhook({ bad: true }, webhookSecret)
    assert.equal(malformed.status, 400)

    const postUpdate = {
      update_id: 201,
      channel_post: {
        message_id: 42,
        date: 1798060000,
        chat: { id: Number(CHAT_ID), type: 'channel', title: '9cv9 Official', username: 'ninecvnineofficial' },
        text: 'Human team post https://blog.9cv9.com/human-post/\n#9cv9',
        entities: [{ type: 'text_link', url: 'https://blog.9cv9.com/human-post/?utm_source=telegram' }],
      },
    }
    const first = await handleTelegramWebhook(postUpdate, webhookSecret)
    assert.equal(first.status, 200)
    assert.equal(first.body.outcome, 'post_ingested')
    const replay = await handleTelegramWebhook(postUpdate, webhookSecret)
    assert.equal(replay.status, 200)
    assert.equal(replay.body.duplicate, true)
    assert.equal(await prisma.telegramChannelPost.count({ where: { providerMessageId: '42' } }), 1)

    const editUpdate = {
      update_id: 202,
      edited_channel_post: {
        message_id: 42,
        date: 1798060000,
        edit_date: 1798060300,
        chat: { id: Number(CHAT_ID), type: 'channel', title: '9cv9 Official', username: 'ninecvnineofficial' },
        caption: 'Human team edited post https://blog.9cv9.com/edited-post/\n#9cv9',
        photo: [{ file_id: 'photo-small' }, { file_id: 'photo-large' }],
      },
    }
    const edited = await handleTelegramWebhook(editUpdate, webhookSecret)
    assert.equal(edited.status, 200)
    assert.equal(edited.body.outcome, 'edited_post_ingested')
    const storedPost = await prisma.telegramChannelPost.findFirstOrThrow({ where: { providerMessageId: '42' } })
    assert.equal(storedPost.caption, 'Human team edited post https://blog.9cv9.com/edited-post/\n#9cv9')
    assert.deepEqual(storedPost.mediaIds, ['photo-large'])
    assert.equal(storedPost.mediaType, 'photo')
    assert.equal(storedPost.updateCount, 2)

    // Service message and unmatched chat are tracked for checkpoint continuity
    // but excluded from publication history.
    const service = await handleTelegramWebhook({
      update_id: 203,
      channel_post: {
        message_id: 43, date: 1798060400, chat: { id: Number(CHAT_ID), type: 'channel' }, new_chat_title: '9cv9 Official',
      },
    }, webhookSecret)
    assert.equal(service.status, 200)
    const unmatched = await handleTelegramWebhook({
      update_id: 204,
      channel_post: {
        message_id: 1, date: 1798060500, chat: { id: -100999, type: 'channel' }, text: 'Other channel',
      },
    }, webhookSecret)
    assert.equal(unmatched.status, 200)
    assert.equal(unmatched.body.outcome, 'ignored_unmatched_chat')

    const tracker = await prisma.telegramBotTracker.findUniqueOrThrow({ where: { providerBotId: '123456789' } })
    assert.equal(tracker.firstUpdateId, BigInt(201))
    assert.equal(tracker.lastUpdateId, BigInt(204))

    // History endpoint exposes Postify's seeded publication + webhook post/edit
    // and reports prospective coverage metadata.
    const history = await handleInternalHistory(
      { brandId: '9cv9', platform: 'telegram', postifyAccountId: account.id, providerAccountId: CHAT_ID },
      AUTH,
      { env, now: () => Date.parse('2026-12-24T01:02:00Z') },
    )
    assert.equal(history.status, 200, JSON.stringify(history.body))
    const items = history.body.items as any[]
    assert.deepEqual(items.map(item => item.providerPublicationId), ['42', '3'])
    assert.equal(items[0].caption, 'Human team edited post https://blog.9cv9.com/edited-post/\n#9cv9')
    assert.ok(items[0].links.includes('https://blog.9cv9.com/edited-post/'))
    assert.equal(items[0].links.includes('https://blog.9cv9.com/human-post/?utm_source=telegram'), false)
    assert.equal(items[0].url, 'https://t.me/ninecvnineofficial/42')
    assert.equal(items[1].url, 'https://t.me/ninecvnineofficial/3')
    const coverage = history.body.coverage as any
    assert.equal(coverage.prospectiveTracking, true)
    assert.equal(coverage.trackingReliable, true)
    assert.equal(coverage.baselineComplete, true)
    assert.equal(coverage.prospectivePostCount, 1)
    assert.equal(coverage.seededPostifyPublications, 1)
    assert.equal(coverage.permissionsStatus, 'read_ok')
    assert.equal(JSON.stringify(history.body).includes(BOT_TOKEN), false)

    // Webhook degradation is detected and makes coverage unreliable for dedup.
    webhookInfo = { ...webhookInfo, pending_update_count: 3 }
    const degraded = await handleInternalHistory(
      { brandId: '9cv9', platform: 'telegram', postifyAccountId: account.id, providerAccountId: CHAT_ID },
      AUTH,
      { env, now: () => Date.parse('2026-12-24T01:03:00Z') },
    )
    assert.equal(degraded.status, 200)
    const degradedCov = degraded.body.coverage as any
    assert.equal(degradedCov.trackingReliable, false)
    assert.ok(degradedCov.reliabilityIssues.includes('webhook_pending_updates:3'))
    const healthStatus = await prisma.telegramBotTracker.findUniqueOrThrow({ where: { providerBotId: '123456789' } })
    assert.equal(healthStatus.healthStatus, 'degraded')
    assert.equal(healthStatus.pendingUpdateCount, 3)
  } finally {
    http.defaults.adapter = original
    await cleanup()
  }
})
