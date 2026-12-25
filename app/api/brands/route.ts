import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import {
  BrandManagementError,
  createBrandForOwner,
  listBrandsForOwner,
} from '@/lib/analytics/brand-management'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/brands — owned brands plus lightweight account assignment metadata.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    }
    const data = await listBrandsForOwner(owner.id, owner.email)
    return NextResponse.json(data, { headers: NO_STORE })
  } catch (error) {
    console.error(`brands list error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load brands.' }, { status: 500, headers: NO_STORE })
  }
}

// POST /api/brands — create a lightweight analytics brand for this owner.
export async function POST(req: NextRequest) {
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
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const brand = await createBrandForOwner({
      ownerId: owner.id,
      ownerEmail: owner.email,
      name: body.name,
      key: body.key,
      logoUrl: body.logoUrl,
      website: body.website,
      blogSource: body.blogSource,
      primaryColor: body.primaryColor,
      brandVoice: body.brandVoice,
      defaultHashtags: body.defaultHashtags,
      isFavorite: body.isFavorite,
      sortOrder: body.sortOrder,
    })
    return NextResponse.json({ brand }, { status: 201, headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand create error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not create brand.' }, { status: 500, headers: NO_STORE })
  }
}
