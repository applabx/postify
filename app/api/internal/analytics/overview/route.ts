import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { constantTimeEquals, extractBearer } from '@/lib/cron-auth'
import { safeError } from '@/lib/safe-error'
import { allowedInternalBrandAccountIds, parseInternalBrands } from '@/lib/analytics/brands'
import { AnalyticsQueryError, parseDashboardFilters } from '@/lib/analytics/dashboard'
import { getDashboardDataCached } from '@/lib/analytics/cache'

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
 * GET /api/internal/analytics/overview — read-only, service-authenticated
 * analytics for one OpenClaw brand allowlisted in POSTIFY_INTERNAL_BRANDS.
 * Never returns tokens/secrets; fails closed when not configured.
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
      ...parseDashboardFilters(req.nextUrl.searchParams),
      brandId,
    }
    const result = await getDashboardDataCached({
      owner,
      filters,
      allowedAccountIds,
      restrictOptionsToScope: true,
    })
    return NextResponse.json({
      ok: true,
      brandId,
      ...result.data,
    }, {
      headers: {
        ...NO_STORE,
        'X-Analytics-Cache': result.cacheStatus + (result.cacheSource ? `-${result.cacheSource}` : ''),
      },
    })
  } catch (error) {
    if (error instanceof AnalyticsQueryError) {
      return NextResponse.json({ ok: false, error: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`internal analytics route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error' }, { status: 500, headers: NO_STORE })
  }
}
