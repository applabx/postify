import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getTumblrBlogs } from '@/lib/oauth/platforms'
import axios from 'axios'
import { decryptSecret } from '@/lib/secrets'
import { buildOAuth1Header } from '@/lib/oauth/oauth1'
import { isValidOAuthState, clearOAuthStateCookie } from '@/lib/oauth-state'
import { storeOAuthData } from '@/lib/oauth-temp-store'
import { redirectTo } from '@/lib/redirect-url'
import { oauthEvent, oauthError } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.redirect(redirectTo('/login'))
  }

  const { searchParams } = new URL(req.url)
  const oauthToken = searchParams.get('oauth_token')
  const oauthVerifier = searchParams.get('oauth_verifier')
  const state = searchParams.get('state')
  const denied = searchParams.get('denied')

  if (!isValidOAuthState(req, 'tumblr', state)) {
    oauthEvent('tumblr', 'callback', 'state_mismatch')
    return NextResponse.redirect(redirectTo('/accounts?error=tumblr_state_mismatch'))
  }

  if (denied || !oauthToken || !oauthVerifier) {
    oauthEvent('tumblr', 'callback', 'denied')
    return NextResponse.redirect(redirectTo('/accounts?error=tumblr_denied'))
  }

  try {
    const pendingSecret = req.cookies.get('tumblr_request_secret')?.value
    if (!pendingSecret) {
      throw new Error('Tumblr request token secret is missing; restart the connection.')
    }
    const [pendingToken, requestTokenSecret] = decryptSecret(pendingSecret).split(':')
    if (!pendingToken || !requestTokenSecret || pendingToken !== oauthToken) {
      throw new Error('Tumblr request token did not match; restart the connection.')
    }
    // Exchange for access token using OAuth 1.0a (signed with the request token secret).
    const tokens = await exchangeTumblrToken(oauthToken, oauthVerifier, requestTokenSecret)

    // Fetch all blogs this user owns
    const blogs = await getTumblrBlogs(tokens.accessToken, tokens.accessTokenSecret) as any[]

    // Pass to blog picker
    const key = storeOAuthData({
      accessToken: tokens.accessToken,
      accessTokenSecret: tokens.accessTokenSecret,
      blogs,
    }, session.user.id)

    const res = NextResponse.redirect(
      redirectTo(`/accounts/connect/tumblr?key=${key}`)
    )
    clearOAuthStateCookie(res, 'tumblr')
    res.cookies.set('tumblr_request_secret', '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 0, path: '/' })
    oauthEvent('tumblr', 'callback', 'success')
    return res
  } catch (err: any) {
    console.error('Tumblr OAuth error:', safeError(err))
    oauthError('tumblr', 'callback', err)
    return NextResponse.redirect(redirectTo('/accounts?error=tumblr_failed'))
  }
}

async function exchangeTumblrToken(
  oauthToken: string,
  oauthVerifier: string,
  requestTokenSecret: string,
): Promise<{ accessToken: string; accessTokenSecret: string }> {
  const accessUrl = 'https://www.tumblr.com/oauth/access_token'
  const header = buildOAuth1Header({
    method: 'POST',
    url: accessUrl,
    consumerKey: process.env.TUMBLR_CONSUMER_KEY!,
    consumerSecret: process.env.TUMBLR_CONSUMER_SECRET!,
    token: oauthToken,
    tokenSecret: requestTokenSecret,
    extraParams: { oauth_verifier: oauthVerifier },
  })
  const res = await axios.post(accessUrl, null, {
    headers: { Authorization: header },
    timeout: 20_000,
  })
  const result = typeof res.data === 'string'
    ? new URLSearchParams(res.data)
    : new URLSearchParams(Object.entries(res.data as Record<string, string>).map(([k, v]) => [k, String(v)]))
  const accessToken = result.get('oauth_token')
  const accessTokenSecret = result.get('oauth_token_secret')
  if (!accessToken || !accessTokenSecret) {
    throw new Error('Tumblr did not return access tokens.')
  }
  return { accessToken, accessTokenSecret }
}
