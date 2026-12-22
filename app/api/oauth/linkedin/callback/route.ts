import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import {
  exchangeLinkedInCode,
  getLinkedInAdminPages,
  getLinkedInProfile,
  type LinkedInPage,
} from '@/lib/oauth/linkedin'
import { isValidOAuthState, clearOAuthStateCookie } from '@/lib/oauth-state'
import { storeOAuthData } from '@/lib/oauth-temp-store'
import { ensureSessionUser } from '@/lib/session-user'
import { redirectTo } from '@/lib/redirect-url'
import { oauthEvent, oauthError } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.redirect(redirectTo('/login'))
  }

  const { searchParams } = new URL(req.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const error = searchParams.get('error')

  if (!isValidOAuthState(req, 'linkedin', state)) {
    oauthEvent('linkedin', 'callback', 'state_mismatch')
    return NextResponse.redirect(redirectTo('/accounts?error=linkedin_state_mismatch'))
  }

  if (error || !code) {
    oauthEvent('linkedin', 'callback', 'denied')
    return NextResponse.redirect(
      redirectTo('/accounts?error=linkedin_denied')
    )
  }

  try {
    await ensureSessionUser(session as { user: { id: string; email?: string | null; name?: string | null } })

    // 1. Exchange code for access token
    const { accessToken, refreshToken, expiresIn } = await exchangeLinkedInCode(code)

    // 2. Get the member profile (r_basicprofile -> /v2/me)
    const profile = await getLinkedInProfile(accessToken)

    // 3. Get the Company Pages this member administers (rw_organization_admin).
    //    A failure here must not block connecting the personal profile.
    let pages: LinkedInPage[] = []
    try {
      pages = await getLinkedInAdminPages(accessToken)
    } catch (err) {
      oauthError('linkedin', 'pages', err)
    }

    // 4. Stage the pending selection for the connect page and let the owner pick
    //    the exact personal profile / Company Pages to connect.
    const tokenExpiry = new Date(Date.now() + expiresIn * 1000).toISOString()
    const key = storeOAuthData(
      { provider: 'linkedin', accessToken, refreshToken, tokenExpiry, profile, pages },
      session.user.id,
    )

    const res = NextResponse.redirect(redirectTo(`/accounts/connect/linkedin?key=${key}`))
    clearOAuthStateCookie(res, 'linkedin')
    oauthEvent('linkedin', 'callback', 'success')
    return res
  } catch (err: unknown) {
    const error = err as { response?: { data?: unknown }; message?: string }
    console.error('LinkedIn OAuth error:', safeError(error))
    oauthError('linkedin', 'callback', err)
    return NextResponse.redirect(
      redirectTo('/accounts?error=linkedin_failed')
    )
  }
}
