import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import { loadBrandGroupsForOwner } from '@/lib/analytics/brands'
import { resolveUtmConfig, UtmError } from '@/lib/analytics/utm'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

function publicConfig(row: {
  brandKey: string
  enabled: boolean
  mediumOrganic: string
  mediumPaid: string
  campaignDefault: string | null
  includeTerm: boolean
  updatedAt: Date
} | null, brandKey: string) {
  const config = resolveUtmConfig(row ? {
    enabled: row.enabled,
    mediumOrganic: row.mediumOrganic,
    mediumPaid: row.mediumPaid,
    campaignDefault: row.campaignDefault,
    includeTerm: row.includeTerm,
  } : {})
  return {
    brandKey,
    ...config,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    autoInsertionDefault: false,
    note: 'UTM insertion is disabled by default and never applied automatically to existing publishing workflows or historical posts.',
  }
}

// GET /api/analytics/utm/config?brandKey=... — owner UTM settings (defaults disabled).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const brandKey = (req.nextUrl.searchParams.get('brandKey') || '').trim().toLowerCase()
    const row = await prisma.utmConfiguration.findUnique({
      where: { ownerId_brandKey: { ownerId: owner.id, brandKey } },
    })
    const groups = await loadBrandGroupsForOwner(owner)
    return NextResponse.json({
      config: publicConfig(row, brandKey),
      brands: groups.brands
        .filter(group => group.source !== 'default')
        .map(group => ({ id: group.id, key: group.key, name: group.name, source: group.source })),
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`UTM config get error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load UTM configuration.' }, { status: 500, headers: NO_STORE })
  }
}

// PUT /api/analytics/utm/config — save brand-aware UTM defaults (opt-in).
export async function PUT(req: NextRequest) {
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
    if (brandKey) {
      const groups = await loadBrandGroupsForOwner(owner)
      const group = groups.brands.find(item => item.key === brandKey && item.source !== 'default')
      if (!group) return NextResponse.json({ error: 'Brand not found for UTM configuration.', code: 'brand_not_found' }, { status: 404, headers: NO_STORE })
    }
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled must be a boolean.' }, { status: 400, headers: NO_STORE })
    }
    if (body.includeTerm !== undefined && typeof body.includeTerm !== 'boolean') {
      return NextResponse.json({ error: 'includeTerm must be a boolean.' }, { status: 400, headers: NO_STORE })
    }
    const existing = await prisma.utmConfiguration.findUnique({
      where: { ownerId_brandKey: { ownerId: owner.id, brandKey } },
    })
    let config
    try {
      config = resolveUtmConfig({
        enabled: typeof body.enabled === 'boolean' ? body.enabled : existing?.enabled === true,
        mediumOrganic: typeof body.mediumOrganic === 'string' ? body.mediumOrganic : existing?.mediumOrganic,
        mediumPaid: typeof body.mediumPaid === 'string' ? body.mediumPaid : existing?.mediumPaid,
        campaignDefault: body.campaignDefault !== undefined
          ? (typeof body.campaignDefault === 'string' ? body.campaignDefault : null)
          : existing?.campaignDefault,
        includeTerm: typeof body.includeTerm === 'boolean' ? body.includeTerm : existing?.includeTerm === true,
      })
    } catch (error) {
      if (error instanceof UtmError) return NextResponse.json({ error: error.message, code: error.code }, { status: 400, headers: NO_STORE })
      throw error
    }
    const row = await prisma.utmConfiguration.upsert({
      where: { ownerId_brandKey: { ownerId: owner.id, brandKey } },
      create: {
        ownerId: owner.id,
        brandKey,
        enabled: config.enabled,
        sourceMode: 'platform',
        mediumOrganic: config.mediumOrganic,
        mediumPaid: config.mediumPaid,
        campaignDefault: config.campaignDefault,
        includeTerm: config.includeTerm,
      },
      update: {
        enabled: config.enabled,
        sourceMode: 'platform',
        mediumOrganic: config.mediumOrganic,
        mediumPaid: config.mediumPaid,
        campaignDefault: config.campaignDefault,
        includeTerm: config.includeTerm,
      },
    })
    return NextResponse.json({ config: publicConfig(row, brandKey) }, { headers: NO_STORE })
  } catch (error) {
    console.error(`UTM config put error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not save UTM configuration.' }, { status: 500, headers: NO_STORE })
  }
}
