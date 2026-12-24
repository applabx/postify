import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getLinkedInAuthUrl } from '@/lib/oauth/linkedin'
import { getMetaAuthUrl } from '@/lib/oauth/meta'
import { getTwitterAuthUrl, getPinterestAuthUrl } from '@/lib/oauth/platforms'
import { randomBytes, createHash } from 'crypto'
import { encryptSecret } from '@/lib/secrets'
import { buildOAuth1Header } from '@/lib/oauth/oauth1'
import { setOAuthStateCookie } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { oauthEvent, oauthError } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'

// GET /api/oauth/[platform]/start
// Redirects the user to the correct OAuth consent screen
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ platform: string }> }
) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.redirect(redirectTo('/login'))
  }

  const { platform } = await params
  const state = randomBytes(16).toString('hex')

  try {
    return await buildAuthUrl(platform, state)
  } catch (err) {
    console.error(`[OAuth] start failed for ${platform}:`, safeError(err))
    oauthError(platform, 'start', err)
    return NextResponse.redirect(redirectTo(`/accounts?error=${platform}_failed`))
  }
}

async function buildAuthUrl(platform: string, state: string) {
  // Store state in a short-lived cookie to verify on callback
  const response = (url: string, statePlatform: string) => {
    oauthEvent(platform, 'start', 'redirect')
    const res = NextResponse.redirect(url)
    setOAuthStateCookie(res, statePlatform, state)
    return res
  }

  switch (platform) {
    case 'linkedin': {
      const url = getLinkedInAuthUrl(state, process.env.NEXT_PUBLIC_APP_URL)
      // Permanent diagnostic: identify the exact builder + scope list in use
      // (lib/oauth/linkedin.ts getLinkedInAuthUrl) so the runtime request can
      // be verified against the LinkedIn Developer Console without guessing.
      console.log(
        `[OAUTH_START] function=getLinkedInAuthUrl file=lib/oauth/linkedin.ts ` +
        `scopes=${new URL(url).searchParams.get('scope')} redirect_uri=${new URL(url).searchParams.get('redirect_uri')}`
      )
      return response(url, platform)
    }

    case 'meta': {
      const url = getMetaAuthUrl(state, process.env.NEXT_PUBLIC_APP_URL)
      return response(url, platform)
    }

    case 'twitter': {
      // Twitter uses PKCE — generate code verifier + challenge
      const codeVerifier = randomBytes(32).toString('base64url')
      const codeChallenge = createHash('sha256')
        .update(codeVerifier)
        .digest('base64url')

      const url = getTwitterAuthUrl(state, codeChallenge)
      const res = NextResponse.redirect(url)
      setOAuthStateCookie(res, platform, state)
      res.cookies.set('twitter_code_verifier', codeVerifier, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 600, path: '/' })
      return res
    }

    case 'pinterest': {
      const url = getPinterestAuthUrl(state)
      return response(url, platform)
    }

    case 'tumblr': {
      // Tumblr OAuth 1.0a — request token + secret are both required to sign
      // the access-token exchange in the callback.
      const token = await getTumblrRequestToken(state)
      if (!token) return NextResponse.redirect(redirectTo('/accounts?error=tumblr_init_failed'))
      oauthEvent(platform, 'start', 'redirect')
      const res = NextResponse.redirect(token.authorizeUrl)
      setOAuthStateCookie(res, platform, state)
      res.cookies.set('tumblr_request_secret', encryptSecret(`${token.oauthToken}:${token.oauthTokenSecret}`), {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 600,
        path: '/',
      })
      return res
    }

    case 'bluesky': {
      // Bluesky uses app passwords, not OAuth — redirect to form page
      oauthEvent(platform, 'start', 'redirect')
      return NextResponse.redirect(redirectTo('/accounts/connect/bluesky'))
    }

    default:
      oauthEvent(platform, 'start', 'unknown_platform')
      return NextResponse.json({ error: `Unknown platform: ${platform}` }, { status: 400 })
  }
}

// Tumblr OAuth 1.0a - get a request token then build the authorize URL.
async function getTumblrRequestToken(state: string): Promise<{ oauthToken: string; oauthTokenSecret: string; authorizeUrl: string } | null> {
  const axios = (await import('axios')).default
  const callbackUrl = `${process.env.NEXT_PUBLIC_APP_URL}/api/oauth/tumblr/callback?state=${state}`
  const requestUrl = 'https://www.tumblr.com/oauth/request_token'
  const header = buildOAuth1Header({
    method: 'POST',
    url: requestUrl,
    consumerKey: process.env.TUMBLR_CONSUMER_KEY!,
    consumerSecret: process.env.TUMBLR_CONSUMER_SECRET!,
    extraParams: { oauth_callback: callbackUrl },
  })
  const res = await axios.post(requestUrl, null, {
    headers: { Authorization: header },
    timeout: 20_000,
  }).catch(() => null)
  if (!res?.data) return null
  const resultParams = typeof res.data === 'string'
    ? new URLSearchParams(res.data)
    : new URLSearchParams(Object.entries(res.data as Record<string, string>).map(([k, v]) => [k, String(v)]))
  const oauthToken = resultParams.get('oauth_token')
  const oauthTokenSecret = resultParams.get('oauth_token_secret')
  if (!oauthToken || !oauthTokenSecret) return null
  return {
    oauthToken,
    oauthTokenSecret,
    authorizeUrl: `https://www.tumblr.com/oauth/authorize?oauth_token=${encodeURIComponent(oauthToken)}`,
  }
}
