import { normalizeArticle, type ArticleInput } from './wordpress-article'
import { normalizeYouTubeMeta, type YouTubeMetaInput } from './youtube-meta'

export const MANAGED_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export const PLATFORMS = {
  LINKEDIN: {
    id: 'LINKEDIN',
    name: 'LinkedIn',
    icon: 'in',
    color: '#0077b5',
    charLimit: 3000,
    supportsMultiAccount: true,
    accountTypes: ['PERSONAL'],
    mediaSupport: { image: true, video: false, maxImages: 1, imageFormats: ['jpeg', 'png', 'gif'], maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES },
    docsUrl: 'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api',
  },
  FACEBOOK: {
    id: 'FACEBOOK',
    name: 'Facebook',
    icon: 'f',
    color: '#1877f2',
    charLimit: 63206,
    supportsMultiAccount: true,
    accountTypes: ['PAGE'],
    mediaSupport: { image: true, video: true, maxImages: 10, imageFormats: ['jpeg', 'png'], maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES },
    docsUrl: 'https://developers.facebook.com/docs/pages/publishing',
  },
  INSTAGRAM: {
    id: 'INSTAGRAM',
    name: 'Instagram',
    icon: '◈',
    color: '#e1306c',
    charLimit: 2200,
    supportsMultiAccount: false,
    accountTypes: ['PERSONAL'],
    mediaSupport: { image: true, video: false, maxImages: 1, imageFormats: ['jpeg'], maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES },
    requiresImage: true,
    docsUrl: 'https://developers.facebook.com/docs/instagram-api/guides/content-publishing',
  },
  TWITTER: {
    id: 'TWITTER',
    name: 'X (Twitter)',
    icon: 'X',
    color: '#000000',
    charLimit: 280,
    supportsMultiAccount: false,
    accountTypes: ['PERSONAL'],
    mediaSupport: { image: false, video: false, maxImages: 0, imageFormats: [], maxImageSizeBytes: 0 },
    note: 'Text publishing requires write access for the connected X app.',
    docsUrl: 'https://developer.twitter.com/en/docs/twitter-api/tweets/manage-tweets/api-reference/post-tweets',
  },
  THREADS: {
    id: 'THREADS',
    name: 'Threads',
    icon: '@',
    color: '#101010',
    charLimit: 500,
    supportsMultiAccount: false,
    accountTypes: [],
    mediaSupport: { image: false, video: false, maxImages: 0, imageFormats: [], maxImageSizeBytes: 0 },
    docsUrl: 'https://developers.facebook.com/docs/threads',
  },
  BLUESKY: {
    id: 'BLUESKY',
    name: 'Bluesky',
    icon: '☁',
    color: '#0085ff',
    charLimit: 300,
    supportsMultiAccount: false,
    accountTypes: ['PERSONAL'],
    mediaSupport: { image: true, video: false, maxImages: 4, imageFormats: ['jpeg', 'png', 'webp'], maxImageSizeBytes: 1_000_000 },
    docsUrl: 'https://docs.bsky.app/docs/api/com-atproto-repo-create-record',
  },
  PINTEREST: {
    id: 'PINTEREST',
    name: 'Pinterest',
    icon: 'P',
    color: '#e60023',
    charLimit: 500,
    supportsMultiAccount: false,
    accountTypes: ['BOARD'],
    mediaSupport: { image: true, video: false, maxImages: 1, imageFormats: ['jpeg', 'png'], maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES },
    requiresImage: true,
    docsUrl: 'https://developers.pinterest.com/docs/api/v5/pins-create',
  },
  TUMBLR: {
    id: 'TUMBLR',
    name: 'Tumblr',
    icon: 't',
    color: '#35465c',
    charLimit: 4096,
    supportsMultiAccount: true,
    accountTypes: ['BLOG'],
    mediaSupport: { image: true, video: false, maxImages: 10, imageFormats: ['jpeg', 'png', 'gif'], maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES },
    docsUrl: 'https://www.tumblr.com/docs/en/api/v2#posts--create-a-post-neue-post-format',
  },
  TELEGRAM: {
    id: 'TELEGRAM',
    name: 'Telegram',
    icon: '✈',
    color: '#229ed9',
    charLimit: 4096,
    // Captions are limited to 1024 characters when media is attached.
    mediaCaptionLimit: 1024,
    supportsMultiAccount: true,
    accountTypes: ['CHANNEL'],
    // Telegram Bot API fetches media by URL: 5 MB per photo, 20 MB per video.
    // Larger files need multipart upload, which this proxy does not do.
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 10,
      imageFormats: ['jpeg', 'png'],
      maxImageSizeBytes: 5_000_000,
      videoFormats: ['mp4'],
      maxVideoSizeBytes: 20_000_000,
    },
    note: 'Needs a bot token from @BotFather and the bot added as a channel administrator with the Post Messages permission.',
    docsUrl: 'https://core.telegram.org/bots/api#sendmessage',
  },
  YOUTUBE: {
    id: 'YOUTUBE',
    name: 'YouTube',
    icon: '▶',
    color: '#ff0000',
    charLimit: 5000,
    supportsMultiAccount: true,
    accountTypes: ['CHANNEL'],
    // Uploads use the managed video pipeline; YouTube's own limits are far
    // higher, so Postify's 90 MiB upload cap remains the binding constraint.
    mediaSupport: {
      image: false,
      video: true,
      maxImages: 1,
      imageFormats: [],
      maxImageSizeBytes: 0,
      videoFormats: ['mp4', 'mov'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Google OAuth with YouTube Data API v3. OAuth verification is separate from the YouTube API compliance audit. Shorts are classified by YouTube (up to 3 minutes, vertical/square).',
    docsUrl: 'https://developers.google.com/youtube/v3/docs/videos/insert',
  },
  WORDPRESS: {
    id: 'WORDPRESS',
    name: 'WordPress',
    icon: 'W',
    color: '#21759b',
    charLimit: 63206,
    supportsMultiAccount: true,
    accountTypes: ['BLOG'],
    mediaSupport: { image: false, video: false, maxImages: 0, imageFormats: [], maxImageSizeBytes: 0 },
    note: 'Self-hosted WordPress using an Application Password (Users → Profile → Application Passwords). Articles support a featured image uploaded to the site media library.',
    docsUrl: 'https://developer.wordpress.org/rest-api/reference/posts/',
  },
} as const

export type Platform = typeof PLATFORMS[keyof typeof PLATFORMS] & { note?: string }
export type PlatformId = keyof typeof PLATFORMS

export interface DestinationContent {
  platform: string
  accountType: string
  text: string
  mediaUrls: readonly string[]
  mediaTypes?: readonly string[]
  mediaSizesBytes?: readonly (number | undefined)[]
  /** WordPress article fields for this destination. */
  article?: ArticleInput
  /** YouTube video metadata for this destination. */
  youtube?: YouTubeMetaInput
}

export function effectiveDestinationText(text: string, override?: string | null): string {
  return override?.trim() || text
}

function mediaFormat(url: string): string {
  const path = url.split(/[?#]/, 1)[0]
  const extension = path.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
  return extension === 'jpg' ? 'jpeg' : extension ?? ''
}

function mediaSizeLabel(bytes: number): string {
  return bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${Math.round(bytes / 1_000_000)} MB`
}

export function detectMediaType(url: string): 'image' | 'video' {
  return /^(mp4|mov|m4v|avi|webm|mkv|quicktime)$/.test(mediaFormat(url)) ? 'video' : 'image'
}

const blueskySegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

export type XTextParser = (text: string) => { weightedLength: number; valid: boolean }

export function countDestinationCharacters(platform: string, text: string, parseXText?: XTextParser): number {
  if (platform === 'TWITTER' && parseXText) return parseXText(text).weightedLength
  if (platform === 'BLUESKY') return Array.from(blueskySegmenter.segment(text)).length
  return text.length
}

/** Validate effective content for a single connected destination. */
export function validateDestinationContent(content: DestinationContent, parseXText?: XTextParser): string | null {
  const { platform, accountType, text, mediaUrls, mediaTypes, mediaSizesBytes, article, youtube } = content
  if (!Object.hasOwn(PLATFORMS, platform)) return 'Publishing to this platform is unavailable.'
  const capability = PLATFORMS[platform as PlatformId]
  const { name, charLimit, mediaSupport, accountTypes } = capability

  if (!(accountTypes as readonly string[]).includes(accountType)) {
    if (platform === 'LINKEDIN') return 'LinkedIn Company Page publishing requires approval. Select a personal profile.'
    if (platform === 'FACEBOOK') return 'Publishing requires a connected Facebook Page.'
    if (platform === 'WORDPRESS') return 'Reconnect this WordPress site before publishing.'
    return `Publishing to this type of ${name} account is unavailable.`
  }
  // Articles are validated on their own fields; the social text/media rules do
  // not apply and must never send an article to a short-form destination.
  if (platform === 'WORDPRESS') {
    const normalized = normalizeArticle(article)
    return normalized.ok ? null : normalized.error
  }
  // YouTube videos carry their own metadata and take exactly one video.
  if (platform === 'YOUTUBE') {
    const normalized = normalizeYouTubeMeta(youtube)
    if (!normalized.ok) return normalized.error
    if (mediaUrls.length !== 1) return 'YouTube needs exactly one video. Attach a single MP4 or MOV video.'
    const index = 0
    const kind = mediaTypes?.[index] ?? detectMediaType(mediaUrls[index])
    if (kind !== 'video') return 'YouTube only accepts video attachments.'
    const format = mediaFormat(mediaUrls[index])
    if (!format || !['mp4', 'mov'].includes(format)) return 'YouTube accepts MP4 or MOV video.'
    const bytes = mediaSizesBytes?.[index]
    if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'YouTube uploads are limited to 90 MiB through Postify.'
    return null
  }
  if (!text.trim() && mediaUrls.length === 0) return `${name} requires text or an image.`

  if (platform === 'TWITTER' && !parseXText) return 'X text validation is loading.'
  const parsedXText = platform === 'TWITTER' ? parseXText?.(text) : null
  const characters = parsedXText?.weightedLength ?? countDestinationCharacters(platform, text)
  const captionLimit = 'mediaCaptionLimit' in capability ? capability.mediaCaptionLimit : undefined
  if (mediaUrls.length > 0 && typeof captionLimit === 'number' && characters > captionLimit) {
    return `${name} allows ${captionLimit} caption characters with media. This post has ${characters}.`
  }
  if (characters > charLimit) {
    const unit = parsedXText ? 'weighted characters' : 'characters'
    return `${name} allows ${charLimit} ${unit}. This post has ${characters}.`
  }
  if (parsedXText && text.trim() && !parsedXText.valid) return `${name} does not accept some characters in this post.`
  if (platform === 'BLUESKY' && new TextEncoder().encode(text).byteLength > 3000) {
    return 'Bluesky allows up to 3,000 bytes of text.'
  }

  if ('requiresImage' in capability && mediaUrls.length === 0) return `${name} requires at least one image.`
  if (mediaUrls.length === 0) return null
  if (!mediaSupport.image) return `${name} media publishing is not available. Remove the attachments or post text only.`
  if (mediaUrls.length > mediaSupport.maxImages) {
    const count = mediaSupport.maxImages === 1 ? 'a single image' : `up to ${mediaSupport.maxImages} images`
    return `${name} supports ${count}. Remove the extra attachments.`
  }
  if (mediaTypes?.length && mediaTypes.length !== mediaUrls.length) return 'Attachment types do not match the attachments.'

  for (const [index, url] of mediaUrls.entries()) {
    const kind = mediaTypes?.[index] ?? detectMediaType(url)
    if (kind === 'video') {
      if (!mediaSupport.video) return `${name} video publishing is not available.`
      if (mediaUrls.length > 1) return `${name} accepts a single video per post. Remove the extra attachments.`
      const videoFormats = 'videoFormats' in mediaSupport ? mediaSupport.videoFormats : undefined
      if (videoFormats && !(videoFormats as readonly string[]).includes(mediaFormat(url))) {
        return `${name} accepts these video formats: ${(videoFormats as readonly string[]).join(', ').toUpperCase()}.`
      }
      const videoLimit = 'maxVideoSizeBytes' in mediaSupport ? mediaSupport.maxVideoSizeBytes : undefined
      const videoBytes = mediaSizesBytes?.[index]
      if (typeof videoLimit === 'number' && videoBytes !== undefined && videoBytes > videoLimit) {
        return `${name} allows up to ${mediaSizeLabel(videoLimit)} per video.`
      }
      continue
    }
    const formats: readonly string[] = mediaSupport.imageFormats
    if (!formats.includes(mediaFormat(url))) return `${name} accepts these image formats: ${formats.join(', ').toUpperCase()}.`
    const bytes = mediaSizesBytes?.[index]
    if (bytes !== undefined && bytes > mediaSupport.maxImageSizeBytes) {
      return `${name} allows up to ${mediaSizeLabel(mediaSupport.maxImageSizeBytes)} per image.`
    }
  }
  return null
}
