/**
 * Redaction for data returned by `/api/oauth/pending`.
 *
 * The pending store holds provider access/refresh tokens; the browser only
 * needs the account lists the user picks from. Anything that looks like a
 * credential is stripped recursively before the payload leaves the server.
 */

const SENSITIVE_KEY = /(token|secret|passw|credential|authorization|cookie|private|apikey|api_key)/i

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key)
}

export function redactOAuthPending(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactOAuthPending)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) continue
      out[key] = redactOAuthPending(v)
    }
    return out
  }
  return value
}
