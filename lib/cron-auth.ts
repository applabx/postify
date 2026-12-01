import { timingSafeEqual } from 'crypto'

/**
 * Bearer-token check for machine endpoints (cron). Constant-time comparison,
 * no secrets accepted from the query string by default.
 *
 * Legacy migration: a deployment whose scheduler cannot yet send headers may
 * opt in to `CRON_ALLOW_LEGACY_QUERY=true` for one release cycle. The secret is
 * then still accepted as `?secret=`, logged only as a deprecation warning (never
 * the value), and must be removed once the scheduler sends the header.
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
  querySecret?: string | null
  expectedSecret?: string
  allowLegacyQuery?: boolean
}

export interface CronAuthResult {
  ok: boolean
  status?: number
  via?: 'header' | 'query-legacy'
}

export function authorizeCron(input: CronAuthInput): CronAuthResult {
  const { authorization, querySecret, expectedSecret, allowLegacyQuery } = input
  if (!expectedSecret) return { ok: false, status: 503 }

  const provided = extractBearer(authorization)
  if (provided) {
    return constantTimeEquals(provided, expectedSecret)
      ? { ok: true, via: 'header' }
      : { ok: false, status: 401 }
  }

  if (allowLegacyQuery && querySecret) {
    return constantTimeEquals(querySecret, expectedSecret)
      ? { ok: true, via: 'query-legacy' }
      : { ok: false, status: 401 }
  }

  return { ok: false, status: 401 }
}
