import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { previewUtm, UtmError, type UtmConfigValues } from '@/lib/analytics/utm'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/analytics/utm/preview — deterministic preview of a brand-aware UTM
// tag. Does not publish, mutate posts, or write link records.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const url = typeof body.url === 'string' ? body.url : ''
    const platform = typeof body.platform === 'string' ? body.platform : ''
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
    if (accountId) {
      const account = await prisma.socialAccount.findFirst({
        where: { id: accountId, userId: owner.id },
        select: { id: true, platform: true },
      })
      if (!account) return NextResponse.json({ error: 'Account not found.' }, { status: 404, headers: NO_STORE })
    }
    const brandKey = typeof body.brandKey === 'string' ? body.brandKey.trim().toLowerCase() : ''
    let config: Partial<UtmConfigValues> | undefined
    if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
      config = body.config as Partial<UtmConfigValues>
    } else {
      const row = await prisma.utmConfiguration.findUnique({
        where: { ownerId_brandKey: { ownerId: owner.id, brandKey } },
      })
      if (row) {
        config = {
          enabled: row.enabled,
          mediumOrganic: row.mediumOrganic,
          mediumPaid: row.mediumPaid,
          campaignDefault: row.campaignDefault,
          includeTerm: row.includeTerm,
        }
      }
    }
    const preview = previewUtm({
      url,
      brandKey,
      platform,
      accountId: accountId || null,
      contentRef: typeof body.contentRef === 'string' ? body.contentRef.trim() : null,
      campaign: typeof body.campaign === 'string' ? body.campaign : null,
      paid: body.paid === true,
      term: typeof body.term === 'string' ? body.term : null,
      config,
    })
    return NextResponse.json({ preview }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof UtmError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400, headers: NO_STORE })
    }
    console.error(`UTM preview error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not generate UTM preview.' }, { status: 500, headers: NO_STORE })
  }
}
