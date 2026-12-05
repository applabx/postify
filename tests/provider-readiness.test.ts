import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SocialAccount } from '@prisma/client'
import { http } from '../lib/oauth/http'
import { encryptSecret } from '../lib/secrets'
import { getFacebookPages, getMetaEffectiveExpiry, getMetaTokenInfo } from '../lib/oauth/meta'
import { inspectProviderAccount, verifiedMetaPublishingScopes } from '../lib/provider-readiness'
import { sanitizeForLog } from '../lib/safe-error'
import { classifyRetryable } from '../lib/publishing-outcome'

test('Meta discovery paginates at the fixed endpoint and records verified Page tasks', async () => {
  const calls: string[] = []
  const original = http.defaults.adapter
  http.defaults.adapter = async config => {
    assert.equal(config.method, 'get')
    assert.match(String(config.url), /^https:\/\/graph\.facebook\.com\/v[0-9.]+\/me\/accounts$/)
    assert.equal(config.maxRedirects, 0)
    calls.push(config.params.after ?? 'first')
    const data = config.params.after
      ? { data: [{ id: '102', name: 'Instagram Page', tasks: ['CREATE_CONTENT'], access_token: 'fixture', instagram_business_account: { id: '1002', username: 'fixture_ig' } }] }
      : { data: [{ id: '101', name: 'Page', tasks: ['ANALYZE'] }], paging: { next: 'https://example.test/ignored', cursors: { after: 'opaque' } } }
    return { data, status: 200, statusText: 'OK', headers: {}, config }
  }
  try {
    const pages = await getFacebookPages('fixture')
    assert.deepEqual(calls, ['first', 'opaque'])
    assert.equal(pages[0].canPublish, false)
    assert.equal(pages[0].pageAccessAvailable, false)
    assert.equal(pages[1].canPublish, true)
    assert.equal(pages[1].instagramUsername, 'fixture_ig')
  } finally { http.defaults.adapter = original }
})

test('Meta token metadata omits provider tokens and accounts for data access expiry', async () => {
  const original = http.defaults.adapter
  http.defaults.adapter = async config => ({
    data: { data: { is_valid: true, profile_id: '100', expires_at: 0, data_access_expires_at: 1_800_000_000, access_token: 'fixture-secret' } },
    status: 200, statusText: 'OK', headers: {}, config,
  })
  try {
    const metadata = await getMetaTokenInfo('fixture', { appId: 'fixture-id', appSecret: 'fixture-key' })
    assert.equal(getMetaEffectiveExpiry(metadata)?.getTime(), 1_800_000_000_000)
    assert.equal('access_token' in metadata, false)
    assert.equal(getMetaEffectiveExpiry({ is_valid: true, expires_at: 0 }), null)
    assert.doesNotMatch(sanitizeForLog('Bearer fixture-id|fixture-key ?input_token=fixture-token'), /fixture/)
  } finally { http.defaults.adapter = original }
})

test('LinkedIn readiness checks identity with a read-only request and labels publishing unverified', async () => {
  const original = http.defaults.adapter
  http.defaults.adapter = async config => {
    assert.equal(config.method, 'get')
    assert.equal(config.url, 'https://api.linkedin.com/v2/userinfo')
    assert.equal(config.maxRedirects, 0)
    return { data: { sub: 'person-1' }, status: 200, statusText: 'OK', headers: {}, config }
  }
  try {
    const account = { platform: 'LINKEDIN', accessToken: encryptSecret('fixture-token'), externalId: 'person-1' } as SocialAccount
    const result = await inspectProviderAccount(account)
    assert.equal(result.identityMatches, true)
    assert.equal(result.publishAccess, 'unverified')
    assert.doesNotMatch(JSON.stringify(result), /fixture-token/)
  } finally { http.defaults.adapter = original }
})

test('Telegram readiness verifies the token, channel and posting right', async () => {
  const original = http.defaults.adapter
  const account = {
    platform: 'TELEGRAM',
    accessToken: encryptSecret('123456789:AAHtestTokenForUnitTestsOnly_123'),
    externalId: '-1001234567890',
  } as SocialAccount
  const calls: string[] = []
  http.defaults.adapter = async config => {
    const method = String(config.url).split('/').pop() as string
    calls.push(method)
    const result = method === 'getMe'
      ? { id: 123456789, is_bot: true, username: 'postify_test_bot' }
      : method === 'getChat'
        ? { id: -1001234567890, type: 'channel', title: 'Postify Channel', username: 'postify_channel' }
        : { status: 'administrator', can_post_messages: true }
    return { data: { ok: true, result }, status: 200, statusText: 'OK', headers: {}, config }
  }
  try {
    const result = await inspectProviderAccount(account)
    assert.deepEqual(calls, ['getMe', 'getChat', 'getChatMember'])
    assert.equal(result.tokenAccepted, true)
    assert.equal(result.identityMatches, true)
    assert.equal(result.publishAccess, 'verified')
    assert.doesNotMatch(JSON.stringify(result), /AAHtestToken/)
  } finally { http.defaults.adapter = original }
})

test('retry waits for reconnect after an observed invalid grant', () => {
  const failure = { id: 'target', status: 'FAILED', dispatchAttemptId: 'known', errorMessage: '[REAUTH_REQUIRED] Reconnect' }
  const lastOutcomeAt = new Date('2026-12-03T10:00:00Z')
  assert.deepEqual(classifyRetryable([{ ...failure, socialAccount: { isActive: true, updatedAt: '2026-12-03T09:00:00Z' } }], lastOutcomeAt).inactive, ['target'])
  assert.deepEqual(classifyRetryable([{ ...failure, socialAccount: { isActive: true, updatedAt: '2026-12-03T11:00:00Z' } }], lastOutcomeAt).retryable, ['target'])
})

test('Meta granular permissions can name the linked Instagram account or its Page', () => {
  const grants = {
    is_valid: true,
    scopes: ['instagram_content_publish', 'pages_manage_posts', 'pages_show_list'],
    granular_scopes: [
      { scope: 'instagram_content_publish', target_ids: ['unrelated'] },
      { scope: 'instagram_content_publish', target_ids: ['instagram-account'] },
      { scope: 'pages_manage_posts', target_ids: ['unrelated'] },
    ],
  }
  assert.deepEqual(verifiedMetaPublishingScopes(grants, ['page', 'instagram-account']), [
    'pages_show_list', 'instagram_content_publish',
  ])
})
