import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { mediaConfiguration, platformConfiguration } from '@/lib/platform-config'

// GET /api/accounts — list all connected social accounts for the user
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const showReconnect = req.nextUrl.searchParams.get('includeReconnect') === 'true'
  const records = await prisma.socialAccount.findMany({
    where: {
      userId: session.user.id,
      OR: showReconnect ? [{ isActive: true }, { isActive: false, tokenExpiry: new Date(0) }] : [{ isActive: true }],
    },
    select: {
      id: true,
      platform: true,
      accountType: true,
      externalId: true,
      name: true,
      handle: true,
      avatarUrl: true,
      tokenExpiry: true,
      isActive: true,
      scopes: true,
      refreshToken: true,
      createdAt: true,
      // Never expose accessToken to client
    },
    orderBy: [{ platform: 'asc' }, { name: 'asc' }],
  })

  const accounts = records.map(({ refreshToken, isActive, ...account }) => ({
    ...account,
    isExpired: !isActive || Boolean(account.tokenExpiry && account.tokenExpiry < new Date() &&
      !(refreshToken && ['TWITTER', 'BLUESKY', 'PINTEREST'].includes(account.platform))),
  }))
  const grouped: Record<string, typeof accounts> = {}
  for (const account of accounts) (grouped[account.platform] ??= []).push(account)
  return NextResponse.json({
    accounts,
    grouped,
    // Presence only: no credential values are ever returned.
    platforms: platformConfiguration(),
    media: mediaConfiguration(),
  })
}
