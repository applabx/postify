import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { AnalyticsQueryError, parseDashboardFilters } from '@/lib/analytics/dashboard'
import { getDashboardDataCached } from '@/lib/analytics/cache'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics — executive analytics dashboard for the signed-in owner.
// Provider metrics are normalized and missing data is returned as null, never 0.
export async function GET(req: NextRequest) {
  const requestStart = Date.now()
  const session = await getServerSession(authOptions)
  const authMs = Date.now() - requestStart
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const userId = session.user.id
  // JWT session already includes identity; avoid an extra database round-trip
  // on the hot dashboard path (fallback to DB only if identity is missing).
  let owner = {
    id: userId,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  }
  if (!owner.email) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    })
    if (user) owner = user
  }
  try {
    const filters = parseDashboardFilters(req.nextUrl.searchParams)
    const dataStart = Date.now()
    const result = await getDashboardDataCached({ owner, filters })
    const dataMs = Date.now() - dataStart
    return NextResponse.json(result.data, {
      headers: {
        ...NO_STORE,
        'X-Analytics-Cache': result.cacheStatus + (result.cacheSource ? `-${result.cacheSource}` : ''),
        'X-Analytics-Cache-Age': String(result.ageSeconds),
        'X-Analytics-Cache-Stale': result.cacheStatus === 'STALE' ? '1' : '0',
        ...(result.freshUntil ? { 'X-Analytics-Cache-Fresh-Until': result.freshUntil } : {}),
        'Server-Timing': `auth;dur=${authMs}, data;dur=${dataMs}, cache;desc=${result.cacheStatus}, total;dur=${Date.now() - requestStart}`,
      },
    })
  } catch (error) {
    if (error instanceof AnalyticsQueryError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load analytics.' }, { status: 500, headers: NO_STORE })
  }
}
