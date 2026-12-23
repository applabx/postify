import { NextRequest, NextResponse } from 'next/server'
import { handleTelegramWebhook } from '@/lib/telegram-tracking'
import { safeError } from '@/lib/safe-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 128 * 1024
const NO_STORE = { 'Cache-Control': 'no-store' }

// POST /api/oauth/telegram/webhook — official Telegram Bot API webhook for
// prospective channel_post / edited_channel_post tracking. Publicly reachable
// (Telegram cannot send a session cookie) but authenticated by Telegram's
// X-Telegram-Bot-Api-Secret-Token header, verified against the stored bot
// tracker hash. Never returns or logs credentials.
export async function POST(req: NextRequest) {
  const contentLength = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'request_too_large', definitive: true }, { status: 413, headers: NO_STORE })
  }
  let rawText: string
  try {
    rawText = await req.text()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_body' }, { status: 400, headers: NO_STORE })
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'request_too_large', definitive: true }, { status: 413, headers: NO_STORE })
  }
  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400, headers: NO_STORE })
  }
  try {
    const result = await handleTelegramWebhook(body, req.headers.get('x-telegram-bot-api-secret-token'))
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    console.error(`telegram webhook route error: ${safeError(error)}`)
    return NextResponse.json({ ok: false, error: 'internal_error' }, { status: 500, headers: NO_STORE })
  }
}
