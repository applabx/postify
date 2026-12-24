import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { setOAuthStateCookie } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { getGa4OAuthAuthUrl, newGa4OAuthState } from '@/lib/analytics/ga4/auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/oauth/ga4/start — start read-only Google Analytics authorization
// (scope: analytics.readonly only). Does not request any other Google scopes.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))
  const state = newGa4OAuthState()
  const url = getGa4OAuthAuthUrl(state)
  if (!url) {
    return NextResponse.redirect(redirectTo('/analytics?view=operations&ga4=oauth_client_missing'))
  }
  const res = NextResponse.redirect(url)
  setOAuthStateCookie(res, 'ga4', state)
  return res
}
