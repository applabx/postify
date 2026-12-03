/**
 * Redaction for errors before they reach logs or API responses.
 *
 * Platform SDK errors (Axios) can carry credentials in several places:
 * `config.url` (?secret=…, access_token=…), `config.headers.Authorization`,
 * `response.data` (provider echoes the token back on failure) and `message`.
 * Nothing sensitive may be logged, so every error is stringified through here.
 */

const MAX_LEN = 500

function redactString(input: string): string {
  return input
    // Authorization headers
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=|:-]{6,}/gi, '$1 [REDACTED]')
    // Secrets in query strings (?secret=…, ?access_token=…, ?code=…, ?state=…)
    .replace(
      /([?&](?:code|input_token|access_token|refresh_token|id_token|secret|token|state|code_verifier)=)[^&\s"']+/gi,
      '$1[REDACTED]'
    )
    // JSON / form encoded bodies
    .replace(
      /("?(?:input_token|access_token|refresh_token|id_token|client_secret|code_verifier|secret|token|password|authorization|cookie)"?\s*[:=]\s*"?)([^",}&\s]{4,})/gi,
      '$1[REDACTED]'
    )
    // credentials embedded in URLs (https://user:pass@host)
    .replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[REDACTED]@')
}

export function sanitizeForLog(value: unknown, maxLen = MAX_LEN): string {
  let text: string
  if (typeof value === 'string') {
    text = value
  } else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  const redacted = redactString(text ?? '')
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen)}…` : redacted
}

interface ErrorLike {
  message?: unknown
  code?: unknown
  name?: unknown
  status?: unknown
  response?: { status?: unknown; data?: unknown }
  config?: { method?: unknown; url?: unknown }
}

/**
 * Compact, credential-free description of an error:
 * `message code=… status=… GET https://api/… body=…`
 */
export function safeError(err: unknown): string {
  if (err === null || err === undefined) return 'unknown error'
  if (typeof err === 'string') return sanitizeForLog(err)

  const e = err as ErrorLike
  const parts: string[] = []

  if (typeof e.message === 'string' && e.message) parts.push(e.message)
  if (typeof e.code === 'string' && e.code) parts.push(`code=${e.code}`)
  const status = e.status ?? e.response?.status
  if (typeof status === 'number' || typeof status === 'string') parts.push(`status=${status}`)
  if (e.config) {
    const method = typeof e.config.method === 'string' ? e.config.method.toUpperCase() : 'REQ'
    const url = typeof e.config.url === 'string' ? e.config.url : ''
    parts.push(`${method} ${url}`.trim())
  }
  if (e.response && e.response.data !== undefined) {
    parts.push(`body=${sanitizeForLog(e.response.data, 200)}`)
  }

  if (parts.length === 0) parts.push(sanitizeForLog(String(err)))
  return sanitizeForLog(parts.join(' '))
}
