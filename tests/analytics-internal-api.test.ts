import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-internal-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false
const SECRET = 'internal-analytics-test-secret'

test('internal analytics overview fails closed and returns only the authorized brand', { skip }, async () => {
  const { prisma } = await import('../lib/prisma')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const ownerEmail = `internal-owner-${suffix}@test.invalid`
  const owner = await prisma.user.create({
    data: { email: ownerEmail, name: 'Internal Owner', emailVerified: new Date() },
  })
  const makeAccount = (externalId: string, name: string) => prisma.socialAccount.create({
    data: {
      userId: owner.id,
      platform: 'LINKEDIN',
      accountType: 'PAGE',
      externalId,
      pageId: `urn:li:organization:${externalId}`,
      name,
      accessToken: 'secret-access-token-should-not-leak',
      tokenExpiry: new Date('2099-01-01T00:00:00.000Z'),
      scopes: ['r_basicprofile', 'w_member_social', 'rw_organization_admin', 'r_organization_social', 'w_organization_social'],
      isActive: true,
    },
  })
  const brandAccount = await makeAccount('7101', 'Brand Account')
  const otherAccount = await makeAccount('7102', 'Other Account')
  await prisma.accountMetricSnapshot.create({
    data: {
      socialAccountId: brandAccount.id,
      metricKey: 'FOLLOWERS',
      providerMetric: 'fixture:followers',
      value: 321,
      unit: 'count',
      snapshotDate: new Date('2026-12-21T00:00:00.000Z'),
      capturedAt: new Date('2026-12-21T00:00:00.000Z'),
      source: 'PROVIDER',
    },
  })
  await prisma.accountMetricSnapshot.create({
    data: {
      socialAccountId: otherAccount.id,
      metricKey: 'FOLLOWERS',
      providerMetric: 'fixture:followers',
      value: 999,
      unit: 'count',
      snapshotDate: new Date('2026-12-21T00:00:00.000Z'),
      capturedAt: new Date('2026-12-21T00:00:00.000Z'),
      source: 'PROVIDER',
    },
  })

  const brandKey = `internal-brand-${suffix}`
  const oldSecret = process.env.POSTIFY_INTERNAL_SERVICE_SECRET
  const oldBrands = process.env.POSTIFY_INTERNAL_BRANDS
  process.env.POSTIFY_INTERNAL_SERVICE_SECRET = SECRET
  process.env.POSTIFY_INTERNAL_BRANDS = JSON.stringify({
    [brandKey]: {
      ownerEmail,
      platforms: ['linkedin'],
      accounts: [{ postifyAccountId: brandAccount.id, providerAccountId: '7101' }],
      articleHosts: ['example.com'],
      mediaHosts: ['example.com'],
    },
    'missing-owner': {
      ownerEmail: `nobody-${suffix}@test.invalid`,
      platforms: ['linkedin'],
      accounts: [],
      articleHosts: ['example.com'],
      mediaHosts: ['example.com'],
    },
  })

  try {
    const { NextRequest } = await import('next/server')
    const { GET } = await import('../app/api/internal/analytics/overview/route')
    const { GET: getInternalReport } = await import('../app/api/internal/analytics/reports/route')
    const call = (query: string, auth?: string) => {
      const headers: Record<string, string> = {}
      if (auth !== undefined) headers.authorization = auth
      return GET(new NextRequest(`http://localhost/api/internal/analytics/overview${query}`, { headers }))
    }
    const callReport = (query: string, auth?: string) => {
      const headers: Record<string, string> = {}
      if (auth !== undefined) headers.authorization = auth
      return getInternalReport(new NextRequest(`http://localhost/api/internal/analytics/reports${query}`, { headers }))
    }

    process.env.POSTIFY_INTERNAL_SERVICE_SECRET = ''
    let res = await call(`?brandId=${brandKey}`, `Bearer ${SECRET}`)
    assert.equal(res.status, 503)
    process.env.POSTIFY_INTERNAL_SERVICE_SECRET = SECRET

    res = await call(`?brandId=${brandKey}`)
    assert.equal(res.status, 401)
    res = await call(`?brandId=${brandKey}`, 'Bearer wrong-secret')
    assert.equal(res.status, 401)
    res = await call('', `Bearer ${SECRET}`)
    assert.equal(res.status, 400)
    res = await call('?brandId=not-configured', `Bearer ${SECRET}`)
    assert.equal(res.status, 403)
    res = await call('?brandId=missing-owner', `Bearer ${SECRET}`)
    assert.equal(res.status, 404)

    res = await call(`?brandId=${brandKey}&from=2026-11-23&to=2026-12-22`, `Bearer ${SECRET}`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.brandId, brandKey)
    assert.equal(body.scope.accountCount, 1)
    assert.equal(body.kpis.find((metric: { metricKey: string }) => metric.metricKey === 'FOLLOWERS').value, 321)
    assert.equal(body.topContent.length, 0)
    assert.equal(body.options.accounts.length, 0, 'internal responses do not expose account option lists')
    assert.equal(body.options.brands.length, 1)
    assert.equal(body.options.brands[0].key, brandKey)
    assert.equal(body.options.brands[0].accountCount, 1, 'brand option coverage reflects only allowlisted accounts')
    assert.deepEqual(body.options.platforms, ['LINKEDIN'])
    const serialized = JSON.stringify(body)
    assert.ok(!serialized.includes('secret-access-token-should-not-leak'))
    assert.ok(!serialized.includes('999'), 'other account data is not included')
    assert.ok(!serialized.includes('Other Account'), 'sibling account metadata is not exposed')
    assert.equal(res.headers.get('cache-control'), 'no-store')

    // Requesting another account outside the brand allowlist fails closed.
    res = await call(`?brandId=${brandKey}&accountId=${otherAccount.id}`, `Bearer ${SECRET}`)
    assert.equal(res.status, 404)
    const outside = await res.json()
    assert.equal(outside.error, 'account_brand_mismatch')

    // Read-only internal executive reports reuse the same fail-closed service
    // bearer + brand allowlist and never expose sibling accounts or tokens.
    res = await callReport(`?brandId=${brandKey}&preset=daily`)
    assert.equal(res.status, 401)
    res = await callReport(`?brandId=${brandKey}&preset=hourly`, `Bearer ${SECRET}`)
    assert.equal(res.status, 400)
    const invalidPreset = await res.json()
    assert.equal(invalidPreset.error, 'invalid_report_preset')
    res = await callReport(`?brandId=not-configured&preset=weekly`, `Bearer ${SECRET}`)
    assert.equal(res.status, 403)
    res = await callReport(`?brandId=${brandKey}&preset=monthly`, `Bearer ${SECRET}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const reportBody = await res.json()
    assert.equal(reportBody.ok, true)
    assert.equal(reportBody.brandId, brandKey)
    assert.equal(reportBody.preset, 'monthly')
    assert.equal(reportBody.report.preset, 'monthly')
    assert.equal(reportBody.report.scope.accountCount, 1)
    assert.equal(reportBody.report.brands.length, 1)
    assert.equal(reportBody.report.brands[0].id, `openclaw:${brandKey}`)
    assert.ok(Array.isArray(reportBody.report.headline))
    assert.equal(reportBody.report.freshness.summary.accountsTotal, 1)
    const reportSerialized = JSON.stringify(reportBody)
    assert.ok(!reportSerialized.includes('secret-access-token-should-not-leak'))
    assert.ok(!reportSerialized.includes('Other Account'), 'sibling account metadata is not exposed')
  } finally {
    if (oldSecret === undefined) delete process.env.POSTIFY_INTERNAL_SERVICE_SECRET
    else process.env.POSTIFY_INTERNAL_SERVICE_SECRET = oldSecret
    if (oldBrands === undefined) delete process.env.POSTIFY_INTERNAL_BRANDS
    else process.env.POSTIFY_INTERNAL_BRANDS = oldBrands
    await prisma.socialAccount.deleteMany({ where: { userId: owner.id } })
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('internal analytics secret is not configured by default', { skip }, async () => {
  const oldSecret = process.env.POSTIFY_INTERNAL_SERVICE_SECRET
  delete process.env.POSTIFY_INTERNAL_SERVICE_SECRET
  try {
    const { NextRequest } = await import('next/server')
    const { GET } = await import('../app/api/internal/analytics/overview/route')
    const res = await GET(new NextRequest('http://localhost/api/internal/analytics/overview?brandId=x', {
      headers: { authorization: 'Bearer anything' },
    }))
    assert.equal(res.status, 503)
  } finally {
    if (oldSecret !== undefined) process.env.POSTIFY_INTERNAL_SERVICE_SECRET = oldSecret
  }
})

after(async () => {
  if (!dbUrl) return
  const { prisma } = await import('../lib/prisma')
  await prisma.$disconnect()
})
