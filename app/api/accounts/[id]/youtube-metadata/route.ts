import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secrets'
import { rateLimitAsync } from '@/lib/rate-limit'
import { listYouTubeCategories, listYouTubePlaylists, YouTubeError } from '@/lib/youtube'
import { safeError } from '@/lib/safe-error'

/**
 * GET /api/accounts/[id]/youtube-metadata
 *
 * Returns the channel's assignable categories and playlists for the composer.
 * Credentials stay server-side; the lists are read-only.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id
  const { id } = await params

  const limit = await rateLimitAsync(`youtube-metadata:${userId}`, { windowMs: 60_000, max: 30 })
  if (!limit.allowed) return NextResponse.json({ error: 'Too many YouTube metadata requests. Try again shortly.' }, { status: 429 })

  const account = await prisma.socialAccount.findFirst({
    where: { id, userId, platform: 'YOUTUBE', isActive: true },
    select: { id: true, accessToken: true },
  })
  if (!account) return NextResponse.json({ error: 'YouTube channel not found' }, { status: 404 })

  try {
    const token = decryptSecret(account.accessToken)
    const [categories, playlists] = await Promise.all([
      listYouTubeCategories(token),
      listYouTubePlaylists(token).catch(() => []),
    ])
    return NextResponse.json({ categories, playlists }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof YouTubeError) {
      const status = error.response ? 400 : 502
      return NextResponse.json({ error: error.message }, { status })
    }
    console.error('YouTube metadata failed:', safeError(error))
    return NextResponse.json({ error: 'Could not load YouTube categories and playlists.' }, { status: 502 })
  }
}
