/**
 * Pinterest Pins can carry a destination link. OpenClaw captions already include
 * the approved blog article URL, so use the first HTTPS URL as the Pin link.
 */
export function pinterestLinkFromText(text: string): string | undefined {
  const match = (text || '').match(/https:\/\/[^\s<>"']+/i)
  if (!match) return undefined
  const candidate = match[0].replace(/[),.;:!?]+$/, '')
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'https:') return undefined
    return url.toString()
  } catch {
    return undefined
  }
}
