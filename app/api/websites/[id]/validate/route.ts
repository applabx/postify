import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  applyGa4PropertyValidationToWebsite,
  validateGa4PropertyAccess,
  WebsiteError,
} from '@/lib/analytics/websites'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/websites/[id]/validate — read-only GA4 property identity check:
// Admin API property metadata + web data streams + existing key events and
// Data API metric/dimension compatibility validation. Never modifies GA4.
export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const { id } = await context.params
    const website = await prisma.website.findFirst({
      where: { id, ownerId: owner.id },
      select: { id: true, ga4PropertyId: true },
    })
    if (!website) return NextResponse.json({ error: 'Website not found.' }, { status: 404, headers: NO_STORE })
    if (!website.ga4PropertyId) {
      return NextResponse.json({ error: 'Map a GA4 property to this website before validating.', code: 'ga4_property_not_mapped' }, { status: 400, headers: NO_STORE })
    }
    const validation = await validateGa4PropertyAccess(owner.id, website.ga4PropertyId)
    const updated = await applyGa4PropertyValidationToWebsite({
      ownerId: owner.id,
      websiteId: website.id,
      validation,
    })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({
      website: updated,
      validation: {
        propertyId: validation.propertyId,
        propertyName: validation.propertyName,
        accountName: validation.accountName,
        reportingTimezone: validation.reportingTimezone,
        reportingCurrency: validation.reportingCurrency,
        streams: validation.streams,
        keyEvents: validation.keyEvents,
        compatibility: validation.compatibility,
        propertyVerifiedHostnames: validation.propertyVerifiedHostnames,
        httpRequests: validation.httpRequests,
      },
    }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof WebsiteError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`website validate error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not validate GA4 property.' }, { status: 500, headers: NO_STORE })
  }
}
