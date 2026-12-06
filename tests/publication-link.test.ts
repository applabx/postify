import { test } from 'node:test'
import assert from 'node:assert/strict'
import { publicationLink } from '../lib/publication-link'

test('publication links accept provider IDs and stay on provider origins', () => {
  assert.equal(publicationLink('LINKEDIN', 'urn:li:share:100'), 'https://www.linkedin.com/feed/update/urn:li:share:100/')
  assert.equal(publicationLink('TWITTER', '111'), 'https://x.com/i/web/status/111')
  assert.equal(publicationLink('FACEBOOK', '111_222'), 'https://www.facebook.com/111_222')
  assert.equal(publicationLink('BLUESKY', 'at://did:plc:a1/app.bsky.feed.post/3jz'), 'https://bsky.app/profile/did%3Aplc%3Aa1/post/3jz')
  assert.equal(publicationLink('FACEBOOK', 'http://example.test/x'), null)
  assert.equal(publicationLink('INSTAGRAM', '123'), null)
  assert.equal(publicationLink('TWITTER', 'dry-run:example'), null)
  assert.equal(publicationLink('YOUTUBE', 'dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.equal(publicationLink('YOUTUBE', 'not-valid'), null)
  assert.equal(publicationLink('YOUTUBE', 'dry-run:YOUTUBE:x'), null)
  assert.equal(publicationLink('TELEGRAM', '42', '@postify_channel'), 'https://t.me/postify_channel/42')
  assert.equal(publicationLink('TELEGRAM', '42', null), null)
  assert.equal(publicationLink('TELEGRAM', '42', '-1001234567890'), null)
  assert.equal(publicationLink('TELEGRAM', 'dry-run:TELEGRAM:x', '@postify_channel'), null)
})
