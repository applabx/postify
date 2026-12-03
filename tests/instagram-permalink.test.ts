import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(dbUrl).hostname),
    'Instagram permalink tests require loopback PostgreSQL')
  process.env.DATABASE_URL = dbUrl
}
process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-encryption-key'

test('Instagram permalink reads only successful, owned publications and validates the redirect', { skip: !dbUrl }, async () => {
  const { getOwnedInstagramPermalink } = await import('../lib/instagram-permalink')
  const { prisma } = await import('../lib/prisma')
  const { encryptSecret } = await import('../lib/secrets')
  const { http } = await import('../lib/oauth/http')
  const { META_GRAPH_VERSION } = await import('../lib/oauth/meta')
  const nonce = randomUUID()
  const owner = await prisma.user.create({ data: { email: `ig-link-${nonce}@test.invalid` } })
  const other = await prisma.user.create({ data: { email: `ig-other-${nonce}@test.invalid` } })
  const originalAdapter = http.defaults.adapter
  const mediaId = '18001234567890123'
  let providerCalls = 0
  let permalink: unknown = 'https://instagram.com/p/Approved_123/?igsh=tracking'
  http.defaults.adapter = async config => {
    providerCalls++
    assert.equal(config.method, 'get')
    assert.equal(config.url, `https://graph.facebook.com/${META_GRAPH_VERSION}/${mediaId}`)
    assert.equal(config.headers.get('Authorization'), 'Bearer mock-page-token')
    assert.deepEqual(config.params, { fields: 'permalink' })
    assert.equal(config.maxRedirects, 0)
    return { data: { permalink }, status: 200, statusText: 'OK', headers: {}, config }
  }

  try {
    const account = await prisma.socialAccount.create({
      data: {
        userId: owner.id,
        platform: 'INSTAGRAM',
        accountType: 'PERSONAL',
        externalId: 'published-account',
        name: 'Instagram Account',
        accessToken: encryptSecret('mock-account-token'),
        pageToken: encryptSecret('mock-page-token'),
      },
    })
    const post = await prisma.post.create({
      data: {
        userId: owner.id,
        text: 'Instagram fixture',
        mediaUrls: [],
        mediaTypes: [],
        status: 'PUBLISHED',
        targets: { create: { socialAccountId: account.id, status: 'SUCCESS', externalPostId: mediaId } },
      },
      include: { targets: true },
    })
    const [target] = post.targets

    assert.equal(await getOwnedInstagramPermalink(other.id, post.id, target.id), null)
    assert.equal(await getOwnedInstagramPermalink(owner.id, 'different-post', target.id), null)
    await prisma.socialAccount.update({ where: { id: account.id }, data: { userId: other.id } })
    assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), null)
    await prisma.socialAccount.update({ where: { id: account.id }, data: { userId: owner.id, isActive: false } })
    assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), null)
    await prisma.socialAccount.update({ where: { id: account.id }, data: { isActive: true } })
    await prisma.postTarget.update({ where: { id: target.id }, data: { status: 'FAILED' } })
    assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), null)
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { status: 'SUCCESS', externalPostId: 'dry-run:instagram' },
    })
    assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), null)
    assert.equal(providerCalls, 0)

    await prisma.postTarget.update({ where: { id: target.id }, data: { externalPostId: mediaId } })
    assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), 'https://www.instagram.com/p/Approved_123/')
    assert.equal(providerCalls, 1)
    for (const invalid of [
      undefined,
      'http://www.instagram.com/p/abc/',
      'https://www.instagram.com.invalid/p/abc/',
      'https://www.instagram.com/linking/',
      'https://someone@www.instagram.com/p/abc/',
      'https://www.instagram.com:8080/p/abc/',
    ]) {
      permalink = invalid
      assert.equal(await getOwnedInstagramPermalink(owner.id, post.id, target.id), null)
    }
  } finally {
    http.defaults.adapter = originalAdapter
    await prisma.post.deleteMany({ where: { userId: owner.id } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
