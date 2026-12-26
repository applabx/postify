import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  createInventoryRecordForOwner,
  InventoryError,
} from '@/lib/analytics/inventory'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const includeArchived = req.nextUrl.searchParams.get('includeArchived') === 'true'
    const records = await prisma.accountInventory.findMany({
      where: { ownerId: session.user.id, ...(includeArchived ? {} : { isArchived: false }) },
      select: {
        id: true, brandId: true, platform: true, accountType: true, displayName: true,
        handle: true, profileUrl: true, providerAccountId: true, postifyAccountId: true,
        notes: true, isArchived: true, createdAt: true, updatedAt: true,
        postifyAccount: { select: { id: true, name: true, handle: true, externalId: true } },
      },
      orderBy: [{ isArchived: 'asc' }, { displayName: 'asc' }, { id: 'asc' }],
    })
    return NextResponse.json({
      records: records.map(record => ({
        ...record,
        platform: String(record.platform),
        accountType: String(record.accountType),
      })),
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`inventory list error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load account inventory.' }, { status: 500, headers: NO_STORE })
  }
}

export async function POST(req: NextRequest) {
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
    const record = await createInventoryRecordForOwner({
      ownerId: owner.id,
      ownerEmail: owner.email,
      brandId: body.brandId,
      platform: body.platform,
      accountType: body.accountType,
      displayName: body.displayName,
      handle: body.handle,
      profileUrl: body.profileUrl,
      providerAccountId: body.providerAccountId,
      postifyAccountId: body.postifyAccountId,
      notes: body.notes,
      isArchived: body.isArchived,
      // Connected-account brand changes require persisted owner verification
      // evidence; unlinked inventory records ignore these fields.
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
    }, { status: 201, headers: NO_STORE })
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`inventory create error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not create inventory record.' }, { status: 500, headers: NO_STORE })
  }
}
