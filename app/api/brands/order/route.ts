import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import {
  BrandManagementError,
  reorderBrandsForOwner,
} from '@/lib/analytics/brand-management'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// PATCH /api/brands/order — persist custom owner-scoped brand ordering.
export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const body = await req.json().catch(() => null) as { brandIds?: unknown } | null
    if (!body || body.brandIds === undefined) {
      return NextResponse.json({ error: 'brandIds is required.' }, { status: 400, headers: NO_STORE })
    }
    const result = await reorderBrandsForOwner({
      ownerId: session.user.id,
      ownerEmail: session.user.email,
      brandIds: body.brandIds,
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand reorder error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not reorder brands.' }, { status: 500, headers: NO_STORE })
  }
}
