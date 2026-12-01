import { timingSafeEqual } from 'crypto'

/**
 * Bearer-token check for machine endpoints (cron). Constant-time comparison,
 * no secrets accepted from the query string.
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

/** Returns true when the request presents the expected bearer secret. */
export function authorizeCron(
  authorizationHeader: string | null | undefined,
  expectedSecret: string | undefined
): { ok: boolean; status?: number } {
  if (!expectedSecret) return { ok: false, status: 503 }
  const provided = extractBearer(authorizationHeader)
  if (!provided) return { ok: false, status: 401 }
  return constantTimeEquals(provided, expectedSecret)
    ? { ok: true }
    : { ok: false, status: 401 }
}
