import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import {
  getTrafficAnalyticsCached,
  parseTrafficFilters,
  TrafficAnalyticsError,
} from '@/lib/analytics/traffic'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/traffic — website traffic, social attribution,
// configured conversions and deterministic descriptive analysis. Owner-scoped.
export async function GET(req: NextRequest) {
  const requestStart = Date.now()
  const session = await getServerSession(authOptions)
  const authMs = Date.now() - requestStart
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const owner = {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  }
  try {
    const filters = parseTrafficFilters(req.nextUrl.searchParams)
    const dataStart = Date.now()
    const result = await getTrafficAnalyticsCached(owner, filters)
    const dataMs = Date.now() - dataStart
    return NextResponse.json(result.data, {
      headers: {
        ...NO_STORE,
        'X-Analytics-Cache': result.cacheStatus + (result.cacheSource ? `-${result.cacheSource}` : ''),
        'Server-Timing': `auth;dur=${authMs}, data;dur=${dataMs}, total;dur=${Date.now() - requestStart}`,
      },
    })
  } catch (error) {
    if (error instanceof TrafficAnalyticsError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics traffic route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load traffic analytics.' }, { status: 500, headers: NO_STORE })
  }
}
