import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import {
  BrandSuggestionError,
  buildBrandSuggestionsForOwner,
} from '@/lib/analytics/brand-suggestions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/brands/suggestions — evidence-based brand assignment suggestions.
// Suggestions are never auto-applied; owner confirmation is always required.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true },
    })
    if (!owner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    const result = await buildBrandSuggestionsForOwner(owner)
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandSuggestionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand suggestions error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not generate brand suggestions.' }, { status: 500, headers: NO_STORE })
  }
}
