import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secrets'
import { rateLimitAsync } from '@/lib/rate-limit'
import { listWordPressTerms, splitBasicCredential, WordPressError } from '@/lib/oauth/wordpress'
import { safeError } from '@/lib/safe-error'

/**
 * GET /api/accounts/[id]/wordpress-terms?type=categories|tags
 *
 * Fetches the site's existing terms through the server so the browser never
 * sees the stored credential. Terms are read-only: Postify never creates
 * categories or tags on the site.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id
  const { id } = await params

  const limit = await rateLimitAsync(`wp-terms:${userId}`, { windowMs: 60_000, max: 30 })
  if (!limit.allowed) return NextResponse.json({ error: 'Too many category requests. Try again shortly.' }, { status: 429 })

  const type = req.nextUrl.searchParams.get('type')
  if (type !== 'categories' && type !== 'tags') {
    return NextResponse.json({ error: 'Choose categories or tags.' }, { status: 400 })
  }

  const account = await prisma.socialAccount.findFirst({
    where: { id, userId, platform: 'WORDPRESS', isActive: true },
    select: { id: true, externalId: true, accessToken: true },
  })
  if (!account) return NextResponse.json({ error: 'WordPress site not found' }, { status: 404 })

  const credential = splitBasicCredential(decryptSecret(account.accessToken))
  if (!credential) return NextResponse.json({ error: 'WordPress credentials are invalid — reconnect the site.' }, { status: 409 })

  try {
    const terms = await listWordPressTerms(account.externalId, credential, type)
    return NextResponse.json({ terms }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof WordPressError) {
      const status = error.response?.status && error.response.status < 500 ? 400 : 502
      return NextResponse.json({ error: error.message }, { status })
    }
    console.error('WordPress terms failed:', safeError(error))
    return NextResponse.json({ error: 'Could not load the site categories and tags.' }, { status: 502 })
  }
}
