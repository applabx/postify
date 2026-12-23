import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import {
  ContentAnalyticsError,
  getContentAnalyticsCached,
  parseContentFilters,
} from '@/lib/analytics/content-analytics'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/content — paginated, filterable content workspace over
// AnalyticsContent/ContentMetricSnapshot with deterministic descriptive
// analysis. Owner-scoped; never returns tokens or credentials.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  const owner = {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  }
  try {
    const filters = parseContentFilters(req.nextUrl.searchParams)
    const result = await getContentAnalyticsCached(owner, filters)
    return NextResponse.json(result.data, {
      headers: {
        ...NO_STORE,
        'X-Analytics-Cache': result.cacheStatus + (result.cacheSource ? `-${result.cacheSource}` : ''),
      },
    })
  } catch (error) {
    if (error instanceof ContentAnalyticsError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics content route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load content analytics.' }, { status: 500, headers: NO_STORE })
  }
}
