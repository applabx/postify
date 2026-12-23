import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { parseInternalBrands, resolveBrandGroups } from '@/lib/analytics/brands'
import { evaluateAccountCapability } from '@/lib/analytics/providers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/analytics/account-options — lazy account filter options for the
// dashboard. Loaded on demand so the initial dashboard payload stays compact.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const userId = session.user.id
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    })
    const brandFilter = req.nextUrl.searchParams.get('brandId')?.trim() || null
    const platformFilter = req.nextUrl.searchParams.get('platform')?.trim().toUpperCase() || null
    const [brandRows, accountRows] = await Promise.all([
      prisma.brand.findMany({
        where: { ownerId: userId },
        select: { id: true, key: true, name: true, ownerId: true, isActive: true },
      }),
      prisma.socialAccount.findMany({
        where: { userId },
        select: {
          id: true, userId: true, platform: true, accountType: true, externalId: true,
          name: true, handle: true, pageId: true, accessToken: true, refreshToken: true,
          pageToken: true, tokenExpiry: true, scopes: true, isActive: true, brandId: true,
        },
        orderBy: [{ platform: 'asc' }, { name: 'asc' }],
      }),
    ])
    const groups = resolveBrandGroups({
      ownerId: userId,
      ownerEmail: user?.email ?? session.user.email ?? null,
      brands: brandRows,
      accounts: accountRows.map(account => ({
        ...account,
        platform: String(account.platform),
        accountType: String(account.accountType),
      })),
      internalBrands: parseInternalBrands(),
    })
    const brandGroup = brandFilter
      ? groups.find(group => group.id === brandFilter || group.key === brandFilter) ?? null
      : null
    if (brandFilter && !brandGroup) {
      return NextResponse.json({ error: 'Brand not found.' }, { status: 404, headers: NO_STORE })
    }
    const brandByAccount = new Map<string, string>()
    for (const group of groups) for (const id of group.accountIds) brandByAccount.set(id, group.id)
    const accounts = accountRows
      .filter(account => !brandGroup || brandGroup.accountIds.includes(account.id))
      .filter(account => !platformFilter || String(account.platform).toUpperCase() === platformFilter)
      .map(account => {
        const evaluation = evaluateAccountCapability({
          ...account,
          platform: String(account.platform),
          accountType: String(account.accountType),
        })
        return {
          id: account.id,
          name: account.name,
          platform: String(account.platform),
          accountType: String(account.accountType),
          handle: account.handle,
          brandId: brandByAccount.get(account.id) ?? null,
          isActive: account.isActive,
          capabilityStatus: evaluation.status,
          capabilityReason: evaluation.reason,
        }
      })
    return NextResponse.json({ accounts }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics account options error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load account options.' }, { status: 500, headers: NO_STORE })
  }
}
