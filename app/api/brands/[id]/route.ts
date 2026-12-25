import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { safeError } from '@/lib/safe-error'
import {
  BrandManagementError,
  deleteBrandForOwner,
  updateBrandForOwner,
} from '@/lib/analytics/brand-management'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// PATCH /api/brands/[id] — rename or (de)activate an owned brand. Brand keys
// stay immutable so OpenClaw authorization mappings remain stable.
export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const { id } = await context.params
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const brand = await updateBrandForOwner({
      ownerId: session.user.id,
      ownerEmail: session.user.email,
      brandId: id,
      name: body.name,
      isActive: body.isActive,
      key: body.key,
      logoUrl: body.logoUrl,
      website: body.website,
      blogSource: body.blogSource,
      primaryColor: body.primaryColor,
      brandVoice: body.brandVoice,
      defaultHashtags: body.defaultHashtags,
      isFavorite: body.isFavorite,
      sortOrder: body.sortOrder,
      isArchived: body.isArchived,
    })
    return NextResponse.json({ brand }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand update error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not update brand.' }, { status: 500, headers: NO_STORE })
  }
}

// DELETE /api/brands/[id] — delete an owned brand unless its key is bound to
// an OpenClaw internal brand mapping (preserve authorization mappings).
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const { id } = await context.params
    await deleteBrandForOwner({ ownerId: session.user.id, ownerEmail: session.user.email, brandId: id })
    return NextResponse.json({ success: true }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand delete error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not delete brand.' }, { status: 500, headers: NO_STORE })
  }
}
