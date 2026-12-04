/**
 * Turn provider/technical failures into something an operator can act on.
 * The uncertain marker is never touched here — ambiguous outcomes must stay
 * ambiguous so they cannot be retried.
 */
export function humanizePublishError(platform: string, raw: string): string {
  const m = (raw || '').toLowerCase()
  const name = platform.charAt(0) + platform.slice(1).toLowerCase()

  if (/\b(401|403)\b|unauthor|invalid.?token|invalid_grant|expired|permission|forbidden/.test(m)) {
    return `${name} rejected the credentials or permissions — reconnect the account in Accounts, then retry.`
  }
  if (/\b429\b|rate.?limit|too many requests/.test(m)) {
    return `${name} rate-limited this post — wait a few minutes before retrying.`
  }
  if (/\b5\d\d\b|timeout|econnreset|socket hang up|network|unreachable/.test(m)) {
    return `${name} was unreachable or errored — the post may not have been sent. Check the platform before retrying.`
  }
  if (/media|image|video|attachment|photo/.test(m)) {
    return `${name} rejected the attachment — check the format and size, or remove the media and retry.`
  }
  if (/character|too long|length|limit/.test(m)) {
    return `${name} rejected the text length — shorten this destination's content and retry.`
  }
  if (/required|missing|no text/.test(m)) {
    return `${name} needs different content (for example an image) — adjust this destination and retry.`
  }
  return `${name} rejected the post: ${raw.slice(0, 180)}`
}
