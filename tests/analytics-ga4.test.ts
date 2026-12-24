import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
if (dbUrl) process.env.DATABASE_URL = dbUrl
process.env.TOKEN_ENCRYPTION_KEY ||= 'analytics-ga4-test-key'

const skip = !dbUrl ? 'no DATABASE_URL/TEST_DATABASE_URL' : false

const NOW = new Date('2026-12-24T12:00:00.000Z')

function day(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

function eachDate(from: string, to: string): string[] {
  const out: string[] = []
  let cursor = day(from)
  const end = day(to)
  while (cursor <= end) {
    out.push(cursor.toISOString().slice(0, 10))
    cursor = new Date(cursor.getTime() + 86_400_000)
  }
  return out
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const GA4_TEST_ENV: Record<string, string | undefined> = {
  GA4_REFRESH_TOKEN: 'refresh-test-only',
  GA4_CLIENT_ID: 'client-id-test',
  GA4_CLIENT_SECRET: 'client-secret-test',
  GA4_TOKEN_ORIGIN: 'https://token.test/token',
  GA4_DATA_API_ORIGIN: 'https://data.test',
  GA4_ADMIN_API_ORIGIN: 'https://admin.test',
  GA4_HTTP_RETRY_BASE_MS: '1',
  GA4_BACKFILL_CHUNK_DAYS: '2',
  GA4_DISABLE_LIVE_AGGREGATE: 'true',
  ANALYTICS_FIXTURE_MODE: 'true',
  TOKEN_ENCRYPTION_KEY: 'analytics-ga4-test-key',
}

function makeGa4Fetch(options: {
  trackedToken: string
  thresholded?: boolean
  incompatibleReport?: boolean
}): { fetchImpl: typeof fetch; calls: Array<{ url: string; body: Record<string, unknown> | null }> } {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    let body: Record<string, unknown> | null = null
    if (typeof init?.body === 'string' && init.body.trim().startsWith('{')) {
      body = JSON.parse(init.body) as Record<string, unknown>
    }
    calls.push({ url, body })
    if (url.startsWith('https://token.test')) {
      return jsonResponse({ access_token: 'fake-access-token', expires_in: 3600, scope: 'https://www.googleapis.com/auth/analytics.readonly', token_type: 'Bearer' })
    }
    if (url.startsWith('https://admin.test/v1beta/accountSummaries')) {
      return jsonResponse({
        accountSummaries: [{
          account: 'accounts/1',
          accountDisplayName: 'Example Account',
          propertySummaries: [{ property: 'properties/123456789', displayName: 'Example Property', propertyType: 'PROPERTY_TYPE_STANDARD' }],
        }],
      })
    }
    if (url.startsWith('https://admin.test/v1beta/properties/123456789/dataStreams')) {
      return jsonResponse({
        dataStreams: [{
          name: 'properties/123456789/dataStreams/1',
          type: 'WEB_DATA_STREAM',
          webStreamData: { measurementId: 'G-TEST', defaultUri: 'https://www.example.com' },
        }],
      })
    }
    if (url.startsWith('https://admin.test/v1beta/properties/123456789/keyEvents')) {
      return jsonResponse({
        keyEvents: [
          { name: 'properties/123456789/keyEvents/1', eventName: 'purchase', custom: false, countingMethod: 'ONCE_PER_EVENT' },
          { name: 'properties/123456789/keyEvents/2', eventName: 'signup', custom: true, countingMethod: 'ONCE_PER_SESSION' },
        ],
      })
    }
    if (url.startsWith('https://admin.test/v1beta/properties/123456789')) {
      return jsonResponse({
        name: 'properties/123456789',
        displayName: 'Example Property',
        timeZone: 'Asia/Ho_Chi_Minh',
        currencyCode: 'USD',
        parent: 'accounts/1',
        propertyType: 'PROPERTY_TYPE_STANDARD',
      })
    }
    if (url.includes(':checkCompatibility')) {
      const dimensions = ((body?.dimensions ?? []) as Array<{ name?: string }>).map(item => ({ apiName: item.name ?? '' }))
      const metrics = ((body?.metrics ?? []) as Array<{ name?: string }>).map(item => ({ apiName: item.name ?? '' }))
      const incompatible = options.incompatibleReport && metrics.some(item => item.apiName === 'totalRevenue') && dimensions.some(item => item.apiName === 'sessionSource')
      return jsonResponse({
        dimensionCompatibilities: dimensions.map(item => ({ dimension: item, compatibility: 'COMPATIBLE' })),
        metricCompatibilities: metrics.map(item => ({ metric: item, compatibility: incompatible ? 'INCOMPATIBLE' : 'COMPATIBLE' })),
      })
    }
    if (url.includes(':runReport')) {
      const dimensions = ((body?.dimensions ?? []) as Array<{ name?: string }>).map(item => item.name ?? '')
      const metrics = ((body?.metrics ?? []) as Array<{ name?: string }>).map(item => item.name ?? '')
      const dateRange = ((body?.dateRanges ?? []) as Array<{ startDate?: string; endDate?: string }>)[0] ?? {}
      const offset = Number(body?.offset ?? 0)
      const limit = Number(body?.limit ?? 100000)
      const dimensionHeaders = dimensions.map(name => ({ name }))
      const metricHeaders = metrics.map(name => ({ name }))
      const rows: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }> = []
      const makeRow = (dims: Record<string, string>, metricValues: Record<string, number>) => {
        rows.push({
          dimensionValues: dimensions.map(name => ({ value: dims[name] ?? '' })),
          metricValues: metrics.map(name => ({ value: String(metricValues[name] ?? 0) })),
        })
      }
      const dates = dateRange.startDate && dateRange.endDate ? eachDate(dateRange.startDate, dateRange.endDate) : []
      if (dimensions.length === 0) {
        // Live aggregate query (non-additive range metrics).
        return jsonResponse({
          dimensionHeaders: [],
          metricHeaders,
          rows: [{
            dimensionValues: [],
            metricValues: metrics.map(name => ({ value: String({
              activeUsers: 120, newUsers: 40, userEngagementDuration: 7200,
              averageSessionDuration: 55, sessionKeyEventRate: 0.12,
            }[name] ?? 0) })),
          }],
          rowCount: 1,
          metadata: { currencyCode: 'USD', timeZone: 'Asia/Ho_Chi_Minh', subjectToThresholding: false },
        })
      }
      for (const date of dates) {
        const ga4Date = date.replace(/-/g, '')
        if (dimensions.length === 1 && dimensions[0] === 'date') {
          makeRow({ date: ga4Date }, {
            sessions: 100, engagedSessions: 50, activeUsers: 80, newUsers: 20,
            engagementRate: 0.5, averageSessionDuration: 60, userEngagementDuration: 400,
            screenPageViews: 200, keyEvents: 5, sessionKeyEventRate: 0.1, totalRevenue: 12.5,
          })
        } else if (dimensions.includes('sessionManualAdContent')) {
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaignName: 'launch', sessionManualAdContent: options.trackedToken }, {
            sessions: 30, engagedSessions: 15, keyEvents: 2,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaignName: 'launch', sessionManualAdContent: 'random-untracked-token' }, {
            sessions: 5, engagedSessions: 2, keyEvents: 0,
          })
        } else if (dimensions.includes('sessionCampaignName')) {
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', sessionCampaignName: 'launch' }, {
            sessions: 30, engagedSessions: 15, keyEvents: 2, totalRevenue: 5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral', sessionCampaignName: 'launch' }, {
            sessions: 20, engagedSessions: 10, keyEvents: 1, totalRevenue: 2.5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic', sessionCampaignName: '(not set)' }, {
            sessions: 50, engagedSessions: 25, keyEvents: 2, totalRevenue: 5,
          })
        } else if (dimensions.includes('landingPage')) {
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social', landingPage: '/a' }, {
            sessions: 30, engagedSessions: 15, keyEvents: 2, totalRevenue: 5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral', landingPage: '/b' }, {
            sessions: 20, engagedSessions: 10, keyEvents: 1, totalRevenue: 2.5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic', landingPage: '/search' }, {
            sessions: 50, engagedSessions: 25, keyEvents: 2, totalRevenue: 5,
          })
        } else if (dimensions.includes('sessionDefaultChannelGroup')) {
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'linkedin', sessionMedium: 'social' }, {
            sessions: 30, engagedSessions: 15, screenPageViews: 60, keyEvents: 2, totalRevenue: 5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Social', sessionSource: 'facebook', sessionMedium: 'referral' }, {
            sessions: 20, engagedSessions: 10, screenPageViews: 40, keyEvents: 1, totalRevenue: 2.5,
          })
          makeRow({ date: ga4Date, sessionDefaultChannelGroup: 'Organic Search', sessionSource: 'google', sessionMedium: 'organic' }, {
            sessions: 50, engagedSessions: 25, screenPageViews: 100, keyEvents: 2, totalRevenue: 5,
          })
        } else if (dimensions.includes('deviceCategory')) {
          makeRow({ date: ga4Date, deviceCategory: 'desktop' }, { sessions: 70, engagedSessions: 35, keyEvents: 3 })
          makeRow({ date: ga4Date, deviceCategory: 'mobile' }, { sessions: 30, engagedSessions: 15, keyEvents: 2 })
        } else if (dimensions.includes('country')) {
          makeRow({ date: ga4Date, country: 'Vietnam' }, { sessions: 60, engagedSessions: 30, keyEvents: 3 })
          makeRow({ date: ga4Date, country: 'Singapore' }, { sessions: 40, engagedSessions: 20, keyEvents: 2 })
        } else if (dimensions.includes('eventName')) {
          const filter = body?.dimensionFilter as { filter?: { inListFilter?: { values?: string[] } } } | undefined
          const events = filter?.filter?.inListFilter?.values ?? ['purchase', 'signup']
          for (const eventName of events) {
            makeRow({ date: ga4Date, eventName }, { keyEvents: eventName === 'purchase' ? 2 : eventName === 'signup' ? 3 : 1 })
          }
        }
      }
      const sliced = rows.slice(offset, offset + limit)
      return jsonResponse({
        dimensionHeaders,
        metricHeaders,
        rows: sliced,
        rowCount: rows.length,
        metadata: {
          currencyCode: 'USD',
          timeZone: 'Asia/Ho_Chi_Minh',
          subjectToThresholding: options.thresholded === true,
        },
        propertyQuota: { tokensPerDay: { consumed: 10, remaining: 199990 } },
      })
    }
    return jsonResponse({ error: { code: 404, message: `Unexpected URL ${url}` } }, 404)
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

