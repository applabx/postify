import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import {
  assignAccountBrandForOwner,
  assignAccountsBrandForOwner,
  BrandManagementError,
} from '@/lib/analytics/brand-management'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// PATCH /api/brands/assign — assign an owned social account to an owned brand
// (or unassign it). Connected-account changes require `identityVerified: true`
// plus human-readable `verificationEvidence`, which is persisted in the
// append-only BrandAssignmentAudit table with the confirming owner snapshot.
// This changes brand grouping only; publishing destinations, credentials and
// OpenClaw mapping locks are untouched.
export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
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
    const brandIdRaw = body.brandId
    const brandId = brandIdRaw === null || brandIdRaw === '' ? null : (typeof brandIdRaw === 'string' ? brandIdRaw.trim() : undefined)
    if (brandId === undefined) {
      return NextResponse.json({ error: 'brandId must be a brand id or null.' }, { status: 400, headers: NO_STORE })
    }
    if (body.accountIds !== undefined || body.inventoryIds !== undefined) {
      const result = await assignAccountsBrandForOwner({
        ownerId: owner.id,
        ownerEmail: owner.email,
        accountIds: body.accountIds,
        inventoryIds: body.inventoryIds,
        brandId: brandId || null,
        identityVerified: body.identityVerified,
        verificationEvidence: body.verificationEvidence,
      })
      return NextResponse.json(result, { headers: NO_STORE })
    }
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
    if (!accountId) {
      return NextResponse.json({ error: 'accountId or accountIds is required.' }, { status: 400, headers: NO_STORE })
    }
    const result = await assignAccountBrandForOwner({
      ownerId: owner.id,
      ownerEmail: owner.email,
      accountId,
      brandId,
      identityVerified: body.identityVerified,
      verificationEvidence: body.verificationEvidence,
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand assign error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not assign account brand.' }, { status: 500, headers: NO_STORE })
  }
}
