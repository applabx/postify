import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { clearOAuthStateCookie, isValidOAuthState } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { oauthError, oauthEvent } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'
import { exchangeTikTokCode, getTikTokUser, tiktokCredentials } from '@/lib/oauth/tiktok'

/** TikTok Login Kit callback: exchanges the code, reads the creator identity
 * and stores one connection per TikTok account (open_id). */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))

  const { searchParams } = new URL(req.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const denied = searchParams.get('error')

  if (!isValidOAuthState(req, 'tiktok', state)) {
    oauthEvent('tiktok', 'callback', 'state_mismatch')
    return NextResponse.redirect(redirectTo('/accounts?error=tiktok_state_mismatch'))
  }
  if (denied || !code) {
    oauthEvent('tiktok', 'callback', 'denied')
    return NextResponse.redirect(redirectTo('/accounts?error=tiktok_denied'))
  }
  if (!tiktokCredentials()) return NextResponse.redirect(redirectTo('/accounts?error=tiktok_config'))

  try {
    const tokens = await exchangeTikTokCode(code)
    const user = await getTikTokUser(tokens.accessToken)
    await prisma.socialAccount.upsert({
      where: {
        userId_platform_externalId: { userId: session.user.id, platform: 'TIKTOK', externalId: user.openId },
      },
      update: {
        accountType: 'PERSONAL',
        name: user.displayName,
        handle: user.username,
        avatarUrl: user.avatarUrl,
        accessToken: encryptSecret(tokens.accessToken),
        refreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
        tokenExpiry: tokens.tokenExpiry,
        scopes: tokens.scopes,
        isActive: true,
      },
      create: {
        userId: session.user.id,
        platform: 'TIKTOK',
        accountType: 'PERSONAL',
        externalId: user.openId,
        name: user.displayName,
        handle: user.username,
        avatarUrl: user.avatarUrl,
        accessToken: encryptSecret(tokens.accessToken),
        refreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
        tokenExpiry: tokens.tokenExpiry,
        scopes: tokens.scopes,
      },
    })
    const res = NextResponse.redirect(redirectTo('/accounts?success=tiktok'))
    clearOAuthStateCookie(res, 'tiktok')
    oauthEvent('tiktok', 'callback', 'success')
    return res
  } catch (error) {
    console.error('TikTok OAuth error:', safeError(error))
    oauthError('tiktok', 'callback', error)
    return NextResponse.redirect(redirectTo('/accounts?error=tiktok_failed'))
  }
}
