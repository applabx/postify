import { isIP } from 'net'

/**
 * Resolve the real client IP for rate limiting / lockout decisions.
 *
 * Postify is deployed behind Cloudflare → Traefik → Next.js. Proxy headers are
 * client-controlled unless a trusted proxy rewrites them, so they are only
 * honoured when proxy trust is enabled:
 *   TRUST_PROXY=true   (or unset in production) → trust proxy headers
 *   TRUST_PROXY=false  → ignore them entirely (single "local" bucket)
 *
 * Order:
 *   1. `cf-connecting-ip` — Cloudflare overwrites this on every request, so it
 *      is the client address even with Cloudflare's multi-hop XFF chain.
 *   2. right-most `x-forwarded-for` entry — the peer Traefik saw (direct
 *      origin access, e.g. the release smoke test).
 *   3. `x-real-ip`.
 */

export interface HeaderReader {
  get(name: string): string | null
}

export function proxyHeadersTrusted(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TRUST_PROXY === 'true') return true
  if (env.TRUST_PROXY === 'false') return false
  // Default: trust only in a deployed (production) runtime.
  return env.NODE_ENV === 'production'
}

function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null
  let value = raw.trim()
  if (!value) return null
  // "1.2.3.4:5678" / "[2001:db8::1]:443"
  const bracketed = value.match(/^\[([^\]]+)\](?::\d+)?$/)
  if (bracketed) value = bracketed[1]
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value)) value = value.split(':')[0]
  if (value === 'unknown' || value === '-') return null
  return isIP(value) ? value : null
}

export function getClientIp(
  headers: HeaderReader,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!proxyHeadersTrusted(env)) return 'local'

  const cf = normalizeIp(headers.get('cf-connecting-ip'))
  if (cf) return cf

  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean)
    for (let i = parts.length - 1; i >= 0; i--) {
      const ip = normalizeIp(parts[i])
      if (ip) return ip
    }
  }

  const real = normalizeIp(headers.get('x-real-ip'))
  if (real) return real

  return 'unknown'
}
