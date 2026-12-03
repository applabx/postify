import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isTrustedManagedMedia } from '../lib/media-url'

test('P0-1: only managed (Cloudinary-proxied) HTTPS media is accepted', () => {
  assert.equal(isTrustedManagedMedia('https://res.cloudinary.com/demo/image/upload/v1/a.jpg'), true)
  assert.equal(isTrustedManagedMedia('https://images.res.cloudinary.com/a.jpg'), true)
})

test('P0-1: arbitrary remote, private, credentialed and non-HTTPS media is rejected', () => {
  for (const url of [
    'https://example.com/a.jpg',
    'http://res.cloudinary.com/demo/a.jpg',
    'https://user:pass@res.cloudinary.com/a.jpg',
    'https://169.254.169.254/latest/meta-data',
    'https://127.0.0.1/a.jpg',
    'https://res.cloudinary.com.evil.test/a.jpg',
    'file:///etc/passwd',
    'not-a-url',
  ]) {
    assert.equal(isTrustedManagedMedia(url), false, url)
  }
})
