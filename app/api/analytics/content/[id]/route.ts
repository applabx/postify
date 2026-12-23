import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import { ContentAnalyticsError, getContentDetailForOwner } from '@/lib/analytics/content-analytics'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/content/[id] — individual content detail with latest
// provider metric snapshots, original publication link and origin labels.
export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const { id } = await context.params
    const result = await getContentDetailForOwner({
      id: session.user.id,
      email: session.user.email ?? null,
    }, id)
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof ContentAnalyticsError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`analytics content detail error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load content detail.' }, { status: 500, headers: NO_STORE })
  }
}
