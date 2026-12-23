import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_PROVIDER_KEYS,
  PROVIDER_CAPABILITIES,
  effectiveScopesForAccount,
  evaluateAccountCapability,
  normalizeScopes,
  providerKeyForAccount,
  providerSummaryMatrix,
} from '../lib/analytics/providers'
import type { AnalyticsAccountLike } from '../lib/analytics/types'

function account(overrides: Partial<AnalyticsAccountLike> = {}): AnalyticsAccountLike {
  return {
    id: 'acc-1',
    userId: 'user-1',
    platform: 'LINKEDIN',
    accountType: 'PAGE',
    externalId: '123456',
    name: 'Example Page',
    pageId: 'urn:li:organization:123456',
    accessToken: 'token',
    refreshToken: 'refresh',
    tokenExpiry: new Date(Date.now() + 86_400_000),
    scopes: [],
    isActive: true,
    ...overrides,
  }
}

test('provider capability matrix covers all 12 requested providers', () => {
  assert.equal(ALL_PROVIDER_KEYS.length, 12)
  const matrix = providerSummaryMatrix()
  assert.equal(matrix.length, 12)
  const labels = matrix.map(item => item.label).join(' | ')
  for (const expected of ['LinkedIn Personal', 'LinkedIn Company Pages', 'Instagram', 'Facebook Pages', 'Threads', 'Pinterest', 'YouTube', 'TikTok', 'Bluesky', 'Telegram', 'X (Twitter)', 'Tumblr']) {
    assert.ok(labels.includes(expected), `matrix missing ${expected}`)
  }
  for (const key of ALL_PROVIDER_KEYS) {
    const cap = PROVIDER_CAPABILITIES[key]
    assert.equal(cap.verification, 'official_docs')
    assert.ok(cap.docs.length > 0, `${key} needs official docs links`)
    assert.ok(cap.capabilities.accountLevel.join(' ').length > 0)
    assert.ok(cap.retention.length > 0)
    assert.ok(cap.rateLimits.length > 0)
  }
  const facebook = PROVIDER_CAPABILITIES.FACEBOOK_PAGE
  assert.match(facebook.collector.note, /paused|disabled/i)
  assert.ok(facebook.blockers.some(blocker => /paused/i.test(blocker)))
  const x = PROVIDER_CAPABILITIES.TWITTER
  assert.match(x.costs, /\$0\.005/)
  assert.match(x.costs, /\$0\.010/)
  assert.equal(x.collector.status, 'paid_not_approved')
  assert.equal(PROVIDER_CAPABILITIES.PINTEREST.collector.status, 'implemented')
  assert.equal(PROVIDER_CAPABILITIES.PINTEREST.collector.id, 'pinterest')
  assert.equal(PROVIDER_CAPABILITIES.PINTEREST.blockers.length, 0)
  assert.equal(PROVIDER_CAPABILITIES.LINKEDIN_PAGE.collector.status, 'implemented')
})

test('provider keys distinguish LinkedIn personal vs Company Page and map all platforms', () => {
  assert.equal(providerKeyForAccount({ platform: 'LINKEDIN', accountType: 'PAGE' }), 'LINKEDIN_PAGE')
  assert.equal(providerKeyForAccount({ platform: 'LINKEDIN', accountType: 'PERSONAL' }), 'LINKEDIN_PERSONAL')
  assert.equal(providerKeyForAccount({ platform: 'FACEBOOK', accountType: 'PAGE' }), 'FACEBOOK_PAGE')
  assert.equal(providerKeyForAccount({ platform: 'YOUTUBE', accountType: 'CHANNEL' }), 'YOUTUBE')
  assert.equal(providerKeyForAccount({ platform: 'WORDPRESS', accountType: 'BLOG' }), null)
  assert.deepEqual(normalizeScopes('a,b c'), ['a', 'b', 'c'])
  assert.deepEqual(normalizeScopes(['x', '', 3, 'y']), ['x', 'y'])
})

test('LinkedIn Company Page collector is available with existing app scopes even when account.scopes is empty', () => {
  const evalResult = evaluateAccountCapability(account())
  assert.equal(evalResult.status, 'available')
  assert.equal(evalResult.providerKey, 'LINKEDIN_PAGE')
  assert.equal(evalResult.collectorId, 'linkedin-page')
  assert.equal(evalResult.scopeSource, 'inferred_app_scope')
  assert.deepEqual(evalResult.missingScopes, [])
  assert.ok(effectiveScopesForAccount('LINKEDIN_PAGE', account()).includes('rw_organization_admin'))
  assert.equal(PROVIDER_CAPABILITIES.LINKEDIN_PAGE.missingScopes.length, 0)

  const expired = evaluateAccountCapability(account({ tokenExpiry: new Date(Date.now() - 1000) }))
  assert.equal(expired.status, 'token_expired')
  const noUrn = evaluateAccountCapability(account({ pageId: null, externalId: 'not-a-urn' }))
  assert.equal(noUrn.status, 'missing_identifier')
  const inactive = evaluateAccountCapability(account({ isActive: false }))
  assert.equal(inactive.status, 'account_inactive')
  const noCreds = evaluateAccountCapability(account({ accessToken: '' }))
  assert.equal(noCreds.status, 'missing_credentials')
})

