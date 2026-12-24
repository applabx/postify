import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { getGa4AuthStatus, Ga4Error } from '@/lib/analytics/ga4/auth'
import { listGa4Properties } from '@/lib/analytics/ga4/client'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/ga4/properties — discover GA4 properties accessible to
// the owner's read-only credential. Returns authorization diagnostics when not
// configured; never returns credentials/tokens.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const auth = await getGa4AuthStatus(owner.id)
    if (!auth.configured) {
      return NextResponse.json({ configured: false, properties: [], auth }, { headers: NO_STORE })
    }
    const result = await listGa4Properties(owner.id)
    return NextResponse.json({
      configured: true,
      properties: result.properties,
      warnings: result.warnings,
      httpRequests: result.httpRequests,
      auth,
    }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof Ga4Error) {
      return NextResponse.json({ error: error.message, code: error.code, retryable: error.retryable }, { status: error.status >= 400 && error.status < 500 ? error.status : 502, headers: NO_STORE })
    }
    console.error(`GA4 property discovery error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not discover GA4 properties.' }, { status: 500, headers: NO_STORE })
  }
}
