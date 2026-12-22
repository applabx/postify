import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { consumeOAuthData } from '@/lib/oauth-temp-store'
import { ensureSessionUser } from '@/lib/session-user'

type LinkedInPage = {
  id: string
  urn?: string
  name: string
  vanityName?: string
  logoUrl?: string
}

// POST /api/oauth/linkedin/save
// Called after user picks which LinkedIn pages to connect
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  await ensureSessionUser(session as { user: { id: string; email?: string | null; name?: string | null } })

  const body = await req.json() as {
    key: string
    selectedPageIds?: string[]
    connectPersonal?: boolean
  }
  const { key } = body
  const selectedPageIds = body.selectedPageIds ?? []
  const connectPersonal = body.connectPersonal !== false

  type PendingData = {
    accessToken: string
    refreshToken?: string
    tokenExpiry: string
    profile?: { id: string; name: string; email?: string; picture?: string }
    pages: LinkedInPage[]
  }
  const pending = consumeOAuthData<PendingData>(key, session.user.id)
  if (!pending) {
    return NextResponse.json({ error: 'Session expired. Please reconnect LinkedIn.' }, { status: 400 })
  }

  const { accessToken, refreshToken, tokenExpiry, pages } = pending

  if (selectedPageIds.length === 0 && !connectPersonal) {
    return NextResponse.json({ error: 'Select at least one page or your personal profile' }, { status: 400 })
  }

  const selectedPages = pages.filter((p) => selectedPageIds.includes(p.id))

  const saved: string[] = []

  // Personal profile (works with the approved w_member_social scope today)
  if (connectPersonal && pending.profile?.id) {
    const profile = pending.profile
    await prisma.socialAccount.upsert({
      where: {
        userId_platform_externalId: {
          userId: session.user.id,
          platform: 'LINKEDIN',
          externalId: profile.id,
        },
      },
      update: {
        name: profile.name,
        handle: profile.email ?? null,
        avatarUrl: profile.picture ?? null,
        accessToken: encryptSecret(accessToken),
        refreshToken: refreshToken ? encryptSecret(refreshToken) : undefined,
        tokenExpiry: new Date(tokenExpiry),
        isActive: true,
      },
      create: {
        userId: session.user.id,
        platform: 'LINKEDIN',
        accountType: 'PERSONAL',
        externalId: profile.id,
        name: profile.name,
        handle: profile.email ?? null,
        avatarUrl: profile.picture ?? null,
        accessToken: encryptSecret(accessToken),
        refreshToken: refreshToken ? encryptSecret(refreshToken) : undefined,
        tokenExpiry: new Date(tokenExpiry),
        isActive: true,
      },
    })
    saved.push(`personal:${profile.id}`)
  }

  // Upsert each selected page as a SocialAccount
  const pageResults = await Promise.all(
    selectedPages.map((page) =>
      prisma.socialAccount.upsert({
        where: {
          userId_platform_externalId: {
            userId: session.user.id,
            platform: 'LINKEDIN',
            externalId: page.id,
          },
        },
        update: {
          accountType: 'PAGE',
          pageId: page.urn,
          name: page.name,
          handle: page.vanityName,
          avatarUrl: page.logoUrl,
          accessToken: encryptSecret(accessToken),
          refreshToken: refreshToken ? encryptSecret(refreshToken) : undefined,
          tokenExpiry: new Date(tokenExpiry),
          isActive: true,
        },
        create: {
          userId: session.user.id,
          platform: 'LINKEDIN',
          accountType: 'PAGE',
          externalId: page.id,
          name: page.name,
          handle: page.vanityName,
          avatarUrl: page.logoUrl,
          accessToken: encryptSecret(accessToken),
          refreshToken: refreshToken ? encryptSecret(refreshToken) : null,
          tokenExpiry: new Date(tokenExpiry),
          pageId: page.urn,
        },
      })
    )
  )

  return NextResponse.json({ saved: saved.length + pageResults.length })
}
