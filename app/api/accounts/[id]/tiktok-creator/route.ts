import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secrets'
import { rateLimitAsync } from '@/lib/rate-limit'
import { getTikTokCreatorInfo, TikTokError } from '@/lib/oauth/tiktok'
import { safeError } from '@/lib/safe-error'

/** Creator info required for the TikTok Direct Post UI: privacy options,
 * disabled interaction flags and the creator's max video duration. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id
  const { id } = await params

  const limit = await rateLimitAsync(`tiktok-creator:${userId}`, { windowMs: 60_000, max: 30 })
  if (!limit.allowed) return NextResponse.json({ error: 'Too many TikTok creator lookups. Try again shortly.' }, { status: 429 })

  const account = await prisma.socialAccount.findFirst({
    where: { id, userId, platform: 'TIKTOK', isActive: true },
    select: { id: true, accessToken: true, scopes: true },
  })
  if (!account) return NextResponse.json({ error: 'TikTok account not found' }, { status: 404 })

  try {
    const creator = await getTikTokCreatorInfo(decryptSecret(account.accessToken))
    return NextResponse.json({ creator, scopes: account.scopes }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof TikTokError) {
      const status = error.response ? 400 : 502
      return NextResponse.json({ error: error.message }, { status })
    }
    console.error('TikTok creator info failed:', safeError(error))
    return NextResponse.json({ error: 'Could not load TikTok creator information.' }, { status: 502 })
  }
}
