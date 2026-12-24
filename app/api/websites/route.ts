import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  createWebsiteForOwner,
  listWebsitesForOwner,
  WebsiteError,
} from '@/lib/analytics/websites'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/websites — owner-scoped multi-brand website registry + GA4 auth
// diagnostics. Never returns credentials or tokens.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const result = await listWebsitesForOwner(owner)
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    console.error(`websites list error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load websites.' }, { status: 500, headers: NO_STORE })
  }
}

// POST /api/websites — create an owner-verified website mapping. Websites are
// never inferred from domains and each canonical hostname/GA4 property is
// unique per owner to prevent duplicate property aggregation.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const website = await createWebsiteForOwner({
      owner,
      brandId: body.brandId,
      brandKey: body.brandKey,
      name: body.name,
      domain: body.domain,
      canonicalHostname: body.canonicalHostname,
      ga4PropertyId: body.ga4PropertyId,
      reportingTimezone: body.reportingTimezone,
      reportingCurrency: body.reportingCurrency,
      conversionEvents: body.conversionEvents,
    })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({ website }, { status: 201, headers: NO_STORE })
  } catch (error) {
    if (error instanceof WebsiteError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`website create error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not create website.' }, { status: 500, headers: NO_STORE })
  }
}
