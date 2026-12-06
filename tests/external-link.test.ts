import { test } from 'node:test'
import assert from 'node:assert/strict'
import { externalPostUrl } from '../lib/external-link'

test('builds permalinks only from sufficient provider identifiers', () => {
  assert.equal(externalPostUrl('LINKEDIN', 'urn:li:share:7123456789'), 'https://www.linkedin.com/feed/update/urn:li:share:7123456789')
  assert.equal(externalPostUrl('BLUESKY', 'at://did:plc:abc123/app.bsky.feed.post/3kxyz'), 'https://bsky.app/profile/did:plc:abc123/post/3kxyz')
  assert.equal(externalPostUrl('TWITTER', '1791234567890123456'), 'https://x.com/i/web/status/1791234567890123456')
  assert.equal(externalPostUrl('FACEBOOK', '1024_5678'), 'https://www.facebook.com/1024/posts/5678')
  assert.equal(externalPostUrl('PINTEREST', '123456789'), 'https://www.pinterest.com/pin/123456789/')
  assert.equal(externalPostUrl('TUMBLR', '987654', 'brand.tumblr.com'), 'https://brand.tumblr.com/post/987654')
  assert.equal(externalPostUrl('YOUTUBE', 'dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.equal(externalPostUrl('YOUTUBE', 'short'), null)
  assert.equal(externalPostUrl('TELEGRAM', '42', '@postify_channel'), 'https://t.me/postify_channel/42')
})

test('returns null rather than a broken or misleading link', () => {
  assert.equal(externalPostUrl('INSTAGRAM', '1791234567890'), null, 'media id cannot form a shortcode link')
  assert.equal(externalPostUrl('LINKEDIN', '123'), null)
  assert.equal(externalPostUrl('TWITTER', 'not-a-number'), null)
  assert.equal(externalPostUrl('FACEBOOK', 'abc_def'), null)
  assert.equal(externalPostUrl('BLUESKY', 'at://did:plc:x/wrong.collection/1'), null)
  assert.equal(externalPostUrl('TUMBLR', '987654', null), null)
  // Private channels and non-message identifiers never get a t.me link.
  assert.equal(externalPostUrl('TELEGRAM', '42', null), null)
  assert.equal(externalPostUrl('TELEGRAM', '42', '-1001234567890'), null)
  assert.equal(externalPostUrl('TELEGRAM', 'dry-run:TELEGRAM:x', '@postify_channel'), null)
  assert.equal(externalPostUrl('LINKEDIN', null), null)
  assert.equal(externalPostUrl('UNKNOWN', '123456789'), null)
})
