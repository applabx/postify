import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  deleteGa4OAuthConnection,
  getGa4AuthStatus,
  GA4_READONLY_SCOPE,
} from '@/lib/analytics/ga4/auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/ga4/connection — read-only authorization diagnostics.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const auth = await getGa4AuthStatus(session.user.id)
    return NextResponse.json({
      auth,
      requiredScopes: [GA4_READONLY_SCOPE],
      connectPath: '/api/oauth/ga4/start',
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`GA4 connection status error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load GA4 connection status.' }, { status: 500, headers: NO_STORE })
  }
}

// DELETE /api/analytics/ga4/connection — disconnect stored OAuth refresh token.
export async function DELETE() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  try {
    await deleteGa4OAuthConnection(session.user.id)
    await invalidateAnalyticsCache(session.user.id).catch(() => {})
    const auth = await getGa4AuthStatus(session.user.id)
    return NextResponse.json({ ok: true, auth }, { headers: NO_STORE })
  } catch (error) {
    console.error(`GA4 disconnect error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not disconnect GA4 authorization.' }, { status: 500, headers: NO_STORE })
  }
}
