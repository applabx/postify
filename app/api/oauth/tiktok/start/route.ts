import { NextResponse } from 'next/server'
import { randomBytes } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { setOAuthStateCookie } from '@/lib/oauth-state'
import { redirectTo } from '@/lib/redirect-url'
import { getTikTokAuthUrl } from '@/lib/oauth/tiktok'

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.redirect(redirectTo('/login'))
  const state = randomBytes(16).toString('hex')
  const url = getTikTokAuthUrl(state)
  if (!url) return NextResponse.redirect(redirectTo('/accounts?error=tiktok_config'))
  const res = NextResponse.redirect(url)
  setOAuthStateCookie(res, 'tiktok', state)
  return res
}