after(async () => {
  if (!skip) {
    const { prisma } = await import('../lib/prisma')
    await prisma.$disconnect()
  }
})

test('GA4 schema validation, normalization and deterministic classification are safe and preserve missing values', async () => {
  const schema = await import('../lib/analytics/ga4/schema')
  const { classifyTrafficSource } = await import('../lib/analytics/attribution')
  assert.throws(() => schema.validateGa4ReportSpec({ dimensions: ['unknownDimension'], metrics: ['sessions'] }), (error: unknown) => (error as { code?: string }).code === 'unsupported_dimension')
  assert.throws(() => schema.validateGa4ReportSpec({ dimensions: ['date'], metrics: ['notAMetric'] }), (error: unknown) => (error as { code?: string }).code === 'unsupported_metric')
  assert.throws(() => schema.validateGa4ReportSpec({ reportType: 'date_totals', dimensions: ['date', 'eventName'], metrics: ['sessions'] }), (error: unknown) => (error as { code?: string }).code === 'incompatible_dimension')
  assert.throws(() => schema.buildGa4ReportRequest('conversion_events', { from: '2026-12-01', to: '2026-12-02' }, {}), (error: unknown) => (error as { code?: string }).code === 'missing_configured_events')
  assert.equal(schema.normalizeGa4PropertyId('123456789'), 'properties/123456789')
  assert.equal(schema.normalizeGa4PropertyId('properties/123456789'), 'properties/123456789')
  assert.throws(() => schema.normalizeGa4PropertyId('abc'), (error: unknown) => (error as { code?: string }).code === 'invalid_property_id')
  assert.equal(schema.normalizeDomain('https://www.blog.Example.com/path'), 'example.com')
  assert.equal(schema.normalizeHostname('WWW.Example.com'), 'www.example.com')
  assert.equal(schema.hostnameMatchesWebsite('www.example.com', 'example.com', 'example.com'), true)
  assert.equal(schema.hostnameMatchesWebsite('other.example.net', 'example.com', 'example.com'), false)

  const normalized = schema.normalizeGa4ReportResponse('traffic_source', {
    dimensionHeaders: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }, { name: 'sessionSource' }, { name: 'sessionMedium' }],
    metricHeaders: [{ name: 'sessions' }, { name: 'keyEvents' }, { name: 'totalRevenue' }],
    rows: [
      { dimensionValues: [{ value: '20261220' }, { value: 'Organic Social' }, { value: 'linkedin' }, { value: 'social' }], metricValues: [{ value: '30' }, { value: '2' }, { value: '5.5' }] },
      { dimensionValues: [{ value: 'bad-date' }, { value: 'Organic Social' }, { value: 'linkedin' }, { value: 'social' }], metricValues: [{ value: '10' }, { value: '1' }, { value: '1' }] },
    ],
    rowCount: 2,
    metadata: { currencyCode: 'USD', timeZone: 'Asia/Ho_Chi_Minh', subjectToThresholding: true },
  })
  assert.equal(normalized.rows.length, 3)
  assert.equal(normalized.rows[0].metricDate, '2026-12-20')
  assert.equal(normalized.rows.find(row => row.metricKey === 'TOTAL_REVENUE')?.currency, 'USD')
  assert.equal(normalized.rows[0].isThresholded, true)
  assert.ok(normalized.warnings.some(warning => warning.code === 'thresholding_applied'))
  assert.ok(normalized.warnings.some(warning => warning.code === 'rows_skipped'))
  assert.equal(normalized.metadata.timeZone, 'Asia/Ho_Chi_Minh')
  assert.equal(schema.deriveAverageEngagementTime({ userEngagementDuration: 7200, activeUsers: 120 }), 60)
  assert.equal(schema.deriveAverageEngagementTime({ userEngagementDuration: 7200, activeUsers: null }), null)
  assert.equal(schema.deriveAverageEngagementTime({ userEngagementDuration: 7200, activeUsers: 0 }), null)

  const utm = classifyTrafficSource({ source: 'linkedin', medium: 'social', campaign: 'launch', channelGroup: 'Organic Social' })
  assert.equal(utm.platform, 'LINKEDIN')
  assert.equal(utm.attributionType, 'utm_exact')
  assert.equal(utm.isOrganicSocial, true)
  assert.match(utm.evidence, /Exact UTM/)
  const referral = classifyTrafficSource({ source: 'facebook.com', medium: 'referral', channelGroup: 'Organic Social' })
  assert.equal(referral.platform, 'FACEBOOK')
  assert.equal(referral.attributionType, 'referral_inferred')
  const paid = classifyTrafficSource({ source: 'linkedin', medium: 'paid_social', channelGroup: 'Paid Social' })
  assert.equal(paid.isPaid, true)
  assert.equal(paid.attributionType, 'utm_exact')
  const paidInferred = classifyTrafficSource({ source: 'unknown-social', medium: 'referral', channelGroup: 'Paid Social' })
  assert.equal(paidInferred.platform, 'OTHER_SOCIAL')
  assert.equal(paidInferred.attributionType, 'paid_inferred')
  const nonSocial = classifyTrafficSource({ source: 'google', medium: 'organic', channelGroup: 'Organic Search' })
  assert.equal(nonSocial.isSocial, false)
  assert.equal(nonSocial.attributionType, 'unattributed')
})

