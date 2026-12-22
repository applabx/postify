import { NextRequest, NextResponse } from 'next/server'
import { handleInternalAccounts } from '@/lib/internal-publish'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// GET /api/internal/accounts — read-only, service-authenticated destination
// discovery for OpenClaw onboarding. Never returns tokens, secrets or emails
// beyond the configured brand owner label.
export async function GET(req: NextRequest) {
  try {
    const result = await handleInternalAccounts(req.headers.get('authorization'))
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    console.error(`internal accounts route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error', definitive: true }, { status: 500, headers: NO_STORE })
  }
}
