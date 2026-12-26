import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import { InventoryError, updateInventoryRecordForOwner } from '@/lib/analytics/inventory'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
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
    if (Object.keys(body).length === 0) {
      return NextResponse.json({ error: 'No fields to update.' }, { status: 400, headers: NO_STORE })
    }
    const { id } = await context.params
    const record = await updateInventoryRecordForOwner({
      ownerId: owner.id,
      ownerEmail: owner.email,
      recordId: id,
      ...(Object.prototype.hasOwnProperty.call(body, 'brandId') ? { brandId: body.brandId } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'platform') ? { platform: body.platform } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'accountType') ? { accountType: body.accountType } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'displayName') ? { displayName: body.displayName } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'handle') ? { handle: body.handle } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'profileUrl') ? { profileUrl: body.profileUrl } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'providerAccountId') ? { providerAccountId: body.providerAccountId } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'postifyAccountId') ? { postifyAccountId: body.postifyAccountId } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'notes') ? { notes: body.notes } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'isArchived') ? { isArchived: body.isArchived } : {}),
      // Connected-account brand changes require persisted owner verification
      // evidence; inventory-only edits ignore these fields.
      identityVerified: body.identityVerified,
      verificationEvidence: body.verificationEvidence,
    })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({
      record: {
        ...record,
        platform: String(record.platform),
        accountType: String(record.accountType),
      },
    }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`inventory update error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not update inventory record.' }, { status: 500, headers: NO_STORE })
  }
}
