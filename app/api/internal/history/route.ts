import { NextRequest, NextResponse } from 'next/server'
import { handleInternalHistory } from '@/lib/internal-history'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 16 * 1024
const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/internal/history — read-only provider publication-history
// retrieval for OpenClaw duplication prevention. Authenticated by the internal
// service bearer; never returns credentials or provider tokens.
export async function POST(req: NextRequest) {
  const contentLength = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'request_too_large', definitive: true }, { status: 413, headers: NO_STORE })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json', definitive: true }, { status: 400, headers: NO_STORE })
  }

  try {
    const result = await handleInternalHistory(body, req.headers.get('authorization'))
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    console.error(`internal history route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error', definitive: true }, { status: 500, headers: NO_STORE })
  }
}
