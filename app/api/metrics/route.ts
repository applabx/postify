import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { renderMetrics } from '@/lib/metrics'
import { constantTimeEquals, extractBearer } from '@/lib/cron-auth'
import { getClientIp } from '@/lib/client-ip'

// GET /api/metrics — Prometheus scrape endpoint.
//
// Not public: metrics describe internals (queue depth, failure counts) and an
// unauthenticated endpoint is an information leak. Access is granted by:
//   1. `Authorization: Bearer $METRICS_TOKEN` (preferred — scrapers send it), or
//   2. a signed-in ADMIN session, or
//   3. a client IP listed in `METRICS_ALLOW_IPS` (comma separated), for scrapers
//      that cannot set headers.
// When `METRICS_TOKEN` and `METRICS_ALLOW_IPS` are both unset the endpoint is
// hidden (404) rather than exposed.
export const dynamic = 'force-dynamic'

function allowedByIp(req: NextRequest): boolean {
  const list = (process.env.METRICS_ALLOW_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (list.length === 0) return false
  const ip = getClientIp(req.headers)
  return list.includes(ip)
}

export async function GET(req: NextRequest) {
  const expected = process.env.METRICS_TOKEN
  let authorised = false

  if (expected) {
    const provided = extractBearer(req.headers.get('authorization'))
    if (provided && constantTimeEquals(provided, expected)) authorised = true
  }

  if (!authorised && allowedByIp(req)) authorised = true

  if (!authorised) {
    // Admin sessions may inspect metrics from the UI/CLI without the token.
    // A session lookup can fail outside a request scope (tests, CLI) — that must
    // not turn into a 500.
    try {
      const session = await getServerSession(authOptions)
      if (session?.user?.role === 'ADMIN') authorised = true
    } catch {
      /* no session context */
    }
  }

  if (!authorised) {
    if (!expected && !process.env.METRICS_ALLOW_IPS) {
      return new NextResponse('Not found', { status: 404 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await renderMetrics()
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[Metrics] render failed:', err)
    return NextResponse.json({ error: 'metrics unavailable' }, { status: 500 })
  }
}
