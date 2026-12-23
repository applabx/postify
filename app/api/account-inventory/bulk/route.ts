import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import { bulkRegisterConnectedAccountsForOwner, InventoryError } from '@/lib/analytics/inventory'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/account-inventory/bulk — register owned connected accounts in the
// account inventory, reusing existing unlinked records by provider identity
// and skipping archived rows. Never creates SocialAccount or metric rows.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  try {
    const body = await req.json().catch(() => ({})) as Record<string, unknown>
    const result = await bulkRegisterConnectedAccountsForOwner({
      ownerId: session.user.id,
      accountIds: body.accountIds,
    })
    await invalidateAnalyticsCache(session.user.id).catch(() => {})
    return NextResponse.json({ ok: true, result }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`inventory bulk register error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not bulk register connected accounts.' }, { status: 500, headers: NO_STORE })
  }
}
