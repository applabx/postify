import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { mediaConfiguration, platformConfiguration } from '@/lib/platform-config'
import { loadBrandPortfolio, resolveBrandAccountScope } from '@/lib/brand-portfolio'
import { safeError } from '@/lib/safe-error'

const NO_STORE = { 'Cache-Control': 'no-store' }
const ATTENTION_STATUSES = new Set(['externally_blocked', 'setup_required', 'owner_action'])

// GET /api/accounts — owner-scoped connected accounts + onboarding candidates.
// Optional ?brand=<key|brandId> scopes accounts/candidates to one brand;
// ?unassigned=1 returns the administrative unassigned accounts view.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })

    const searchParams = req.nextUrl.searchParams
    const brandRef = searchParams.get('brand') || searchParams.get('brandKey') || searchParams.get('brandId') || ''
    const unassigned = ['1', 'true'].includes(searchParams.get('unassigned') || '')

    const portfolio = await loadBrandPortfolio(owner)
    let accounts = portfolio.accounts
    let candidates = portfolio.candidates
    let brand = null as (typeof portfolio.brands)[number] | null
    let scope: { brandKey?: string; unassigned?: boolean } = {}

    if (unassigned) {
      accounts = accounts.filter(account => !account.brandKey)
      candidates = []
      scope = { unassigned: true }
    } else if (brandRef) {
      const resolved = await resolveBrandAccountScope(owner, brandRef)
      if (!resolved) {
        return NextResponse.json({ error: 'Brand not found.' }, { status: 404, headers: NO_STORE })
      }
      const allowed = new Set(resolved.accountIds)
      accounts = accounts.filter(account => allowed.has(account.id))
      brand = portfolio.brands.find(item => item.key === resolved.brandKey) ?? null
      candidates = portfolio.candidates.filter(candidate => candidate.brandKey === resolved.brandKey)
      scope = { brandKey: resolved.brandKey }
    }

    const grouped: Record<string, typeof accounts> = {}
    for (const account of accounts) (grouped[account.platform] ??= []).push(account)

    const connected = accounts.filter(account => account.isActive).length
    const operational = accounts.filter(account => account.status === 'operational').length
    const awaiting = accounts.filter(account => account.status === 'awaiting_live').length
    const expired = accounts.filter(account => account.status === 'expired').length
    const candidateAttention = candidates.filter(candidate => ATTENTION_STATUSES.has(candidate.connectionStatus)).length
    const platforms = new Set(accounts.filter(account => account.isActive).map(account => account.platform))
    const stats = {
      connected,
      operational,
      awaitingLiveAcceptance: awaiting,
      attention: expired + candidateAttention,
      platforms: platforms.size,
      platformList: [...platforms].sort(),
      expired,
      candidates: candidates.length,
    }

    return NextResponse.json({
      accounts,
      grouped,
      platforms: platformConfiguration(),
      media: mediaConfiguration(),
      brand,
      candidates,
      scope,
      stats,
      portfolioSummary: portfolio.summary,
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`accounts list error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load accounts.' }, { status: 500, headers: NO_STORE })
  }
}
