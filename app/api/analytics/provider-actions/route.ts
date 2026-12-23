import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { buildProviderActionCenter } from '@/lib/analytics/action-center'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const result = await buildProviderActionCenter(owner)
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    console.error(`provider action center error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load provider permission center.' }, { status: 500, headers: NO_STORE })
  }
}
