import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { invalidateAnalyticsCache } from '@/lib/analytics/cache'
import { loadBrandGroupsForOwner } from '@/lib/analytics/brands'
import { previewUtm, UtmError } from '@/lib/analytics/utm'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/utm/links — saved tracked UTM links for future
// publications (used for reliable content/account attribution).
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const links = await prisma.utmLink.findMany({
      where: { ownerId: session.user.id },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
    })
    return NextResponse.json({
      links: links.map(link => ({
        id: link.id,
        brandKey: link.brandKey,
        platform: link.platform,
        socialAccountId: link.socialAccountId,
        postId: link.postId,
        postTargetId: link.postTargetId,
        contentRef: link.contentRef,
        articleId: link.articleId,
        campaign: link.campaign,
        utmSource: link.utmSource,
        utmMedium: link.utmMedium,
        utmCampaign: link.utmCampaign,
        utmContent: link.utmContent,
        utmTerm: link.utmTerm,
        originalUrl: link.originalUrl,
        canonicalUrl: link.canonicalUrl,
        taggedUrl: link.taggedUrl,
        canonicalKey: link.canonicalKey,
        createdAt: link.createdAt.toISOString(),
      })),
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`UTM links list error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load saved UTM links.' }, { status: 500, headers: NO_STORE })
  }
}

// POST /api/analytics/utm/links — explicitly save a tracked UTM link for a
// future publication (never modifies historical posts or triggers publishing).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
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
    const brandKey = typeof body.brandKey === 'string' ? body.brandKey.trim().toLowerCase() : ''
    if (!brandKey) return NextResponse.json({ error: 'brandKey is required.' }, { status: 400, headers: NO_STORE })
    const groups = await loadBrandGroupsForOwner(owner)
    if (!groups.brands.some(group => group.key === brandKey && group.source !== 'default')) {
      return NextResponse.json({ error: 'Brand not found.', code: 'brand_not_found' }, { status: 404, headers: NO_STORE })
    }
    const platform = typeof body.platform === 'string' ? body.platform.trim().toUpperCase() : ''
    if (!platform) return NextResponse.json({ error: 'platform is required.' }, { status: 400, headers: NO_STORE })
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
    if (accountId) {
      const account = await prisma.socialAccount.findFirst({
        where: { id: accountId, userId: owner.id },
        select: { id: true },
      })
      if (!account) return NextResponse.json({ error: 'Account not found.' }, { status: 404, headers: NO_STORE })
    }
    const contentRef = typeof body.contentRef === 'string' ? body.contentRef.trim() : ''
    const postId = typeof body.postId === 'string' ? body.postId.trim() : ''
    const postTargetId = typeof body.postTargetId === 'string' ? body.postTargetId.trim() : ''
    const articleId = typeof body.articleId === 'string' ? body.articleId.trim() : ''
    if (!contentRef && !postId && !postTargetId && !articleId) {
      return NextResponse.json({ error: 'contentRef, postId, postTargetId or articleId is required for reliable tracked content attribution.' }, { status: 400, headers: NO_STORE })
    }
    const row = await prisma.utmConfiguration.findUnique({
      where: { ownerId_brandKey: { ownerId: owner.id, brandKey } },
    })
    const preview = previewUtm({
      url: typeof body.url === 'string' ? body.url : '',
      brandKey,
      platform,
      accountId: accountId || null,
      contentRef: contentRef || postId || postTargetId || articleId,
      campaign: typeof body.campaign === 'string' ? body.campaign : null,
      paid: body.paid === true,
      term: typeof body.term === 'string' ? body.term : null,
      config: row ? {
        enabled: row.enabled,
        mediumOrganic: row.mediumOrganic,
        mediumPaid: row.mediumPaid,
        campaignDefault: row.campaignDefault,
        includeTerm: row.includeTerm,
      } : undefined,
    })
    const utmContent = preview.params.content
    if (!utmContent) return NextResponse.json({ error: 'Could not generate utm_content.' }, { status: 400, headers: NO_STORE })
    const link = await prisma.utmLink.upsert({
      where: {
        ownerId_utmContent_canonicalKey: {
          ownerId: owner.id,
          utmContent,
          canonicalKey: preview.canonicalKey,
        },
      },
      create: {
        ownerId: owner.id,
        brandKey,
        platform,
        socialAccountId: accountId || null,
        postId: postId || null,
        postTargetId: postTargetId || null,
        contentRef: contentRef || postId || postTargetId || articleId,
        articleId: articleId || null,
        campaign: preview.params.campaign,
        utmSource: preview.params.source,
        utmMedium: preview.params.medium,
        utmCampaign: preview.params.campaign,
        utmContent,
        utmTerm: preview.params.term ?? null,
        originalUrl: preview.originalUrl,
        canonicalUrl: preview.canonicalUrl,
        taggedUrl: preview.taggedUrl,
        canonicalKey: preview.canonicalKey,
      },
      update: {
        taggedUrl: preview.taggedUrl,
        originalUrl: preview.originalUrl,
        canonicalUrl: preview.canonicalUrl,
        campaign: preview.params.campaign,
        utmSource: preview.params.source,
        utmMedium: preview.params.medium,
        utmCampaign: preview.params.campaign,
        utmTerm: preview.params.term ?? null,
      },
    })
    await invalidateAnalyticsCache(owner.id).catch(() => {})
    return NextResponse.json({
      link: {
        id: link.id,
        brandKey: link.brandKey,
        platform: link.platform,
        socialAccountId: link.socialAccountId,
        postId: link.postId,
        postTargetId: link.postTargetId,
        contentRef: link.contentRef,
        articleId: link.articleId,
        utmContent: link.utmContent,
        originalUrl: link.originalUrl,
        canonicalUrl: link.canonicalUrl,
        taggedUrl: link.taggedUrl,
        canonicalKey: link.canonicalKey,
        createdAt: link.createdAt.toISOString(),
      },
      preview,
    }, { status: 201, headers: NO_STORE })
  } catch (error) {
    if (error instanceof UtmError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400, headers: NO_STORE })
    }
    console.error(`UTM link create error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not save tracked UTM link.' }, { status: 500, headers: NO_STORE })
  }
}
