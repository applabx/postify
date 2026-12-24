import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDeterministicUtmContent,
  canonicalArticleKey,
  canonicalArticleUrl,
  DEFAULT_UTM_CONFIG,
  extractUtmParams,
  hasUtmParams,
  isSameCanonicalArticle,
  parseDeterministicUtmContent,
  previewUtm,
  resolveUtmConfig,
  stripUtmParams,
  tagUrlWithUtm,
  UtmError,
} from '../lib/analytics/utm'

test('UTM tagging preserves canonical URL, existing query params and fragments and avoids duplicate UTM parameters', () => {
  const original = 'https://Example.com/articles/launch/?ref=homepage&tag=alpha&utm_source=old&utm_source=older&utm_campaign=legacy#section-2'
  const result = tagUrlWithUtm(original, {
    source: 'linkedin',
    medium: 'organic_social',
    campaign: 'launch 2026',
    content: 'pf.li.abc123.def45678',
    term: 'hiring',
  })
  assert.equal(result.originalUrl, original)
  assert.equal(result.fragment, '#section-2')
  assert.equal(result.preservedQueryParamCount, 2)
  assert.equal(result.existingUtmRemoved.length, 3)
  const tagged = new URL(result.taggedUrl)
  assert.equal(tagged.hash, '#section-2')
  assert.equal(tagged.searchParams.get('ref'), 'homepage')
  assert.equal(tagged.searchParams.get('tag'), 'alpha')
  assert.equal(tagged.searchParams.getAll('utm_source').length, 1)
  assert.equal(tagged.searchParams.get('utm_source'), 'linkedin')
  assert.equal(tagged.searchParams.get('utm_medium'), 'organic_social')
  assert.equal(tagged.searchParams.get('utm_campaign'), 'launch-2026')
  assert.equal(tagged.searchParams.get('utm_content'), 'pf.li.abc123.def45678')
  assert.equal(tagged.searchParams.get('utm_term'), 'hiring')
  const extracted = extractUtmParams(result.taggedUrl)
  assert.equal(extracted.utm_source.length, 1)
  assert.equal(extracted.utm_campaign.length, 1)
  // Original/canonical URL keeps non-UTM params and fragment, removes all UTMs.
  assert.equal(result.canonicalUrl, 'https://example.com/articles/launch/?ref=homepage&tag=alpha#section-2')
  assert.equal(canonicalArticleUrl(original), result.canonicalUrl)
  assert.equal(hasUtmParams(result.taggedUrl), true)
  assert.equal(hasUtmParams(result.canonicalUrl), false)
  assert.equal(stripUtmParams(original), result.canonicalUrl)
})

test('UTM preview is deterministic per platform/account/content and disabled by default', () => {
  assert.equal(DEFAULT_UTM_CONFIG.enabled, false)
  const base = {
    url: 'https://blog.example.com/post?id=7#top',
    brandKey: 'acme',
    platform: 'LINKEDIN',
    accountId: 'acct_123',
    contentRef: 'post_456',
    config: {},
  }
  const first = previewUtm(base)
  const second = previewUtm(base)
  assert.deepEqual(first, second)
  assert.equal(first.autoInsertionEnabled, false)
  assert.ok(first.warnings.some(warning => warning.includes('disabled')))
  assert.equal(first.params.source, 'linkedin')
  assert.equal(first.params.medium, 'organic_social')
  assert.equal(first.params.campaign, 'acme')
  assert.ok(first.params.content?.startsWith('pf.li.'))
  assert.equal(first.deterministic.contentToken, first.params.content)
  assert.equal(first.canonicalUrl, 'https://blog.example.com/post?id=7#top')
  assert.equal(new URL(first.taggedUrl).hash, '#top')
  const parsed = parseDeterministicUtmContent(first.params.content as string)
  assert.ok(parsed)
  assert.equal(parsed.platformCode, 'li')
  const paid = previewUtm({ ...base, platform: 'TWITTER', paid: true, campaign: 'Q1 Paid', config: { mediumPaid: 'paid_social', enabled: true } })
  assert.equal(paid.params.source, 'x')
  assert.equal(paid.params.medium, 'paid_social')
  assert.equal(paid.params.campaign, 'q1-paid')
  assert.equal(paid.autoInsertionEnabled, true)
  assert.notEqual(paid.params.content, first.params.content, 'platform/account/content identity changes token')
  const otherAccount = previewUtm({ ...base, accountId: 'acct_999' })
  assert.notEqual(otherAccount.params.content, first.params.content)
  const otherContent = previewUtm({ ...base, contentRef: 'post_999' })
  assert.notEqual(otherContent.params.content, first.params.content)
  assert.equal(buildDeterministicUtmContent({ platform: 'linkedin', accountId: 'acct_123', contentRef: 'post_456' }), first.deterministic.contentToken)
})

test('canonical article identity treats differently tagged URLs as the same article', () => {
  const original = 'https://blog.example.com/news/story?page=2&lang=en#comments'
  const taggedA = tagUrlWithUtm(original, {
    source: 'linkedin', medium: 'organic_social', campaign: 'launch-a', content: 'pf.li.111111.aaaaaaaa',
  }).taggedUrl
  const taggedB = tagUrlWithUtm(original, {
    source: 'x', medium: 'paid_social', campaign: 'launch-b', content: 'pf.x.222222.bbbbbbbb', term: 'jobs',
  }).taggedUrl
  assert.notEqual(taggedA, taggedB)
  assert.equal(canonicalArticleKey(taggedA), canonicalArticleKey(taggedB))
  assert.equal(canonicalArticleKey(original), canonicalArticleKey(taggedA))
  assert.equal(isSameCanonicalArticle(taggedA, taggedB), true)
  assert.equal(isSameCanonicalArticle('https://blog.example.com/news/story?page=2&lang=en', 'https://blog.example.com/news/story?lang=en&page=2&utm_source=x'), true)
  assert.equal(isSameCanonicalArticle(original, 'https://blog.example.com/news/other?page=2&lang=en'), false)
  assert.equal(isSameCanonicalArticle(original, 'https://blog.example.com/news/story?page=3&lang=en'), false)
  assert.equal(canonicalArticleKey('https://EXAMPLE.com:443/a//b/'), canonicalArticleKey('https://example.com/a/b'))
})

test('UTM configuration validation normalizes values and rejects invalid destination URLs', () => {
  const config = resolveUtmConfig({
    enabled: true,
    mediumOrganic: 'Organic Social!',
    mediumPaid: 'Paid Social',
    campaignDefault: 'Spring Launch',
    includeTerm: true,
  })
  assert.equal(config.enabled, true)
  assert.equal(config.mediumOrganic, 'organic-social')
  assert.equal(config.mediumPaid, 'paid-social')
  assert.equal(config.campaignDefault, 'spring-launch')
  assert.equal(config.includeTerm, true)
  assert.throws(() => tagUrlWithUtm('not-a-url', { source: 'linkedin', medium: 'social', campaign: 'x' }), (error: unknown) => error instanceof UtmError && error.code === 'invalid_destination_url')
  assert.throws(() => tagUrlWithUtm('ftp://example.com/file', { source: 'linkedin', medium: 'social', campaign: 'x' }), UtmError)
  assert.throws(() => previewUtm({ url: 'https://example.com', platform: '' }), (error: unknown) => error instanceof UtmError && error.code === 'platform_required')
})
