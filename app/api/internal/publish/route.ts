import { NextRequest, NextResponse } from 'next/server'
import { handleInternalPublish } from '@/lib/internal-publish'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 32 * 1024
const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/internal/publish — service-to-service publish for OpenClaw-managed
// jobs. Authenticated by service bearer + signed approval envelope in the
// handler; middleware leaves /api/internal/ to the route's own auth.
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
    const result = await handleInternalPublish(body, req.headers.get('authorization'))
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    // Handler errors are logged as a safe, credential-free summary. The
    // response is deliberately ambiguous: the caller must reconcile rather
    // than assume a failed HTTP response means no publication.
    console.error(`internal publish route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error', definitive: false }, { status: 500, headers: NO_STORE })
  }
}
