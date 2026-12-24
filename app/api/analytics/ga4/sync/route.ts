import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { rateLimitAsync, rateLimitKey, RATE_LIMITS } from '@/lib/rate-limit'
import {
  cancelGa4Backfill,
  Ga4SyncError,
  getGa4SyncOverview,
} from '@/lib/analytics/ga4/sync'
import { enqueueGa4Sync } from '@/lib/analytics/queue'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/ga4/sync — GA4 sync/backfill progress and authorization.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const overview = await getGa4SyncOverview(session.user.id)
    return NextResponse.json(overview, { headers: NO_STORE })
  } catch (error) {
    console.error(`GA4 sync overview error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load GA4 sync status.' }, { status: 500, headers: NO_STORE })
  }
}

// POST /api/analytics/ga4/sync — queue daily incremental or resumable
// historical backfill sync for an owner website, or cancel a backfill.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  const rl = await rateLimitAsync(rateLimitKey(session.user.id, 'api'), RATE_LIMITS.api)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many GA4 sync requests. Please wait before retrying.' }, { status: 429, headers: { ...NO_STORE, 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } })
  }
  try {
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const websiteId = typeof body.websiteId === 'string' ? body.websiteId.trim() : ''
    if (!websiteId) return NextResponse.json({ error: 'websiteId is required.' }, { status: 400, headers: NO_STORE })
    const website = await prisma.website.findFirst({
      where: { id: websiteId, ownerId: session.user.id },
      select: { id: true, name: true, ga4PropertyId: true, isActive: true },
    })
    if (!website) return NextResponse.json({ error: 'Website not found.' }, { status: 404, headers: NO_STORE })
    if (body.action === 'cancel') {
      await cancelGa4Backfill(session.user.id, website.id)
      return NextResponse.json({ ok: true, cancelled: true }, { headers: NO_STORE })
    }
    if (!website.ga4PropertyId) {
      return NextResponse.json({ error: 'Map a GA4 property to this website before syncing.', code: 'ga4_property_not_mapped' }, { status: 400, headers: NO_STORE })
    }
    const modeRaw = typeof body.mode === 'string' ? body.mode.toUpperCase() : 'INCREMENTAL'
    if (!['INCREMENTAL', 'BACKFILL', 'MANUAL'].includes(modeRaw)) {
      return NextResponse.json({ error: 'mode must be INCREMENTAL, BACKFILL or MANUAL.' }, { status: 400, headers: NO_STORE })
    }
    const windowStart = typeof body.from === 'string' ? body.from.trim() : undefined
    const windowEnd = typeof body.to === 'string' ? body.to.trim() : undefined
    if (modeRaw === 'BACKFILL' && ((windowStart && !/^\d{4}-\d{2}-\d{2}$/.test(windowStart)) || (windowEnd && !/^\d{4}-\d{2}-\d{2}$/.test(windowEnd)))) {
      return NextResponse.json({ error: 'from/to must be YYYY-MM-DD dates.' }, { status: 400, headers: NO_STORE })
    }
    const queued = await enqueueGa4Sync(website.id, {
      mode: modeRaw as 'INCREMENTAL' | 'BACKFILL' | 'MANUAL',
      windowStart,
      windowEnd,
    })
    return NextResponse.json({ ok: true, queued: true, jobId: queued.jobId, websiteId: website.id, mode: modeRaw }, { status: 202, headers: NO_STORE })
  } catch (error) {
    if (error instanceof Ga4SyncError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`GA4 sync enqueue error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not queue GA4 synchronization.' }, { status: 500, headers: NO_STORE })
  }
}
