import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blueskyAccessExpiry } from '../lib/oauth/bluesky-expiry'

const testDb = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (testDb) process.env.DATABASE_URL = testDb

test('Bluesky expiry comes from the actual access JWT', () => {
  const expiry = 1_800_000_000
  const payload = Buffer.from(JSON.stringify({ exp: expiry })).toString('base64url')
  assert.equal(blueskyAccessExpiry(`header.${payload}.signature`)?.getTime(), expiry * 1000)
  assert.equal(blueskyAccessExpiry('invalid'), null)
})

test('concurrent publishing rotates a grant once and disconnect wins over a late refresh', { skip: !testDb }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { getPublishAccount, ReauthRequiredError } = await import('../lib/token-refresh')
  const { http } = await import('../lib/oauth/http')
  const { encryptSecret, decryptSecret } = await import('../lib/secrets')
  const user = await prisma.user.create({ data: { email: `token-lifecycle-${crypto.randomUUID()}@test.invalid` } })
  const original = http.defaults.adapter
  try {
    const acc = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: 'TWITTER', accountType: 'PERSONAL', externalId: 'test',
        name: 'Test', accessToken: encryptSecret('previous-access'),
        refreshToken: encryptSecret(`previous-refresh-${user.id}`), tokenExpiry: new Date(0),
      },
    })
    let calls = 0
    http.defaults.adapter = async config => {
      calls++
      return {
        data: { access_token: 'replacement-access', refresh_token: 'replacement-refresh', expires_in: 3600 },
        status: 200, statusText: 'OK', headers: {}, config,
      }
    }
    const refreshed = await Promise.all([getPublishAccount(acc.id, user.id), getPublishAccount(acc.id, user.id)])
    assert.equal(calls, 1)
    for (const account of refreshed) assert.equal(decryptSecret(account.accessToken), 'replacement-access')

    await prisma.socialAccount.update({ where: { id: acc.id }, data: { tokenExpiry: new Date(0) } })
    http.defaults.adapter = async config => {
      await prisma.socialAccount.update({
        where: { id: acc.id },
        data: { isActive: false, accessToken: '', refreshToken: null },
      })
      return {
        data: { access_token: 'must-not-write', expires_in: 3600 },
        status: 200, statusText: 'OK', headers: {}, config,
      }
    }
    await assert.rejects(getPublishAccount(acc.id, user.id), ReauthRequiredError)
    const disconnected = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.id } })
    assert.equal(disconnected.accessToken, '')
    assert.equal(disconnected.refreshToken, null)
  } finally {
    http.defaults.adapter = original
    await prisma.user.delete({ where: { id: user.id } })
  }
})
