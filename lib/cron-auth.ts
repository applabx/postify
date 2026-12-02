import { timingSafeEqual } from 'crypto'

/**
 * Bearer-token check for machine endpoints (cron). Constant-time comparison.
 * Query-string secrets are not supported at all: URLs end up in proxy/CDN
 * access logs. The daily refresh now runs in-process via Bull, so no external
 * caller needs a secret in a URL.
 */

export function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) {
    // Compare a value against itself so the work is length-independent, then
    // fail regardless of content.
    timingSafeEqual(ab, ab)
    return false
  }
  return timingSafeEqual(ab, bb)
}

export function extractBearer(header: string | null | undefined): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : null
}

export interface CronAuthInput {
  authorization?: string | null
  expectedSecret?: string
}

export interface CronAuthResult {
  ok: boolean
  status?: number
  via?: 'header'
}

export function authorizeCron(input: CronAuthInput): CronAuthResult {
  const { authorization, expectedSecret } = input
  if (!expectedSecret) return { ok: false, status: 503 }
  const provided = extractBearer(authorization)
  if (!provided) return { ok: false, status: 401 }
  return constantTimeEquals(provided, expectedSecret)
    ? { ok: true, via: 'header' }
    : { ok: false, status: 401 }
}
