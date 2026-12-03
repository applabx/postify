import { getServerSession } from 'next-auth'
import { NextRequest, NextResponse } from 'next/server'
import { authOptions } from '@/lib/auth'
import { getOwnedInstagramPermalink } from '@/lib/instagram-permalink'
import { rateLimitAsync } from '@/lib/rate-limit'

const CacheHeaders = { 'Cache-Control': 'private, no-store' }
const RecordId = /^[A-Za-z0-9_-]{1,128}$/

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: CacheHeaders })
  }

  const { id } = await params
  const targetId = request.nextUrl.searchParams.get('target')
  if (!RecordId.test(id) || !targetId || !RecordId.test(targetId)) {
    return NextResponse.json({ error: 'Publication not found' }, { status: 404, headers: CacheHeaders })
  }

  const allowed = await rateLimitAsync(`instagram-permalink:${session.user.id}`, { windowMs: 60_000, max: 30 })
  if (!allowed.allowed) {
    return NextResponse.json({ error: 'Too many publication link requests' }, { status: 429, headers: CacheHeaders })
  }
  if (process.env.PUBLISH_DRY_RUN === 'true') {
    return NextResponse.json({ error: 'Publication links are unavailable in dry-run mode' }, { status: 503, headers: CacheHeaders })
  }

  try {
    const permalink = await getOwnedInstagramPermalink(session.user.id, id, targetId)
    if (!permalink) {
      return NextResponse.json({ error: 'Instagram publication link unavailable' }, { status: 404, headers: CacheHeaders })
    }
    return NextResponse.redirect(permalink, { headers: CacheHeaders })
  } catch {
    return NextResponse.json({ error: 'Could not load the Instagram publication link' }, { status: 502, headers: CacheHeaders })
  }
}
