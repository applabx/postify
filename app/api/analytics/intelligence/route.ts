import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { IntelligenceQueryError } from '@/lib/analytics/intelligence/loader'
import {
  IntelligenceServiceError,
  buildIntelligenceSnapshot,
  parseIntelligenceFilters,
} from '@/lib/analytics/intelligence/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/analytics/intelligence — signed-in owner deterministic social
 * intelligence and content opportunity snapshot. Read-only: generates
 * evidence-backed recommendations and never publishes or changes schedules.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  let owner = {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  }
  if (!owner.email) {
    owner = await prisma.user.findUnique({
      where: { id: owner.id },
      select: { id: true, email: true, name: true },
    }) ?? owner
  }
  try {
    const snapshot = await buildIntelligenceSnapshot({
      owner,
      filters: parseIntelligenceFilters(req.nextUrl.searchParams),
    })
    return NextResponse.json(snapshot, {
      headers: {
        ...NO_STORE,
        'X-Intelligence-Cache': snapshot.performance.cacheStatus ?? 'MISS',
        'Server-Timing': `intelligence;dur=${snapshot.performance.buildDurationMs}`,
      },
    })
  } catch (error) {
    if (error instanceof IntelligenceQueryError || error instanceof IntelligenceServiceError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics intelligence route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not build intelligence snapshot.' }, { status: 500, headers: NO_STORE })
  }
}
