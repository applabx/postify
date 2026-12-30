import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { constantTimeEquals, extractBearer } from '@/lib/cron-auth'
import { safeError } from '@/lib/safe-error'
import { allowedInternalBrandAccountIds, parseInternalBrands } from '@/lib/analytics/brands'
import { IntelligenceQueryError } from '@/lib/analytics/intelligence/loader'
import {
  IntelligenceServiceError,
  buildIntelligenceSnapshot,
  parseIntelligenceFilters,
} from '@/lib/analytics/intelligence/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

function authorizeService(authorization: string | null): NextResponse | null {
  const expected = process.env.POSTIFY_INTERNAL_SERVICE_SECRET?.trim()
  if (!expected) {
    return NextResponse.json({ ok: false, error: 'internal_analytics_not_configured' }, { status: 503, headers: NO_STORE })
  }
  const bearer = extractBearer(authorization)
  if (!bearer || !constantTimeEquals(bearer, expected)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401, headers: NO_STORE })
  }
  return null
}

/**
 * GET /api/internal/analytics/intelligence?brandId=... — read-only,
 * service-authenticated intelligence for one OpenClaw brand allowlisted in
 * POSTIFY_INTERNAL_BRANDS. Strictly brand-scoped, never returns sibling brand
 * data, credentials or publishing tokens, and never grants publishing actions.
 */
export async function GET(req: NextRequest) {
  const authError = authorizeService(req.headers.get('authorization'))
  if (authError) return authError

  const brandId = req.nextUrl.searchParams.get('brandId')?.trim()
  if (!brandId) {
    return NextResponse.json({ ok: false, error: 'brand_required' }, { status: 400, headers: NO_STORE })
  }
  const brands = parseInternalBrands()
  const brand = brands[brandId]
  if (!brand || !brand.ownerEmail) {
    return NextResponse.json({ ok: false, error: 'brand_not_authorized' }, { status: 403, headers: NO_STORE })
  }
  try {
    const owner = await prisma.user.findFirst({
      where: { email: { equals: brand.ownerEmail, mode: 'insensitive' } },
      select: { id: true, email: true, name: true },
    })
    if (!owner) {
      return NextResponse.json({ ok: false, error: 'brand_owner_not_found' }, { status: 404, headers: NO_STORE })
    }
    const ownerAccounts = await prisma.socialAccount.findMany({
      where: { userId: owner.id },
      select: { id: true, userId: true, externalId: true },
    })
    const allowedAccountIds = allowedInternalBrandAccountIds(owner.id, ownerAccounts, brand)
    const filters = {
      ...parseIntelligenceFilters(req.nextUrl.searchParams),
      brandId,
    }
    const snapshot = await buildIntelligenceSnapshot({
      owner,
      filters,
      allowedAccountIds,
      restrictOptionsToScope: true,
    })
    const pulse = {
      opportunities: snapshot.opportunities,
      repurposing: snapshot.repurposing,
      topics: snapshot.topics,
    }
    const relay = {
      distributionRecommendations: snapshot.opportunities.filter(item =>
        item.opportunityType === 'DISTRIBUTION_TIME_WINDOW' || item.opportunityType === 'CROSS_PLATFORM_GAP',
      ),
      timeFormat: snapshot.timeFormat,
      growth: snapshot.growth,
    }
    const friday = {
      blockers: snapshot.growth.accountSignals.filter(signal => signal.signal !== 'healthy'),
      coverage: snapshot.coverage,
      reviewCounts: snapshot.overview.reviewCounts,
      anomalies: snapshot.anomalies,
    }
    const sunny = {
      overview: snapshot.overview,
      scoring: snapshot.scoring,
      ai: snapshot.ai,
      scope: snapshot.scope,
      period: snapshot.period,
    }
    return NextResponse.json({
      ok: true,
      brandId,
      readOnly: true,
      publishingGranted: false,
      generatedAt: snapshot.generatedAt,
      dataOrigin: snapshot.dataOrigin,
      period: snapshot.period,
      scope: snapshot.scope,
      coverage: snapshot.coverage,
      overview: snapshot.overview,
      opportunities: snapshot.opportunities,
      repurposing: snapshot.repurposing,
      topics: snapshot.topics,
      timeFormat: snapshot.timeFormat,
      growth: snapshot.growth,
      anomalies: snapshot.anomalies,
      scoring: snapshot.scoring,
      ai: snapshot.ai,
      reviewHistory: snapshot.reviewHistory,
      reviewOutcomes: snapshot.reviewOutcomes,
      performance: snapshot.performance,
      views: { pulse, relay, friday, sunny },
    }, {
      headers: {
        ...NO_STORE,
        'X-Analytics-Cache': snapshot.performance.cacheStatus ?? 'MISS',
      },
    })
  } catch (error) {
    if (error instanceof IntelligenceQueryError || error instanceof IntelligenceServiceError) {
      return NextResponse.json({ ok: false, error: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`internal analytics intelligence route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error' }, { status: 500, headers: NO_STORE })
  }
}
