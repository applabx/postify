import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import { isReviewer } from '@/lib/authz'
import {
  BrandSuggestionError,
  reviewBrandSuggestionsForOwner,
} from '@/lib/analytics/brand-suggestions'
import { BrandManagementError } from '@/lib/analytics/brand-management'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/brands/suggestions/review — approve, correct or reject suggested
// brand assignments in bulk. OpenClaw locks are enforced server-side.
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
    const result = await reviewBrandSuggestionsForOwner({
      owner,
      decisions: body.decisions,
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof BrandSuggestionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    if (error instanceof BrandManagementError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE })
    }
    console.error(`brand suggestions review error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not review brand suggestions.' }, { status: 500, headers: NO_STORE })
  }
}
