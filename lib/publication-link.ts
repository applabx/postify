export function isInstagramMediaId(id: string | null | undefined): id is string {
  return typeof id === 'string' && /^[0-9]{1,30}$/.test(id)
}

export function publicationLink(platform: string, id: string | null | undefined): string | null {
  if (!id) return null
  switch (platform) {
    case 'LINKEDIN':
      return /^urn:li:(?:share|ugcPost|activity):[0-9]+$/.test(id)
        ? `https://www.linkedin.com/feed/update/${id}/` : null
    case 'TWITTER':
      return /^[0-9]+$/.test(id) ? `https://x.com/i/web/status/${id}` : null
    case 'FACEBOOK':
      return /^[0-9]+(?:_[0-9]+)?$/.test(id) ? `https://www.facebook.com/${id}` : null
    case 'BLUESKY': {
      const match = id.match(/^at:\/\/(did:[a-z0-9]+:[a-zA-Z0-9._:%-]+)\/app\.bsky\.feed\.post\/([a-zA-Z0-9_-]+)$/)
      return match ? `https://bsky.app/profile/${encodeURIComponent(match[1])}/post/${match[2]}` : null
    }
    default:
      return null
  }
}
