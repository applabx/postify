import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { rateLimitAsync } from '@/lib/rate-limit'
import { AnalyticsSyncError } from '@/lib/analytics/sync'
import { getBackfillProgress, runBackfillAction } from '@/lib/analytics/backfill'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const sp = req.nextUrl.searchParams
    const result = await getBackfillProgress(owner, {
      brandId: sp.get('brandId'),
      platform: sp.get('platform'),
      accountId: sp.get('accountId'),
      status: sp.get('status'),
      page: Number(sp.get('page') ?? 1),
      pageSize: Number(sp.get('pageSize') ?? 25),
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof AnalyticsSyncError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`backfill progress error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load backfill progress.' }, { status: 500, headers: NO_STORE })
  }
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  const limit = await rateLimitAsync(`analytics-backfill:${session.user.id}`, { windowMs: 60_000, max: 10 })
  if (!limit.allowed) return NextResponse.json({ error: 'Too many backfill requests. Try again in a minute.' }, { status: 429, headers: NO_STORE })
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
    const action = body.action === 'start' || body.action === 'resume' || body.action === 'cancel' ? body.action : null
    if (!action) return NextResponse.json({ error: 'action must be start, resume or cancel.' }, { status: 400, headers: NO_STORE })
    const str = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null
    const result = await runBackfillAction({
      owner,
      action,
      accountId: str(body.accountId),
      brandId: str(body.brandId),
      platform: str(body.platform),
      from: str(body.from),
      to: str(body.to),
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof AnalyticsSyncError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`backfill action error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not run historical backfill action.' }, { status: 503, headers: NO_STORE })
  }
}
