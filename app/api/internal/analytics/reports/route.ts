import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { constantTimeEquals, extractBearer } from '@/lib/cron-auth'
import { safeError } from '@/lib/safe-error'
import { allowedInternalBrandAccountIds, parseInternalBrands } from '@/lib/analytics/brands'
import { AnalyticsQueryError } from '@/lib/analytics/dashboard'
import { buildAnalyticsReport, isReportPreset, type ReportPreset } from '@/lib/analytics/reports'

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
 * GET /api/internal/analytics/reports — read-only, service-authenticated
 * daily/weekly/monthly executive report for one allowlisted OpenClaw brand.
 * Generates no side effects and never sends email/Telegram or returns secrets.
 */
export async function GET(req: NextRequest) {
  const authError = authorizeService(req.headers.get('authorization'))
  if (authError) return authError

  const brandId = req.nextUrl.searchParams.get('brandId')?.trim()
  if (!brandId) {
    return NextResponse.json({ ok: false, error: 'brand_required' }, { status: 400, headers: NO_STORE })
  }
  const presetRaw = req.nextUrl.searchParams.get('preset')?.trim() || 'daily'
  if (!isReportPreset(presetRaw)) {
    return NextResponse.json({ ok: false, error: 'invalid_report_preset' }, { status: 400, headers: NO_STORE })
  }
  const preset: ReportPreset = presetRaw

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
    const report = await buildAnalyticsReport({
      owner,
      preset,
      brandId,
      allowedAccountIds,
    })
    return NextResponse.json({ ok: true, brandId, preset, report }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof AnalyticsQueryError) {
      return NextResponse.json({ ok: false, error: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`internal analytics reports route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error' }, { status: 500, headers: NO_STORE })
  }
}
