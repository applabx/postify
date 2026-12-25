import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { loadBrandPortfolio } from '@/lib/brand-portfolio'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/brands/portfolio — real production brand portfolio metrics.
// Read-only owner-scoped projection over existing Brand/SocialAccount/AccountInventory
// plus the authoritative OpenClaw allowlist. Never assigns accounts.
export async function GET() {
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
    const portfolio = await loadBrandPortfolio(owner)
    return NextResponse.json(portfolio, { headers: NO_STORE })
  } catch (error) {
    console.error(`brand portfolio error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load brand portfolio.' }, { status: 500, headers: NO_STORE })
  }
}
