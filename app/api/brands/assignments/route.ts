import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { listBrandAssignmentAuditsForOwner } from '@/lib/analytics/brand-management'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/brands/assignments — owner-scoped audit trail of owner-confirmed
// account brand assignments with persisted identity-verification evidence.
export async function GET(req: NextRequest) {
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
    const sp = req.nextUrl.searchParams
    const accountId = (sp.get('accountId') || '').trim()
    const brandId = (sp.get('brandId') || '').trim()
    if (accountId.length > 128 || brandId.length > 128) {
      return NextResponse.json({ error: 'Filter value is too long.' }, { status: 400, headers: NO_STORE })
    }
    const limitRaw = sp.get('limit')
    const limit = limitRaw === null ? 25 : Number(limitRaw)
    const result = await listBrandAssignmentAuditsForOwner({
      ownerId: owner.id,
      accountId: accountId || null,
      brandId: brandId || null,
      limit: Number.isFinite(limit) ? limit : 25,
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    console.error(`brand assignment audit error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load brand assignment audit.' }, { status: 500, headers: NO_STORE })
  }
}
