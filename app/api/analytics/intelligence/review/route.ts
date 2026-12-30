import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import {
  IntelligenceServiceError,
  isReviewAction,
  loadReviewHistory,
  loadReviewOutcomes,
  reviewIntelligenceRecommendation,
} from '@/lib/analytics/intelligence/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

async function resolveOwner() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return null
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
  return owner
}

/** GET /api/analytics/intelligence/review — owner review history and outcomes. */
export async function GET() {
  const owner = await resolveOwner()
  if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const [history, outcomes] = await Promise.all([
      loadReviewHistory(owner.id, 80),
      loadReviewOutcomes(owner.id, 80),
    ])
    return NextResponse.json({ ok: true, history, outcomes }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics intelligence review GET error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load review history.' }, { status: 500, headers: NO_STORE })
  }
}

/**
 * POST /api/analytics/intelligence/review — owner marks a recommendation as
 * REVIEWED/ACCEPTED/REJECTED/DISMISSED/COMPLETED. Review state only: it never
 * publishes, schedules, changes permissions, or modifies scoring weights.
 */
export async function POST(req: NextRequest) {
  const owner = await resolveOwner()
  if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400, headers: NO_STORE })
  }
  const input = body as Record<string, unknown>
  const recommendationId = typeof input.recommendationId === 'string' ? input.recommendationId.trim() : ''
  const actionRaw = typeof input.action === 'string'
    ? input.action.trim().toUpperCase()
    : typeof input.status === 'string' ? input.status.trim().toUpperCase() : ''
  const note = typeof input.note === 'string' ? input.note.slice(0, 1000) : null
  if (!recommendationId) {
    return NextResponse.json({ error: 'recommendationId is required.' }, { status: 400, headers: NO_STORE })
  }
  if (!isReviewAction(actionRaw)) {
    return NextResponse.json({
      error: 'Invalid review action. Use REVIEWED, ACCEPTED, REJECTED, DISMISSED or COMPLETED.',
    }, { status: 400, headers: NO_STORE })
  }
  try {
    const result = await reviewIntelligenceRecommendation({
      owner,
      recommendationId,
      action: actionRaw,
      note,
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof IntelligenceServiceError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics intelligence review POST error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not save recommendation review.' }, { status: 500, headers: NO_STORE })
  }
}
