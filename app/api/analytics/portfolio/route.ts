import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { buildPortfolioResponse } from '@/lib/analytics/portfolio'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const sp = req.nextUrl.searchParams
    const result = await buildPortfolioResponse(owner, {
      brandId: sp.get('brandId'),
      platform: sp.get('platform'),
      status: sp.get('status'),
      page: Number(sp.get('page') ?? 1),
      pageSize: Number(sp.get('pageSize') ?? 25),
      includeArchived: sp.get('includeArchived') === 'true',
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    console.error(`portfolio route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load account portfolio.' }, { status: 500, headers: NO_STORE })
  }
}
