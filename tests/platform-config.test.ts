import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mediaConfiguration, platformConfiguration } from '../lib/platform-config'

const KEYS = [
  'LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'META_CLIENT_ID', 'META_CLIENT_SECRET',
  'THREADS_APP_ID', 'THREADS_APP_SECRET', 'TWITTER_CLIENT_ID', 'TWITTER_CLIENT_SECRET',
  'PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET', 'TUMBLR_CONSUMER_KEY', 'TUMBLR_CONSUMER_SECRET',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET',
  'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET',
]

test('platform configuration reports presence only and Threads falls back to Meta', () => {
  const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]))
  for (const key of KEYS) delete process.env[key]
  try {
    let config = platformConfiguration()
    assert.equal(config.LINKEDIN.configured, false)
    assert.deepEqual(config.LINKEDIN.missing, ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'])
    assert.equal(config.BLUESKY.configured, true)
    assert.equal(config.TELEGRAM.configured, true)
    assert.equal(config.WORDPRESS.configured, true)
    assert.equal(config.THREADS.configured, false)
    assert.equal(mediaConfiguration().cloudinaryConfigured, false)

    process.env.META_CLIENT_ID = 'public-app-id'
    process.env.META_CLIENT_SECRET = 'super-secret-value'
    config = platformConfiguration()
    assert.equal(config.FACEBOOK.configured, true)
    assert.equal(config.INSTAGRAM.configured, true)
    assert.equal(config.THREADS.configured, true, 'Threads falls back to the Meta app')
    assert.ok(!JSON.stringify(config).includes('super-secret-value'), 'values are never returned')

    delete process.env.META_CLIENT_ID
    delete process.env.META_CLIENT_SECRET
    process.env.THREADS_APP_ID = 'threads-app'
    process.env.THREADS_APP_SECRET = 'threads-secret-value'
    assert.equal(platformConfiguration().THREADS.configured, true)
    assert.ok(!JSON.stringify(platformConfiguration()).includes('threads-secret-value'))

    process.env.CLOUDINARY_CLOUD_NAME = 'demo'
    process.env.CLOUDINARY_API_KEY = 'key'
    assert.equal(mediaConfiguration().cloudinaryConfigured, false)
    process.env.CLOUDINARY_API_SECRET = 'secret-value'
    assert.equal(mediaConfiguration().cloudinaryConfigured, true)
    assert.ok(!JSON.stringify(mediaConfiguration()).includes('secret-value'))
  } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
})