test('genuine blockers: missing scopes, paused Facebook, paid X; Pinterest is available when scoped', () => {
  const linkedInPersonal = evaluateAccountCapability(account({ accountType: 'PERSONAL', pageId: null, externalId: 'member-1' }))
  assert.equal(linkedInPersonal.status, 'missing_scope')
  assert.deepEqual(linkedInPersonal.missingScopes, ['r_member_postAnalytics'])

  const facebook = evaluateAccountCapability(account({
    platform: 'FACEBOOK', accountType: 'PAGE', externalId: 'fb-page', pageId: null,
    scopes: ['pages_read_engagement', 'read_insights', 'pages_show_list'],
  }))
  assert.equal(facebook.status, 'paused')
  assert.equal(facebook.code, 'facebook_integration_paused')
  assert.equal(facebook.collectorId, null)

  const instagram = evaluateAccountCapability(account({
    platform: 'INSTAGRAM', accountType: 'PERSONAL', externalId: 'ig-1', pageId: null,
  }))
  assert.equal(instagram.status, 'missing_scope')
  assert.deepEqual(instagram.missingScopes, ['instagram_manage_insights'])

  const threads = evaluateAccountCapability(account({
    platform: 'THREADS', accountType: 'PERSONAL', externalId: 'th-1', pageId: null,
    scopes: ['threads_basic', 'threads_content_publish'],
  }))
  assert.equal(threads.status, 'missing_scope')
  assert.deepEqual(threads.missingScopes, ['threads_manage_insights'])

  const youtube = evaluateAccountCapability(account({
    platform: 'YOUTUBE', accountType: 'CHANNEL', externalId: 'UC123', pageId: null,
    scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
  }))
  assert.equal(youtube.status, 'missing_scope')
  assert.deepEqual(youtube.missingScopes, ['https://www.googleapis.com/auth/yt-analytics.readonly'])

  const tiktok = evaluateAccountCapability(account({
    platform: 'TIKTOK', accountType: 'PERSONAL', externalId: 'tt-1', pageId: null,
    scopes: ['user.info.basic', 'user.info.profile', 'video.upload', 'video.publish'],
  }))
  assert.equal(tiktok.status, 'missing_scope')
  assert.deepEqual(tiktok.missingScopes, ['user.info.stats', 'video.list'])

  const twitter = evaluateAccountCapability(account({
    platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'x-1', pageId: null,
    scopes: ['tweet.read', 'users.read', 'offline.access'],
  }))
  assert.equal(twitter.status, 'paid_not_approved')
  assert.equal(twitter.collectorId, null)
  assert.match(twitter.reason, /paid/i)

  const pinterest = evaluateAccountCapability(account({
    platform: 'PINTEREST', accountType: 'BOARD', externalId: 'board-1', pageId: 'board-1',
    scopes: ['pins:read', 'boards:read', 'user_accounts:read'],
  }))
  assert.equal(pinterest.status, 'available')
  assert.equal(pinterest.collectorId, 'pinterest')

  const pinterestMissing = evaluateAccountCapability(account({
    platform: 'PINTEREST', accountType: 'BOARD', externalId: 'board-1', pageId: 'board-1',
    scopes: ['pins:read'],
  }))
  assert.equal(pinterestMissing.status, 'missing_scope')
  assert.deepEqual(pinterestMissing.missingScopes, ['boards:read', 'user_accounts:read'])

  const pinterestExpired = evaluateAccountCapability(account({
    platform: 'PINTEREST', accountType: 'BOARD', externalId: 'board-1', pageId: 'board-1',
    scopes: ['pins:read', 'boards:read', 'user_accounts:read'],
    tokenExpiry: new Date(Date.now() - 1000),
  }))
  assert.equal(pinterestExpired.status, 'token_expired')
})

test('free implemented providers evaluate correctly (Bluesky, Telegram, Tumblr)', () => {
  const bluesky = evaluateAccountCapability(account({
    platform: 'BLUESKY', accountType: 'PERSONAL', externalId: 'did:plc:test', pageId: null,
    accessToken: '', refreshToken: null, tokenExpiry: new Date(0),
  }))
  assert.equal(bluesky.status, 'available', 'public Bluesky endpoints need no OAuth token')
  assert.equal(bluesky.collectorId, 'bluesky')

  const telegram = evaluateAccountCapability(account({
    platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: '-100123', pageId: '-100123',
    accessToken: '12345:abcdefghijklmnopqrstuvwxyz', tokenExpiry: null,
  }))
  assert.equal(telegram.status, 'available')
  assert.equal(telegram.collectorId, 'telegram')

  const telegramMissing = evaluateAccountCapability(account({
    platform: 'TELEGRAM', accountType: 'CHANNEL', externalId: '-100123', pageId: null,
    accessToken: '', tokenExpiry: null,
  }))
  assert.equal(telegramMissing.status, 'missing_credentials')

  const tumblrNoConfig = evaluateAccountCapability(account({
    platform: 'TUMBLR', accountType: 'BLOG', externalId: 'example.tumblr.com', pageId: null,
    accessToken: 'token', refreshToken: 'secret',
  }), {})
  assert.equal(tumblrNoConfig.status, 'missing_configuration')

  const tumblr = evaluateAccountCapability(account({
    platform: 'TUMBLR', accountType: 'BLOG', externalId: 'example.tumblr.com', pageId: null,
    accessToken: 'token', refreshToken: 'secret',
  }), { TUMBLR_CONSUMER_KEY: 'key', TUMBLR_CONSUMER_SECRET: 'secret' })
  assert.equal(tumblr.status, 'available')
  assert.equal(tumblr.collectorId, 'tumblr')
})
