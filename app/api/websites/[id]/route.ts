import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  deleteWebsiteForOwner,
  updateWebsiteForOwner,
  WebsiteError,
} from '@/lib/analytics/websites'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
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
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const website = await updateWebsiteForOwner({
      owner,
      websiteId: id,
      brandId: body.brandId,
      brandKey: body.brandKey,
      name: body.name,
      domain: body.domain,
      canonicalHostname: body.canonicalHostname,
      ga4PropertyId: body.ga4PropertyId,
      reportingTimezone: body.reportingTimezone,
      reportingCurrency: body.reportingCurrency,
      conversionEvents: body.conversionEvents,
      isActive: body.isActive,
    })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({ website }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof WebsiteError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`website update error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not update website.' }, { status: 500, headers: NO_STORE })
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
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
    await deleteWebsiteForOwner({ owner, websiteId: id })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({ ok: true }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof WebsiteError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`website delete error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not delete website.' }, { status: 500, headers: NO_STORE })
  }
}
