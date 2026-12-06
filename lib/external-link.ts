/**
 * Canonical external links for published posts.
 *
 * Only returns a URL when the provider identifier is sufficient to build a
 * stable permalink. Anything ambiguous returns null so the UI never shows a
 * broken or misleading link.
 */
export function externalPostUrl(
  platform: string,
  externalPostId: string | null | undefined,
  handle?: string | null
): string | null {
  const id = (externalPostId ?? '').trim()
  if (!id) return null

  switch (platform) {
    case 'LINKEDIN': {
      // urn:li:share:123 / urn:li:ugcPost:123
      if (!/^urn:li:(share|ugcPost):\d+$/.test(id)) return null
      return `https://www.linkedin.com/feed/update/${id}`
    }
    case 'BLUESKY': {
      // at://did:plc:xxx/app.bsky.feed.post/rkey
      const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9]+)$/.exec(id)
      if (!m) return null
      return `https://bsky.app/profile/${m[1]}/post/${m[2]}`
    }
    case 'TWITTER': {
      if (!/^\d{5,25}$/.test(id)) return null
      return `https://x.com/i/web/status/${id}`
    }
    case 'FACEBOOK': {
      // "<pageId>_<postId>"
      const m = /^(\d+)_(\d+)$/.exec(id)
      if (!m) return null
      return `https://www.facebook.com/${m[1]}/posts/${m[2]}`
    }
    case 'PINTEREST': {
      if (!/^\d{3,25}$/.test(id)) return null
      return `https://www.pinterest.com/pin/${id}/`
    }
    case 'TUMBLR': {
      const blog = (handle ?? '').replace(/\.tumblr\.com$/, '').trim()
      if (!blog || !/^\d{3,25}$/.test(id)) return null
      return `https://${blog}.tumblr.com/post/${id}`
    }
    case 'YOUTUBE':
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null
    case 'TELEGRAM': {
      // Only public channels expose a stable t.me permalink.
      const username = (handle ?? '').replace(/^@/, '')
      if (!/^\d{1,20}$/.test(id) || !/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username)) return null
      return `https://t.me/${username}/${id}`
    }
    case 'INSTAGRAM':
      // The API returns a numeric media id; permalinks need the shortcode, so no
      // reliable link can be built from what we store.
      return null
    default:
      return null
  }
}
