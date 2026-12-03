import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { z } from 'zod'
import { authOptions } from '@/lib/auth'
import { getInstagramAccount, getMetaEffectiveExpiry, getMetaTokenInfo, type FacebookPage } from '@/lib/oauth/meta'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { consumeOAuthData, peekOAuthData } from '@/lib/oauth-temp-store'
import { ensureSessionUser } from '@/lib/session-user'
import { safeError } from '@/lib/safe-error'

const PageIds = z.array(z.string().regex(/^[0-9]+$/)).max(1000)
const MetaSelection = z.object({
  key: z.string().regex(/^[a-f0-9]{48}$/),
  selectedPageIds: PageIds,
  selectedInstagramPageIds: PageIds.optional(),
  // The old picker sent this flag to select all linked Instagram accounts.
  connectInstagram: z.boolean().optional(),
  selectedGroupIds: z.array(z.string()).max(0).optional(),
})

interface MetaPending {
  provider?: 'meta'
  accessToken: string
  pages: FacebookPage[]
  groups?: unknown[]
}

interface Outcome {
  pageId: string
  platform: 'FACEBOOK' | 'INSTAGRAM'
  name: string
  saved: boolean
  id?: string
  message?: string
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id

  const parsed = MetaSelection.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid Meta account selection.' }, { status: 400 })
  const { key, selectedPageIds, selectedInstagramPageIds, connectInstagram } = parsed.data
  const pending = peekOAuthData<MetaPending>(key, userId)
  if (!pending || (pending.provider !== 'meta' && !Array.isArray(pending.groups)) || !Array.isArray(pending.pages)) {
    return NextResponse.json({ error: 'Session expired. Start a new Meta connection.' }, { status: 400 })
  }

  const facebookIds = new Set(selectedPageIds)
  const instagramIds = new Set(selectedInstagramPageIds ?? (connectInstagram
    ? pending.pages.filter(page => page.instagramAccountId).map(page => page.id)
    : []))
  const allIds = new Set([...facebookIds, ...instagramIds])
  const pages = pending.pages.filter(page => allIds.has(page.id))
  if (pages.length === 0 || pages.length !== allIds.size || pages.some(page => instagramIds.has(page.id) && !page.instagramAccountId)) {
    return NextResponse.json({ error: 'Select at least one account offered by Meta.' }, { status: 400 })
  }

  if (!consumeOAuthData<MetaPending>(key, userId)) {
    return NextResponse.json({ error: 'Session expired. Start a new Meta connection.' }, { status: 400 })
  }
  await ensureSessionUser(session as { user: { id: string; email?: string | null; name?: string | null } })
  const accessToken = encryptSecret(pending.accessToken)
  const outcomes: Outcome[] = []
  for (let index = 0; index < pages.length; index += 6) {
    const batch = await Promise.all(pages.slice(index, index + 6).map(page =>
      savePageSelections(userId, accessToken, page, facebookIds.has(page.id), instagramIds.has(page.id))))
    outcomes.push(...batch.flat())
  }
  const accounts = outcomes.flatMap(outcome => outcome.saved && outcome.id ? [outcome.id] : [])
  return NextResponse.json({ saved: accounts.length, accounts, outcomes })
}

async function savePageSelections(
  userId: string, accessToken: string, page: FacebookPage, facebook: boolean, instagram: boolean,
): Promise<Outcome[]> {
  const results: Outcome[] = []
  const targets: Outcome[] = []
  if (facebook) targets.push({ pageId: page.id, platform: 'FACEBOOK', name: page.name, saved: false })
  if (instagram) targets.push({ pageId: page.id, platform: 'INSTAGRAM', name: page.instagramUsername ? `@${page.instagramUsername}` : page.name, saved: false })
  if (!page.pageAccessToken) return targets.map(target => ({ ...target, message: 'Meta did not grant access to this Page.' }))

  let tokenExpiry: Date | null = null
  let verificationWarning: string | undefined
  try {
    const info = await getMetaTokenInfo(page.pageAccessToken)
    tokenExpiry = getMetaEffectiveExpiry(info)
    if (!info.is_valid || (tokenExpiry && tokenExpiry.getTime() <= Date.now())) {
      return targets.map(target => ({ ...target, message: 'Meta reported invalid or expired Page authorization. Reconnect Meta.' }))
    }
  } catch (error) {
    console.warn('Meta Page authorization could not be checked', safeError(error))
    verificationWarning = 'Page authorization expiry could not be verified.'
  }

  const pageToken = encryptSecret(page.pageAccessToken)
  for (const target of targets) {
    if (target.platform === 'FACEBOOK' && page.canPublish === false) {
      results.push({ ...target, message: 'Meta did not grant the Create Content task for this Facebook Page.' })
      continue
    }
    try {
      const instagramAccount = target.platform === 'INSTAGRAM' ? await getInstagramAccount(page.id, page.pageAccessToken) : null
      if (target.platform === 'INSTAGRAM' && (!instagramAccount?.id || !instagramAccount.username || instagramAccount.id !== page.instagramAccountId)) {
        results.push({ ...target, message: 'Meta did not confirm the selected Instagram account is still linked to this Page.' })
        continue
      }
      const externalId = instagramAccount?.id ?? page.id
      const name = instagramAccount?.name || instagramAccount?.username || page.name
      const accountType = target.platform === 'INSTAGRAM' ? 'PERSONAL' : 'PAGE'
      const values = {
        accountType,
        name,
        handle: instagramAccount?.username ?? null,
        avatarUrl: instagramAccount?.profile_picture_url ?? page.pictureUrl ?? null,
        accessToken,
        pageToken,
        pageId: page.id,
        tokenExpiry,
        isActive: true,
      } as const
      await prisma.socialAccount.upsert({
        where: { userId_platform_externalId: { userId, platform: target.platform, externalId } },
        update: values,
        create: { userId, platform: target.platform, externalId, ...values },
      })
      results.push({ ...target, saved: true, id: instagramAccount ? `ig_${externalId}` : `fb_page_${externalId}`, message: verificationWarning })
    } catch (error) {
      console.warn('Meta account could not be connected', safeError(error))
      results.push({ ...target, message: 'Could not connect this account. Check Meta access and try again.' })
    }
  }
  return results
}
