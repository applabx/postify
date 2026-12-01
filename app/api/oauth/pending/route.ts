import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { peekOAuthData } from '@/lib/oauth-temp-store'
import { redactOAuthPending } from '@/lib/oauth-pending-view'

const KEY_PATTERN = /^[a-f0-9]{48}$/

/**
 * GET /api/oauth/pending?key=…
 *
 * Returns the *display* view of an in-flight OAuth result: account/page/board
 * names and ids only. Provider tokens stay server-side (they are consumed by
 * the matching /save route) and the entry must belong to the caller.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const key = new URL(req.url).searchParams.get('key')
  if (!key || !KEY_PATTERN.test(key)) {
    return NextResponse.json({ error: 'Missing or invalid key' }, { status: 400 })
  }

  const data = peekOAuthData<Record<string, unknown>>(key, session.user.id)
  if (!data) {
    return NextResponse.json({ error: 'Data not found or expired' }, { status: 404 })
  }

  return NextResponse.json(redactOAuthPending(data))
}