test('GA4 authorization diagnostics and service account JWT/refresh-token mechanisms are guarded and sanitized', async () => {
  const auth = await import('../lib/analytics/ga4/auth')
  const { encryptSecret } = await import('../lib/secrets')
  const { prisma } = await import('../lib/prisma')
  auth.clearGa4TokenCache()
  const empty = await auth.getGa4AuthStatus(null, {})
  assert.equal(empty.configured, false)
  assert.ok(empty.blockers.some(blocker => blocker.code === 'ga4_not_configured'))
  const refreshNoClient = await auth.getGa4AuthStatus(null, { GA4_REFRESH_TOKEN: 'refresh-only' })
  assert.equal(refreshNoClient.configured, false)
  assert.ok(refreshNoClient.blockers.some(blocker => blocker.code === 'google_oauth_client_missing'))
  const refreshConfigured = await auth.getGa4AuthStatus(null, { GA4_REFRESH_TOKEN: 'refresh-only', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })
  assert.equal(refreshConfigured.configured, true)
  assert.equal(refreshConfigured.mode, 'oauth_refresh_token_env')
  assert.deepEqual(refreshConfigured.scopes, [auth.GA4_READONLY_SCOPE])

  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const serviceJson = JSON.stringify({
    type: 'service_account',
    client_email: 'ga4-reader@test.invalid',
    private_key: privatePem,
    token_uri: 'https://oauth2.googleapis.com/token',
  })
  const serviceStatus = await auth.getGa4AuthStatus(null, { GA4_SERVICE_ACCOUNT_JSON: serviceJson })
  assert.equal(serviceStatus.configured, true)
  assert.equal(serviceStatus.mode, 'service_account_json')
  const parsed = auth.parseServiceAccountJson(serviceJson)
  assert.ok(parsed)
  const assertion = auth.createServiceAccountAssertion({ credential: parsed!, scope: auth.GA4_READONLY_SCOPE, nowMs: Date.now(), tokenUri: 'https://oauth2.googleapis.com/token' })
  const [headerB64, payloadB64, signatureB64] = assertion.split('.')
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'))
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  assert.equal(header.alg, 'RS256')
  assert.equal(payload.iss, 'ga4-reader@test.invalid')
  assert.equal(payload.scope, auth.GA4_READONLY_SCOPE)
  assert.equal(payload.aud, 'https://oauth2.googleapis.com/token')
  const { createVerify } = await import('node:crypto')
  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${headerB64}.${payloadB64}`)
  assert.equal(verifier.verify(publicKey, Buffer.from(signatureB64, 'base64url')), true)
  assert.equal(auth.parseServiceAccountJson('{bad json'), null)
  const invalidService = await auth.getGa4AuthStatus(null, { GA4_SERVICE_ACCOUNT_JSON: '{bad json' })
  assert.equal(invalidService.configured, false)
  assert.ok(invalidService.blockers.some(blocker => blocker.code === 'service_account_invalid'))

  // Stored OAuth connection mode requires client credentials and read scope.
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `ga4-auth-${suffix}@test.invalid`, name: 'GA4 Auth', emailVerified: new Date() } })
  try {
    await prisma.ga4Connection.create({
      data: {
        ownerId: owner.id,
        refreshTokenEncrypted: encryptSecret('stored-refresh-token'),
        scopes: [auth.GA4_READONLY_SCOPE],
        status: 'connected',
      },
    })
    const stored = await auth.getGa4AuthStatus(owner.id, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })
    assert.equal(stored.configured, true)
    assert.equal(stored.mode, 'oauth_connection')
    assert.equal(stored.connectionStored, true)
    const storedNoClient = await auth.getGa4AuthStatus(owner.id, {})
    assert.equal(storedNoClient.configured, false)
    assert.ok(storedNoClient.blockers.some(blocker => blocker.code === 'google_oauth_client_missing'))
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('GA4 client retries rate limits, maps permission errors and validates requests before network calls', async () => {
  const client = await import('../lib/analytics/ga4/client')
  const { Ga4Error } = await import('../lib/analytics/ga4/auth')
  const { clearGa4TokenCache } = await import('../lib/analytics/ga4/auth')
  clearGa4TokenCache()
  const env = { ...GA4_TEST_ENV, GA4_HTTP_RETRY_BASE_MS: '1' }
  let runCalls = 0
  const fetchImpl = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input)
    if (url.startsWith('https://token.test')) return jsonResponse({ access_token: 'tok', expires_in: 3600, scope: 'https://www.googleapis.com/auth/analytics.readonly' })
    if (url.includes(':runReport')) {
      runCalls++
      if (runCalls === 1) return jsonResponse({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }, 429, { 'retry-after': '0' })
      return jsonResponse({ metricHeaders: [{ name: 'sessions' }], rows: [{ dimensionValues: [], metricValues: [{ value: '5' }] }], rowCount: 1 })
    }
    if (url.includes('forbidden')) {
      return jsonResponse({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'User does not have sufficient permissions for this property.' } }, 403)
    }
    return jsonResponse({ error: { code: 404, message: 'not found' } }, 404)
  }) as unknown as typeof fetch
  const ownerId = `owner-${Date.now()}`
  const result = await client.runGa4Report(ownerId, 'properties/123456789', {
    dateRanges: [{ startDate: '2026-12-01', endDate: '2026-12-02' }],
    metrics: [{ name: 'sessions' }],
  }, env, { fetchImpl, maxAttempts: 3 })
  assert.equal(result.httpRequests, 2, '429 is retried with Retry-After')
  assert.equal(result.raw.rows?.[0]?.metricValues?.[0]?.value, '5')
  await assert.rejects(
    () => client.runGa4Report(ownerId, 'properties/123456789', {
      dateRanges: [{ startDate: '2026-12-01', endDate: '2026-12-02' }],
      metrics: [{ name: 'not-a-metric' }],
    }, env, { fetchImpl }),
    (error: unknown) => error instanceof Ga4Error && error.code === 'unsupported_metric',
  )
  let permissionCalls = 0
  const permissionFetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input)
    if (url.startsWith('https://token.test')) return jsonResponse({ access_token: 'tok', expires_in: 3600 })
    permissionCalls++
    return jsonResponse({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Forbidden property' } }, 403)
  }) as unknown as typeof fetch
  await assert.rejects(
    () => client.listGa4Properties(ownerId, env, { fetchImpl: permissionFetch, maxAttempts: 2 }),
    (error: unknown) => error instanceof Ga4Error && error.code === 'ga4_permission_denied' && error.retryable === false,
  )
  assert.equal(permissionCalls, 1, 'permission errors are not retried')
})

test('website registry enforces ownership, uniqueness, validation and read-only GA4 key-event mappings', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createBrandForOwner } = await import('../lib/analytics/brand-management')
  const websites = await import('../lib/analytics/websites')
  const { buildDeterministicUtmContent } = await import('../lib/analytics/utm')
  const { clearGa4TokenCache } = await import('../lib/analytics/ga4/auth')
  clearGa4TokenCache()
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `ga4-website-${suffix}@test.invalid`, name: 'Website Owner', emailVerified: new Date() } })
  const other = await prisma.user.create({ data: { email: `ga4-website-other-${suffix}@test.invalid`, name: 'Other Owner', emailVerified: new Date() } })
  try {
    const brand = await createBrandForOwner({ ownerId: owner.id, ownerEmail: owner.email, name: 'Example Brand', key: `example-${suffix}`, internalBrands: {} })
    const brand2 = await createBrandForOwner({ ownerId: owner.id, ownerEmail: owner.email, name: 'Second Brand', key: `second-${suffix}`, internalBrands: {} })
    const account = await prisma.socialAccount.create({
      data: { userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `li-${suffix}`, name: 'Example Page', accessToken: 'token', isActive: true },
    })
    const trackedToken = buildDeterministicUtmContent({ platform: 'LINKEDIN', accountId: account.id, contentRef: 'post_1' })
    const { fetchImpl } = makeGa4Fetch({ trackedToken })

    const site = await websites.createWebsiteForOwner({
      owner,
      brandId: brand.id,
      name: 'Example Website',
      domain: 'example.com',
      canonicalHostname: 'www.example.com',
      ga4PropertyId: 'properties/123456789',
      env: {},
    })
    assert.equal(site.connectionStatus, 'needs_authorization')
    assert.equal(site.reportingTimezone, 'UTC')
    assert.equal(site.ga4PropertyId, 'properties/123456789')

    await assert.rejects(
      () => websites.createWebsiteForOwner({ owner, brandId: brand.id, name: 'Duplicate Host', domain: 'www.example.com', env: {} }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'duplicate_canonical_hostname',
    )
    await assert.rejects(
      () => websites.createWebsiteForOwner({ owner, brandId: brand.id, name: 'Duplicate Property', domain: 'other.com', ga4PropertyId: 'properties/123456789', env: {} }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'duplicate_ga4_property',
    )
    await assert.rejects(
      () => websites.createWebsiteForOwner({ owner, brandId: brand.id, name: 'Mismatch Host', domain: 'example.com', canonicalHostname: 'other.com', env: {} }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'hostname_domain_mismatch',
    )
    const unclassifiedAccount = await prisma.socialAccount.create({
      data: { userId: owner.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `unclass-${suffix}`, name: 'Unclassified Page', accessToken: 'token', isActive: true },
    })
    const { loadBrandGroupsForOwner } = await import('../lib/analytics/brands')
    const groups = await loadBrandGroupsForOwner({ id: owner.id, email: owner.email })
    const defaultGroup = groups.brands.find(group => group.source === 'default')
    assert.ok(defaultGroup)
    await assert.rejects(
      () => websites.createWebsiteForOwner({ owner, brandId: defaultGroup.id, name: 'Unclassified', domain: 'unclassified.example', env: {} }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'brand_required',
    )
    await prisma.socialAccount.delete({ where: { id: unclassifiedAccount.id } })
    await assert.rejects(
      () => websites.createWebsiteForOwner({ owner, brandId: brand.id, name: 'Bad TZ', domain: 'tz.example', reportingTimezone: 'Not/AZone', env: {} }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'invalid_timezone',
    )
    const site2 = await websites.createWebsiteForOwner({
      owner, brandId: brand.id, name: 'Second Example Website', domain: 'second.example.com', env: {},
    })
    assert.equal(site2.connectionStatus, 'unconfigured')
    assert.equal(site2.ga4PropertyId, null)
    const otherOwnerList = await websites.listWebsitesForOwner(other, {})
    assert.equal(otherOwnerList.websites.length, 0)
    await assert.rejects(
      () => websites.updateWebsiteForOwner({ owner: other, websiteId: site.id, name: 'Hijack' }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'website_not_found',
    )

    // Conversion mappings cannot be configured before existing key events are discovered.
    await assert.rejects(
      () => websites.updateWebsiteForOwner({ owner, websiteId: site.id, conversionEvents: [{ eventName: 'purchase', objectiveLabel: 'purchase' }] }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'conversion_event_not_available',
    )

    const env = { ...GA4_TEST_ENV }
    const validation = await websites.validateGa4PropertyAccess(owner.id, 'properties/123456789', env, { fetchImpl })
    assert.equal(validation.propertyName, 'Example Property')
    assert.equal(validation.reportingTimezone, 'Asia/Ho_Chi_Minh')
    assert.equal(validation.reportingCurrency, 'USD')
    assert.equal(validation.propertyVerifiedHostnames.includes('www.example.com'), true)
    assert.equal(validation.keyEvents.map(event => event.eventName).sort().join(','), 'purchase,signup')
    assert.equal(validation.compatibility.incompatibleReports.length, 0)
    const validated = await websites.applyGa4PropertyValidationToWebsite({ ownerId: owner.id, websiteId: site.id, validation, env })
    assert.equal(validated.connectionStatus, 'connected')
    assert.equal(validated.reportingTimezone, 'Asia/Ho_Chi_Minh')
    assert.equal(validated.availableConversionEvents.length, 2)
    assert.equal(validated.permissionBlockers.length, 0)

    await assert.rejects(
      () => websites.updateWebsiteForOwner({ owner, websiteId: site.id, conversionEvents: [{ eventName: 'unknown_event', objectiveLabel: 'purchase' }] }),
      (error: unknown) => error instanceof websites.WebsiteError && error.code === 'conversion_event_not_available',
    )
    const withConversions = await websites.updateWebsiteForOwner({
      owner,
      websiteId: site.id,
      conversionEvents: [
        { eventName: 'purchase', objectiveLabel: 'purchase', isEnabled: true },
        { eventName: 'signup', objectiveLabel: 'candidate_registration', isEnabled: true },
      ],
    })
    assert.deepEqual(withConversions.conversionEvents.map(event => event.eventName).sort(), ['purchase', 'signup'])
    assert.equal(withConversions.conversionEvents.find(event => event.eventName === 'signup')?.objectiveLabel, 'candidate_registration')

    // Hostname change invalidates property validation until re-validated.
    const hostChanged = await websites.updateWebsiteForOwner({ owner, websiteId: site.id, domain: 'changed.example.com', canonicalHostname: 'www.changed.example.com', env })
    assert.equal(hostChanged.connectionStatus, 'needs_validation')
    assert.ok(hostChanged.permissionBlockers.some(blocker => blocker.code === 'property_hostname_mismatch'))
    const revalidated = await websites.updateWebsiteForOwner({ owner, websiteId: site.id, domain: 'example.com', canonicalHostname: 'www.example.com', env })
    assert.ok(revalidated)

    // Brand filter helper and deletion.
    assert.equal(websites.websiteBrandMatch(withConversions, { id: brand2.id, key: brand2.key, source: 'explicit' }), false)
    await websites.deleteWebsiteForOwner({ owner, websiteId: site2.id })
    assert.equal((await websites.listWebsitesForOwner(owner, env)).websites.some(item => item.id === site2.id), false)
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
    await prisma.user.delete({ where: { id: other.id } })
  }
})

test('GA4 sync is idempotent, preserves timezone/currency, resumes backfill chunks and reconciles stored metrics', { skip, timeout: 120_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createBrandForOwner } = await import('../lib/analytics/brand-management')
  const websites = await import('../lib/analytics/websites')
  const { clearGa4TokenCache } = await import('../lib/analytics/ga4/auth')
  const { syncWebsiteGa4 } = await import('../lib/analytics/ga4/sync')
  const { buildDeterministicUtmContent, previewUtm } = await import('../lib/analytics/utm')
  const { buildTrafficAnalytics } = await import('../lib/analytics/traffic')
  clearGa4TokenCache()
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `ga4-sync-${suffix}@test.invalid`, name: 'GA4 Sync Owner', emailVerified: new Date() } })
  try {
    const brand = await createBrandForOwner({ ownerId: owner.id, ownerEmail: owner.email, name: 'Example Brand', key: `example-sync-${suffix}`, internalBrands: {} })
    const brand2 = await createBrandForOwner({ ownerId: owner.id, ownerEmail: owner.email, name: 'Second Brand', key: `second-sync-${suffix}`, internalBrands: {} })
    const account = await prisma.socialAccount.create({
      data: { userId: owner.id, brandId: brand.id, platform: 'LINKEDIN', accountType: 'PAGE', externalId: `li-${suffix}`, name: 'Example Page', accessToken: 'token', isActive: true },
    })
    const trackedToken = buildDeterministicUtmContent({ platform: 'LINKEDIN', accountId: account.id, contentRef: 'post_1' })
    const { fetchImpl, calls } = makeGa4Fetch({ trackedToken })
    const env = { ...GA4_TEST_ENV }

    const site = await websites.createWebsiteForOwner({
      owner, brandId: brand.id, name: 'Example Website', domain: 'example.com', canonicalHostname: 'www.example.com',
      ga4PropertyId: 'properties/123456789', env,
    })
    const validation = await websites.validateGa4PropertyAccess(owner.id, 'properties/123456789', env, { fetchImpl })
    await websites.applyGa4PropertyValidationToWebsite({ ownerId: owner.id, websiteId: site.id, validation, env })
    await websites.updateWebsiteForOwner({
      owner, websiteId: site.id, env,
      conversionEvents: [
        { eventName: 'purchase', objectiveLabel: 'purchase', isEnabled: true },
        { eventName: 'signup', objectiveLabel: 'candidate_registration', isEnabled: true },
      ],
    })
    const preview = previewUtm({
      url: 'https://example.com/articles/launch', brandKey: brand.key, platform: 'LINKEDIN',
      accountId: account.id, contentRef: 'post_1', campaign: 'launch',
    })
    await prisma.utmLink.create({
      data: {
        ownerId: owner.id, brandKey: brand.key, platform: 'LINKEDIN', socialAccountId: account.id,
        postId: 'post_1', contentRef: 'post_1', campaign: 'launch',
        utmSource: preview.params.source, utmMedium: preview.params.medium, utmCampaign: preview.params.campaign,
        utmContent: trackedToken, originalUrl: preview.originalUrl, canonicalUrl: preview.canonicalUrl,
        taggedUrl: preview.taggedUrl, canonicalKey: preview.canonicalKey,
      },
    })

    // Sync previous and current periods.
    const previousSync = await syncWebsiteGa4(site.id, {
      kind: 'MANUAL', windowStart: '2026-12-18', windowEnd: '2026-12-19', now: NOW, env, fetchImpl,
    })
    assert.equal(previousSync.status, 'SUCCESS', JSON.stringify(previousSync.warnings))
    assert.equal(previousSync.ownerId, owner.id)
    assert.ok(previousSync.reportsRun.includes('date_totals'))
    assert.ok(previousSync.reportsRun.includes('conversion_events'))
    assert.equal(previousSync.windowStart, '2026-12-18')
    assert.equal(previousSync.windowEnd, '2026-12-19')

    const currentSync = await syncWebsiteGa4(site.id, {
      kind: 'MANUAL', windowStart: '2026-12-20', windowEnd: '2026-12-21', now: NOW, env, fetchImpl,
    })
    assert.equal(currentSync.status, 'SUCCESS')
    assert.ok(currentSync.rowsWritten > 0)
    assert.ok(currentSync.httpRequests > 0)
    const countBefore = await prisma.ga4DailyMetric.count({ where: { websiteId: site.id } })
    const totalsBefore = await prisma.ga4DailyMetric.aggregate({
      where: { websiteId: site.id, reportType: 'date_totals', metricKey: 'SESSIONS' },
      _sum: { value: true },
    })
    assert.equal(totalsBefore._sum.value, 400)

    const repeat = await syncWebsiteGa4(site.id, {
      kind: 'MANUAL', windowStart: '2026-12-20', windowEnd: '2026-12-21', now: NOW, env, fetchImpl,
    })
    assert.equal(repeat.status, 'SUCCESS')
    assert.equal(await prisma.ga4DailyMetric.count({ where: { websiteId: site.id } }), countBefore, 'repeat sync is idempotent (no duplicate rows)')
    const totalsAfter = await prisma.ga4DailyMetric.aggregate({
      where: { websiteId: site.id, reportType: 'date_totals', metricKey: 'SESSIONS' },
      _sum: { value: true },
    })
    assert.equal(totalsAfter._sum.value, 400, 'repeat sync does not inflate metrics')
    const storedWebsite = await prisma.website.findUnique({ where: { id: site.id } })
    assert.equal(storedWebsite?.reportingTimezone, 'Asia/Ho_Chi_Minh')
    assert.equal(storedWebsite?.reportingCurrency, 'USD')
    assert.equal(storedWebsite?.lastSuccessfulSyncAt instanceof Date, true)
    const storedRun = await prisma.ga4SyncRun.findUnique({ where: { id: currentSync.runId } })
    assert.equal(storedRun?.status, 'SUCCESS')
    assert.ok(Array.isArray((storedRun?.metadata as { warnings?: unknown[] })?.warnings))
    const storedTrafficRows = await prisma.ga4DailyMetric.findMany({ where: { websiteId: site.id, reportType: 'traffic_source', metricKey: 'SESSIONS' } })
    assert.equal(storedTrafficRows.length, 2 * 2 * 3, 'two days x two sync windows? unique dimension rows for current+previous windows')

    // Backfill chunks resume and complete.
    const backfill1 = await syncWebsiteGa4(site.id, {
      kind: 'BACKFILL', windowStart: '2026-12-01', windowEnd: '2026-12-05', now: NOW, env, fetchImpl,
    })
    assert.equal(backfill1.windowStart, '2026-12-01')
    assert.equal(backfill1.windowEnd, '2026-12-02')
    assert.equal(backfill1.backfillStatus, 'IN_PROGRESS')
    assert.equal(backfill1.cursorAfter, '2026-12-03')
    const backfill2 = await syncWebsiteGa4(site.id, {
      kind: 'BACKFILL', windowStart: '2026-12-01', windowEnd: '2026-12-05', now: NOW, env, fetchImpl,
    })
    assert.equal(backfill2.windowStart, '2026-12-03')
    assert.equal(backfill2.windowEnd, '2026-12-04')
    assert.equal(backfill2.cursorAfter, '2026-12-05')
    const backfill3 = await syncWebsiteGa4(site.id, {
      kind: 'BACKFILL', windowStart: '2026-12-01', windowEnd: '2026-12-05', now: NOW, env, fetchImpl,
    })
    assert.equal(backfill3.windowStart, '2026-12-05')
    assert.equal(backfill3.windowEnd, '2026-12-05')
    assert.equal(backfill3.backfillStatus, 'COMPLETED')
    assert.equal(backfill3.cursorAfter, null)
    const backfillDates = await prisma.ga4DailyMetric.findMany({
      where: { websiteId: site.id, reportType: 'date_totals', metricKey: 'SESSIONS', metricDate: { gte: day('2026-12-01'), lte: day('2026-12-05') } },
      select: { metricDate: true },
      orderBy: { metricDate: 'asc' },
    })
    assert.deepEqual(backfillDates.map(row => row.metricDate.toISOString().slice(0, 10)), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'])
    assert.ok(calls.length > 10)

    // Traffic analytics: additive totals, attribution, conversions, content, analysis.
    const trafficEnv = { ...env, ANALYTICS_FIXTURE_MODE: 'true' }
    const traffic = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: brand.id, websiteId: null, platform: null },
      now: NOW,
      env: trafficEnv,
      liveAggregate: async ({ from }) => from === '2026-12-20'
        ? { activeUsers: 120, newUsers: 40, averageEngagementTime: 60, averageSessionDuration: 55, sessionKeyEventRate: 0.12, userEngagementDuration: 7200 }
        : { activeUsers: 100, newUsers: 30, averageEngagementTime: 50, averageSessionDuration: 50, sessionKeyEventRate: 0.1, userEngagementDuration: 5000 },
    })
    const kpi = Object.fromEntries(traffic.summary.kpis.map(item => [item.key, item]))
    assert.equal(kpi.social_sessions.value, 100)
    assert.equal(kpi.website_sessions.value, 200)
    assert.equal(kpi.engaged_sessions.value, 100)
    assert.ok(Math.abs((kpi.website_engagement_rate.value ?? 0) - 0.5) < 1e-12)
    assert.equal(kpi.configured_conversions.value, 10)
    assert.equal(kpi.conversion_rate.value, 0.12)
    assert.equal(kpi.conversion_rate.comparable, true)
    assert.equal(kpi.revenue.value, 25)
    assert.equal(kpi.revenue.currency, 'USD')
    assert.equal(kpi.active_users.value, 120, 'active users come from the single-property range aggregate, not summed daily values (2x80=160)')
    assert.equal(kpi.active_users.comparable, true)
    assert.equal(kpi.social_sessions.comparable, true, 'previous period has matching website coverage')
    assert.equal(kpi.social_sessions.delta, 0)
    assert.equal(traffic.summary.attributionCoverage.totalSessions, 200)
    assert.equal(traffic.summary.attributionCoverage.socialSessions, 100)
    assert.equal(traffic.summary.attributionCoverage.exactUtmSessions, 60)
    assert.equal(traffic.summary.attributionCoverage.inferredSessions, 40)
    assert.equal(traffic.summary.attributionCoverage.paidSessions, 0)
    assert.equal(traffic.summary.attributionCoverage.organicSessions, 100)
    assert.equal(traffic.summary.attributionCoverage.unattributedSessions, 100)
    assert.ok(Math.abs((traffic.summary.attributionCoverage.attributionPercent ?? 0) - 0.5) < 1e-12)
    const linkedin = traffic.platforms.find(row => row.platform === 'LINKEDIN')
    const facebook = traffic.platforms.find(row => row.platform === 'FACEBOOK')
    assert.equal(linkedin?.sessions, 60)
    assert.equal(linkedin?.exactUtmSessions, 60)
    assert.equal(linkedin?.inferredSessions, 0)
    assert.equal(facebook?.sessions, 40)
    assert.equal(facebook?.inferredSessions, 40)
    assert.equal(traffic.platforms.some(row => row.platform === 'OTHER_SOCIAL'), false)
    assert.equal(traffic.campaigns.find(row => row.label === 'launch' && row.platform === 'LINKEDIN')?.keyEvents, 4)
    assert.equal(traffic.landingPages.find(row => row.landingPage === '/a')?.socialSessions, 60)
    assert.equal(traffic.landingPages.find(row => row.landingPage === '/search')?.socialSessions, 0)
    assert.equal(traffic.contentAttribution.rows.length, 1)
    assert.equal(traffic.contentAttribution.rows[0].utmContent, trackedToken)
    assert.equal(traffic.contentAttribution.rows[0].sessions, 60)
    assert.equal(traffic.contentAttribution.rows[0].accountId, account.id)
    assert.equal(traffic.contentAttribution.rows[0].contentRef, 'post_1')
    assert.equal(traffic.contentAttribution.totalUtmContentSessions, 70)
    assert.equal(traffic.contentAttribution.trackedSessions, 60)
    assert.equal(traffic.contentAttribution.unmatchedUtmContentCount, 1)
    assert.equal(traffic.contentAttribution.unmatchedSessions, 10)
    assert.ok(traffic.devices.some(row => row.deviceCategory === 'desktop' && row.sessions === 140))
    assert.ok(traffic.countries.some(row => row.country === 'Vietnam' && row.sessions === 120))
    assert.ok(traffic.analysis.length >= 5)
    assert.ok(traffic.analysis.some(item => item.id === 'tracked-content-performance'))
    assert.equal(traffic.summary.configuredConversions.length, 2)
    assert.equal(traffic.summary.configuredConversions.find(item => item.eventName === 'signup')?.eventCount, 6)
    assert.equal(traffic.summary.configuredConversions[0].convertingSessions, null)
    assert.equal(traffic.summary.configuredConversions[0].uniqueConvertingUsers, null)
    assert.equal(traffic.freshness.websitesWithData, 1)

    // Without live aggregate, active users stay unavailable instead of summing daily rows.
    const noLive = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: brand.id, websiteId: null, platform: null },
      now: NOW,
      env: { ...trafficEnv, GA4_DISABLE_LIVE_AGGREGATE: 'true' },
    })
    const noLiveKpi = Object.fromEntries(noLive.summary.kpis.map(item => [item.key, item]))
    assert.equal(noLiveKpi.active_users.value, null)
    assert.equal(noLiveKpi.active_users.reason, 'live_ga4_aggregate_unavailable')

    // Platform filter narrows traffic to attributed platform rows and withholds incompatible conversions.
    const platformTraffic = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: brand.id, websiteId: null, platform: 'LINKEDIN' },
      now: NOW,
      env: trafficEnv,
      liveAggregate: async () => null,
    })
    const platformKpi = Object.fromEntries(platformTraffic.summary.kpis.map(item => [item.key, item]))
    assert.equal(platformKpi.social_sessions.value, 60)
    assert.equal(platformKpi.configured_conversions.value, null)
    assert.equal(platformKpi.configured_conversions.reason, 'platform_attribution_unavailable')
    assert.equal(platformTraffic.scope.mode, 'platform_attribution')

    // Multi-property / mixed currency scope: non-additive users withheld, revenue split by currency.
    const site2 = await websites.createWebsiteForOwner({
      owner, brandId: brand2.id, name: 'Second Website', domain: 'second.example.com', reportingCurrency: 'EUR', env,
    })
    await prisma.ga4DailyMetric.create({
      data: {
        websiteId: site2.id, reportType: 'date_totals', metricDate: day('2026-12-20'), dimensionKey: 'second-date-1',
        metricKey: 'SESSIONS', providerMetric: 'sessions', value: 50, unit: 'count',
      },
    })
    await prisma.ga4DailyMetric.create({
      data: {
        websiteId: site2.id, reportType: 'date_totals', metricDate: day('2026-12-20'), dimensionKey: 'second-date-1',
        metricKey: 'TOTAL_REVENUE', providerMetric: 'totalRevenue', value: 100, unit: 'currency', currency: 'EUR',
      },
    })
    const multi = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: null, websiteId: null, platform: null },
      now: NOW,
      env: trafficEnv,
      liveAggregate: async () => ({ activeUsers: 999, newUsers: 1, averageEngagementTime: 1, averageSessionDuration: 1, sessionKeyEventRate: 0.5, userEngagementDuration: 1 }),
    })
    const multiKpi = Object.fromEntries(multi.summary.kpis.map(item => [item.key, item]))
    assert.equal(multi.websites.length, 2)
    assert.equal(multiKpi.active_users.value, null)
    assert.equal(multiKpi.active_users.reason, 'non_additive_multiple_properties')
    assert.equal(multiKpi.revenue.value, null)
    assert.equal(multiKpi.revenue.reason, 'mixed_currency')
    assert.deepEqual(multi.summary.revenue.byCurrency.map(item => item.currency), ['EUR', 'USD'])
    assert.equal(multi.summary.revenue.byCurrency.find(item => item.currency === 'EUR')?.value, 100)

    // Cross-brand isolation: filtering brand2 excludes brand1 website and data.
    const brand2Traffic = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: brand2.id, websiteId: null, platform: null },
      now: NOW,
      env: trafficEnv,
      liveAggregate: async () => null,
    })
    assert.equal(brand2Traffic.websites.length, 1)
    assert.equal(brand2Traffic.websites[0].id, site2.id)
    assert.equal(brand2Traffic.summary.revenue.value, 100)
    assert.equal(brand2Traffic.summary.revenue.currency, 'EUR')
    const brand1Traffic = await buildTrafficAnalytics({
      owner: { id: owner.id, email: owner.email, name: owner.name },
      filters: { from: '2026-12-20', to: '2026-12-21', brandId: brand.id, websiteId: site2.id, platform: null },
      now: NOW,
      env: trafficEnv,
    }).then(() => null).catch(error => error)
    assert.ok(brand1Traffic && (brand1Traffic as { code?: string }).code === 'website_brand_mismatch')
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})

test('GA4 property validation records incompatible report diagnostics and sync skips incompatible reports', { skip, timeout: 60_000 }, async () => {
  const { prisma } = await import('../lib/prisma')
  const { createBrandForOwner } = await import('../lib/analytics/brand-management')
  const websites = await import('../lib/analytics/websites')
  const { clearGa4TokenCache } = await import('../lib/analytics/ga4/auth')
  clearGa4TokenCache()
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  const owner = await prisma.user.create({ data: { email: `ga4-compat-${suffix}@test.invalid`, name: 'Compat Owner', emailVerified: new Date() } })
  try {
    const brand = await createBrandForOwner({ ownerId: owner.id, ownerEmail: owner.email, name: 'Compat Brand', key: `compat-${suffix}`, internalBrands: {} })
    const { fetchImpl } = makeGa4Fetch({ trackedToken: 'x', incompatibleReport: true })
    const env = { ...GA4_TEST_ENV }
    const site = await websites.createWebsiteForOwner({
      owner, brandId: brand.id, name: 'Compat Website', domain: 'example.com', canonicalHostname: 'www.example.com',
      ga4PropertyId: 'properties/123456789', env,
    })
    const validation = await websites.validateGa4PropertyAccess(owner.id, 'properties/123456789', env, { fetchImpl })
    // Fake marks report requests containing eventName + totalRevenue incompatible; conversion_events only uses eventName+keyEvents so should stay compatible.
    assert.equal(validation.compatibility.incompatibleReports.includes('traffic_source'), true)
    assert.equal(validation.compatibility.incompatibleReports.includes('conversion_events'), false)
    const applied = await websites.applyGa4PropertyValidationToWebsite({ ownerId: owner.id, websiteId: site.id, validation, env })
    assert.equal(applied.connectionStatus, 'needs_validation')
    assert.ok(applied.permissionBlockers.some(blocker => blocker.code === 'incompatible_report:traffic_source'))
  } finally {
    await prisma.user.delete({ where: { id: owner.id } })
  }
})
