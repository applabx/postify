import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-dedupe-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

test('Postify-published content and historical provider content dedupe by provider URL when ids differ', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { linkPostifyContentForAccount, persistCollectionResult } = await import('../lib/analytics/store')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({
    data: { email: `dedupe-owner-${suffix}@test.invalid`, name: 'Dedupe Owner', emailVerified: new Date() },
  })
  try {
    const account = await prisma.socialAccount.create({
      data: {
        userId: owner.id, platform: 'TIKTOK', accountType: 'PERSONAL',
        externalId: `tt-${suffix}`, name: 'TikTok fixture', accessToken: 'token', isActive: true,
      },
    })
    const sharedUrl = `https://www.tiktok.com/@fixture/video/${suffix.replace(/\D/g, '').slice(-10)}`
    const post = await prisma.post.create({
      data: {
        userId: owner.id, text: 'Published via Postify', mediaUrls: [], mediaTypes: ['video'],
        status: 'PUBLISHED', publishedAt: new Date('2026-12-20T10:00:00Z'),
        targets: {
          create: [{
            socialAccountId: account.id, status: 'SUCCESS',
            externalPostId: `publish-id-${suffix}`, externalUrl: sharedUrl,
            publishedAt: new Date('2026-12-20T10:00:00Z'),
          }],
        },
      },
      include: { targets: true },
    })
    await linkPostifyContentForAccount(account.id, owner.id, new Date('2026-12-20T11:00:00Z'))
    const before = await prisma.analyticsContent.findMany({ where: { socialAccountId: account.id } })
    assert.equal(before.length, 1)
    assert.equal(before[0].source, 'POSTIFY')
    assert.equal(before[0].providerContentId, `publish-id-${suffix}`)

    const now = new Date('2026-12-22T10:00:00Z')
    for (let run = 0; run < 2; run++) {
      await persistCollectionResult(account.id, {
        accountSnapshots: [],
        dailyMetrics: [],
        content: [{
          providerContentId: 'video-public-id',
          providerUrl: sharedUrl,
          caption: 'Same video from TikTok Display API',
          mediaType: 'video',
          publishedAt: '2026-12-20T10:00:00Z',
          source: 'HISTORICAL',
        }],
        contentMetrics: [{
          providerContentId: 'video-public-id',
          metricKey: 'LIKES',
          providerMetric: 'video.like_count',
          value: 42,
          unit: 'count',
          isEstimated: false,
          source: 'PROVIDER',
          snapshotDate: '2026-12-22',
          metadata: { metricScope: 'lifetime' },
        }],
        httpRequests: 1,
      }, now)
    }
    const afterRows = await prisma.analyticsContent.findMany({
      where: { socialAccountId: account.id },
      include: { metricSnapshots: true },
    })
    assert.equal(afterRows.length, 1, 'native provider alias does not create a duplicate content row')
    assert.equal(afterRows[0].id, before[0].id)
    assert.equal(afterRows[0].source, 'POSTIFY', 'Postify origin/link preserved')
    assert.equal(afterRows[0].postTargetId, post.targets[0].id)
    assert.equal(afterRows[0].metricSnapshots.filter(item => item.metricKey === 'LIKES').length, 1, 'repeated sync updates same snapshot idempotently')
    assert.equal(afterRows[0].metricSnapshots.find(item => item.metricKey === 'LIKES')?.value, 42)
  } finally {
    await prisma.post.deleteMany({ where: { userId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
