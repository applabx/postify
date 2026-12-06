import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { clearOAuthStateCookie, isValidOAuthState } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { oauthError, oauthEvent } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'
import { exchangeYouTubeCode, listYouTubeChannels, youtubeCredentials } from '@/lib/youtube'

/**
 * Google OAuth callback. Exchanges the code, reads the account's YouTube
 * channel(s) and stores one connection per channel with encrypted tokens.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))

  const { searchParams } = new URL(req.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const denied = searchParams.get('error')

  if (!isValidOAuthState(req, 'youtube', state)) {
    oauthEvent('youtube', 'callback', 'state_mismatch')
    return NextResponse.redirect(redirectTo('/accounts?error=youtube_state_mismatch'))
  }
  if (denied || !code) {
    oauthEvent('youtube', 'callback', 'denied')
    return NextResponse.redirect(redirectTo('/accounts?error=youtube_denied'))
  }
  if (!youtubeCredentials()) {
    return NextResponse.redirect(redirectTo('/accounts?error=youtube_config'))
  }

  try {
    const tokens = await exchangeYouTubeCode(code)
    const channels = await listYouTubeChannels(tokens.accessToken)
    if (channels.length === 0) {
      oauthEvent('youtube', 'callback', 'no_channel')
      return NextResponse.redirect(redirectTo('/accounts?error=youtube_no_channel'))
    }

    const existing = await prisma.socialAccount.findMany({
      where: { userId: session.user.id, platform: 'YOUTUBE' },
      select: { externalId: true, refreshToken: true },
    })
    const refreshByChannel = new Map(existing.map(account => [account.externalId, account.refreshToken]))

    for (const channel of channels) {
      const refreshToken = tokens.refreshToken
        ?? refreshByChannel.get(channel.id)
        ?? null
      await prisma.socialAccount.upsert({
        where: {
          userId_platform_externalId: {
            userId: session.user.id,
            platform: 'YOUTUBE',
            externalId: channel.id,
          },
        },
        update: {
          accountType: 'CHANNEL',
          name: channel.title,
          handle: channel.handle,
          avatarUrl: channel.avatarUrl,
          accessToken: encryptSecret(tokens.accessToken),
          ...(refreshToken ? { refreshToken: encryptSecret(refreshToken) } : {}),
          tokenExpiry: tokens.tokenExpiry,
          isActive: true,
        },
        create: {
          userId: session.user.id,
          platform: 'YOUTUBE',
          accountType: 'CHANNEL',
          externalId: channel.id,
          name: channel.title,
          handle: channel.handle,
          avatarUrl: channel.avatarUrl,
          accessToken: encryptSecret(tokens.accessToken),
          refreshToken: refreshToken ? encryptSecret(refreshToken) : null,
          tokenExpiry: tokens.tokenExpiry,
        },
      })
    }

    const res = NextResponse.redirect(redirectTo('/accounts?success=youtube'))
    clearOAuthStateCookie(res, 'youtube')
    oauthEvent('youtube', 'callback', 'success')
    return res
  } catch (error) {
    console.error('YouTube OAuth error:', safeError(error))
    oauthError('youtube', 'callback', error)
    return NextResponse.redirect(redirectTo('/accounts?error=youtube_failed'))
  }
}
