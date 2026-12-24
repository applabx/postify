import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { clearOAuthStateCookie, isValidOAuthState } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { safeError } from '@/lib/safe-error'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import {
  exchangeGa4AuthorizationCode,
  saveGa4OAuthConnection,
} from '@/lib/analytics/ga4/auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/oauth/ga4/callback — exchange read-only Google authorization code
// and store an encrypted refresh token. Never requests write scopes.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))
  const { searchParams } = new URL(req.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const denied = searchParams.get('error')
  if (!isValidOAuthState(req, 'ga4', state)) {
    return NextResponse.redirect(redirectTo('/analytics?view=operations&ga4=state_mismatch'))
  }
  if (denied || !code) {
    return NextResponse.redirect(redirectTo('/analytics?view=operations&ga4=denied'))
  }
  try {
    const tokens = await exchangeGa4AuthorizationCode(code)
    await saveGa4OAuthConnection({
      ownerId: session.user.id,
      refreshToken: tokens.refreshToken,
      scopes: tokens.scopes,
    })
    await invalidateAnalyticsCache(session.user.id).catch(() => {})
    const res = NextResponse.redirect(redirectTo('/analytics?view=operations&ga4=connected'))
    clearOAuthStateCookie(res, 'ga4')
    return res
  } catch (error) {
    console.error(`GA4 OAuth callback error: ${safeError(error)}`)
    const res = NextResponse.redirect(redirectTo('/analytics?view=operations&ga4=error'))
    clearOAuthStateCookie(res, 'ga4')
    return res
  }
}
