import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { clearOAuthStateCookie, isValidOAuthState } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { oauthError, oauthEvent } from '@/lib/oauth/telemetry'
import { safeError } from '@/lib/safe-error'
import { exchangeThreadsCode, getThreadsProfile, threadsCredentials } from '@/lib/oauth/threads'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))

  const { searchParams } = new URL(req.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const denied = searchParams.get('error')

  if (!isValidOAuthState(req, 'threads', state)) {
    oauthEvent('threads', 'callback', 'state_mismatch')
    return NextResponse.redirect(redirectTo('/accounts?error=threads_state_mismatch'))
  }
  if (denied || !code) {
    oauthEvent('threads', 'callback', 'denied')
    return NextResponse.redirect(redirectTo('/accounts?error=threads_denied'))
  }
  if (!threadsCredentials()) return NextResponse.redirect(redirectTo('/accounts?error=threads_config'))

  try {
    const tokens = await exchangeThreadsCode(code)
    const profile = await getThreadsProfile(tokens.longLivedToken)
    await prisma.socialAccount.upsert({
      where: { userId_platform_externalId: { userId: session.user.id, platform: 'THREADS', externalId: profile.id } },
      update: {
        accountType: 'PERSONAL',
        name: profile.name,
        handle: profile.username,
        avatarUrl: profile.avatarUrl,
        accessToken: encryptSecret(tokens.longLivedToken),
        refreshToken: encryptSecret(tokens.longLivedToken),
        tokenExpiry: tokens.tokenExpiry,
        isActive: true,
      },
      create: {
        userId: session.user.id,
        platform: 'THREADS',
        accountType: 'PERSONAL',
        externalId: profile.id,
        name: profile.name,
        handle: profile.username,
        avatarUrl: profile.avatarUrl,
        accessToken: encryptSecret(tokens.longLivedToken),
        refreshToken: encryptSecret(tokens.longLivedToken),
        tokenExpiry: tokens.tokenExpiry,
      },
    })
    const res = NextResponse.redirect(redirectTo('/accounts?success=threads'))
    clearOAuthStateCookie(res, 'threads')
    oauthEvent('threads', 'callback', 'success')
    return res
  } catch (error) {
    console.error('Threads OAuth error:', safeError(error))
    oauthError('threads', 'callback', error)
    return NextResponse.redirect(redirectTo('/accounts?error=threads_failed'))
  }
}
