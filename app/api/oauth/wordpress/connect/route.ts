import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { rateLimitAsync } from '@/lib/rate-limit'
import { inspectWordPressSite, normalizeWordPressSite, WordPressError } from '@/lib/oauth/wordpress'
import { safeError } from '@/lib/safe-error'

/**
 * POST /api/oauth/wordpress/connect
 *
 * Application Password flow (no OAuth): the site, the credentials and the
 * publishing right are verified before anything is stored. The credential is
 * stored encrypted as `username:applicationPassword` and never returned.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id

  const limit = await rateLimitAsync(`wordpress-connect:${userId}`, { windowMs: 60_000, max: 8 })
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Too many WordPress connection attempts. Try again in a minute.' }, { status: 429 })
  }

  const body = await req.json().catch(() => null) as {
    siteUrl?: unknown; username?: unknown; applicationPassword?: unknown
  } | null
  const siteUrl = typeof body?.siteUrl === 'string' ? body.siteUrl.trim() : ''
  const username = typeof body?.username === 'string' ? body.username.trim() : ''
  const applicationPassword = typeof body?.applicationPassword === 'string' ? body.applicationPassword.trim() : ''
  if (!siteUrl || !username || !applicationPassword) {
    return NextResponse.json({ error: 'The site URL, username and Application Password are required.' }, { status: 400 })
  }
  if (siteUrl.length > 300 || username.length > 120 || applicationPassword.length > 200) {
    return NextResponse.json({ error: 'One of the connection values is too long.' }, { status: 400 })
  }

  try {
    const identity = await inspectWordPressSite({ siteUrl, username, applicationPassword })
    const site = normalizeWordPressSite(identity.site.url) ?? normalizeWordPressSite(siteUrl)!
    // The credential is an opaque `user:password` pair for Basic auth.
    const credential = encryptSecret(`${username}:${applicationPassword.replace(/\s+/g, '')}`)

    const account = await prisma.socialAccount.upsert({
      where: {
        userId_platform_externalId: { userId, platform: 'WORDPRESS', externalId: site },
      },
      update: {
        accountType: 'BLOG',
        name: identity.site.name || new URL(site).host,
        handle: identity.user.username,
        accessToken: credential,
        refreshToken: null,
        pageToken: null,
        pageId: null,
        tokenExpiry: null,
        isActive: true,
      },
      create: {
        userId,
        platform: 'WORDPRESS',
        accountType: 'BLOG',
        externalId: site,
        name: identity.site.name || new URL(site).host,
        handle: identity.user.username,
        accessToken: credential,
        isActive: true,
      },
      select: { id: true, name: true, handle: true, externalId: true },
    })

    return NextResponse.json({
      success: true,
      account,
      site: { name: identity.site.name, url: site },
      user: { name: identity.user.name, username: identity.user.username },
      canUpload: identity.canUpload,
      publishingVerified: identity.publishingVerified,
    })
  } catch (error) {
    if (error instanceof WordPressError) {
      const status = error.response?.status && error.response.status < 500 ? 400 : 502
      return NextResponse.json({ error: error.message }, { status })
    }
    console.error('WordPress connect failed:', safeError(error))
    return NextResponse.json({ error: 'Could not verify the WordPress site. Try again.' }, { status: 502 })
  }
}
