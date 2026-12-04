import { test } from 'node:test'
import assert from 'node:assert/strict'
import { humanizePublishError } from '../lib/error-message'

test('provider errors become actionable sentences', () => {
  assert.match(humanizePublishError('LINKEDIN', 'Request failed with status code 401'), /reconnect the account/i)
  assert.match(humanizePublishError('TWITTER', 'HTTP 429 rate limit'), /rate-limited/i)
  assert.match(humanizePublishError('FACEBOOK', 'socket hang up'), /may not have been sent/i)
  assert.match(humanizePublishError('INSTAGRAM', 'media_type unsupported'), /rejected the attachment/i)
  assert.match(humanizePublishError('BLUESKY', 'text too long'), /rejected the text length/i)
  assert.match(humanizePublishError('PINTEREST', 'something odd'), /rejected the post: something odd/i)
})
