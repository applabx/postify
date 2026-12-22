import { normalizeArticle, type ArticleInput } from './wordpress-article'
import { normalizeYouTubeMeta, type YouTubeMetaInput } from './youtube-meta'
import type { TikTokSettingsInput } from './tiktok-schema'

export const MANAGED_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export const PLATFORMS = {
  LINKEDIN: {
    id: 'LINKEDIN',
    name: 'LinkedIn',
    icon: 'in',
    color: '#0077b5',
    charLimit: 3000,
    supportsMultiAccount: true,
    accountTypes: ['PERSONAL', 'PAGE'],
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 1,
      imageFormats: ['jpeg', 'png', 'gif'],
      maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES,
      videoFormats: ['mp4'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'LinkedIn provider limit: MP4, 3 seconds–30 minutes, up to 500 MB. Postify caps every upload at 90 MiB. Company Page publishing uses Community Management API organization permissions.',
    docsUrl: 'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api',
  },
  FACEBOOK: {
    id: 'FACEBOOK',
    name: 'Facebook',
    icon: 'f',
    color: '#1877f2',
    charLimit: 63206,
    supportsMultiAccount: true,
    accountTypes: ['PAGE'],
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 10,
      imageFormats: ['jpeg', 'png'],
      maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES,
      videoFormats: ['mp4', 'mov'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Facebook Video uses the Page videos API. Facebook Reels use the dedicated Reels API (9:16 MP4, 3–90 seconds, min 540×960).',
    docsUrl: 'https://developers.facebook.com/docs/video-api/guides/reels-publishing',
  },
  INSTAGRAM: {
    id: 'INSTAGRAM',
    name: 'Instagram',
    icon: '◈',
    color: '#e1306c',
    charLimit: 2200,
    supportsMultiAccount: false,
    accountTypes: ['PERSONAL'],
    // Reels accept one MP4/MOV (3s-15min, 9:16 recommended); images support
    // single-photo and 2-10 image carousel posts.
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 10,
      imageFormats: ['jpeg'],
      maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES,
      videoFormats: ['mp4', 'mov'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Reels need an Instagram professional account linked to a Facebook Page, the instagram_content_publish permission and Meta App Review for production accounts. Cover images, captions and share-to-feed are supported; Stories are not.',
    docsUrl: 'https://developers.facebook.com/docs/instagram-platform/content-publishing',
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
    supportsMultiAccount: true,
    accountTypes: ['PERSONAL'],
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 20,
      imageFormats: ['jpeg', 'png'],
      maxImageSizeBytes: MANAGED_IMAGE_MAX_BYTES,
      videoFormats: ['mp4', 'mov'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Threads API needs threads_basic + threads_content_publish (Advanced Access for non-test users). Text is limited to 500 characters; carousels support 2–20 images/videos; video posts are up to 5 minutes.',
    docsUrl: 'https://developers.facebook.com/docs/threads/posts',
  },
  BLUESKY: {
    id: 'BLUESKY',
    name: 'Bluesky',
    icon: '☁',
    color: '#0085ff',
    charLimit: 300,
    supportsMultiAccount: true,
    accountTypes: ['PERSONAL'],
    mediaSupport: {
      image: true,
      video: true,
      maxImages: 4,
      imageFormats: ['jpeg', 'png', 'webp'],
      maxImageSizeBytes: 1_000_000,
      videoFormats: ['mp4'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Native video uses the official Bluesky video service: MP4, up to 10 minutes (Postify caps uploads at 90 MiB), one video per post, no images in a video post. Bluesky-hosted accounts need a verified email and the account has daily video limits.',
    docsUrl: 'https://bsky.network/docs/about-bluesky-content/video',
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
  TIKTOK: {
    id: 'TIKTOK',
    name: 'TikTok',
    icon: '♪',
    color: '#010101',
    charLimit: 2200,
    supportsMultiAccount: true,
    accountTypes: ['PERSONAL'],
    mediaSupport: {
      image: false,
      video: true,
      maxImages: 1,
      imageFormats: [],
      maxImageSizeBytes: 0,
      videoFormats: ['mp4', 'mov', 'webm'],
      maxVideoSizeBytes: 90 * 1024 * 1024,
    },
    note: 'Content Posting API. Direct Post needs TikTok approval for video.publish; unaudited apps are restricted to private viewing. Upload to the creator inbox (video.upload) requires the creator to finish the post inside TikTok. TikTok has no native scheduled-posting field.',
    docsUrl: 'https://developers.tiktok.com/doc/content-posting-api-get-started',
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
  /** Instagram Reels settings for this destination. */
  instagram?: { shareToFeed?: boolean; coverUrl?: string }
  /** Facebook publication format for this destination. */
  facebook?: { format?: 'video' | 'reel' }
  /** TikTok Content Posting API settings for this destination. */
  tiktok?: TikTokSettingsInput
  /** LinkedIn native video settings for this destination. */
  linkedin?: { videoTitle?: string }
  /** Threads publication settings for this destination. */
  threads?: { replyControl?: string; topicTag?: string }
  /** Bluesky native-video metadata for this destination. */
  bluesky?: { videoAlt?: string; width?: number; height?: number }
  /** Client-side video facts (browser metadata) used to validate Reels. */
  videoDurationSeconds?: number
  videoWidth?: number
  videoHeight?: number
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

const utf8 = new TextEncoder()
const emojiGrapheme = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\uFE0F]/u

/**
 * Threads counts 500 characters. Only emoji are charged their UTF-8 byte
 * length (Meta docs), while accented/CJK characters still cost one character.
 * Counting every byte would reject perfectly valid Vietnamese or CJK posts.
 */
export function countThreadsCharacters(text: string): number {
  let count = 0
  for (const { segment } of blueskySegmenter.segment(text)) {
    count += emojiGrapheme.test(segment) ? utf8.encode(segment).length : 1
  }
  return count
}

export function countDestinationCharacters(platform: string, text: string, parseXText?: XTextParser): number {
  if (platform === 'TWITTER' && parseXText) return parseXText(text).weightedLength
  if (platform === 'BLUESKY') return Array.from(blueskySegmenter.segment(text)).length
  if (platform === 'THREADS') return countThreadsCharacters(text)
  return text.length
}

/** Validate effective content for a single connected destination. */
export function validateDestinationContent(content: DestinationContent, parseXText?: XTextParser): string | null {
  const {
    platform, accountType, text, mediaUrls, mediaTypes, mediaSizesBytes, article, youtube,
    instagram, facebook, tiktok, linkedin, threads, bluesky, videoDurationSeconds, videoWidth, videoHeight,
  } = content
  if (!Object.hasOwn(PLATFORMS, platform)) return 'Publishing to this platform is unavailable.'
  const capability = PLATFORMS[platform as PlatformId]
  const { name, charLimit, mediaSupport, accountTypes } = capability

  if (!(accountTypes as readonly string[]).includes(accountType)) {
    if (platform === 'LINKEDIN') return 'Select a LinkedIn personal profile or Company Page you administer.'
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
  // Threads: text, links, single image/video, or a 2–20 mixed carousel.
  if (platform === 'THREADS') {
    const reply = threads?.replyControl
    if (reply && !['everyone', 'accounts_you_follow', 'mentioned_only'].includes(reply)) {
      return 'Choose a supported Threads reply control.'
    }
    const topicTag = String(threads?.topicTag ?? '').trim()
    if (topicTag) {
      if (topicTag.length < 1 || topicTag.length > 50) return 'Threads topic tags must be 1–50 characters.'
      if (/[.&]/.test(topicTag)) return 'Threads topic tags cannot contain dots or ampersands.'
    }
    const characters = countThreadsCharacters(text)
    if (characters > charLimit) {
      return `${name} allows ${charLimit} characters (emoji count as UTF-8 bytes). This post has ${characters}.`
    }
    if (!text.trim() && mediaUrls.length === 0) return `${name} requires text or an image.`
    if (mediaUrls.length === 0) return null
    if (mediaUrls.length > 20) return 'Threads carousels support up to 20 items.'
    const kinds = mediaUrls.map((url, index) => mediaTypes?.[index] ?? detectMediaType(url))
    for (const [index, kind] of kinds.entries()) {
      const url = mediaUrls[index]
      const format = mediaFormat(url)
      if (kind === 'video') {
        if (!['mp4', 'mov'].includes(format)) return 'Threads accepts MP4 or MOV video.'
        const bytes = mediaSizesBytes?.[index]
        if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'Threads uploads are limited to 90 MiB through Postify.'
        if (typeof videoDurationSeconds === 'number' && (videoDurationSeconds <= 0 || videoDurationSeconds > 300)) {
          return 'Threads videos must be longer than 0 seconds and at most 5 minutes.'
        }
        if (typeof videoWidth === 'number' && typeof videoHeight === 'number' && videoHeight > 0) {
          if (videoWidth / videoHeight > 10) return 'Threads media aspect ratios are limited to 10:1.'
        }
      } else {
        if (!['jpeg', 'png'].includes(format)) return 'Threads accepts JPEG or PNG images.'
        const bytes = mediaSizesBytes?.[index]
        if (bytes !== undefined && bytes > MANAGED_IMAGE_MAX_BYTES) return 'Threads allows up to 8 MiB per image.'
      }
    }
    if (mediaUrls.length === 1) return null
    if (mediaUrls.length > 20) return 'Threads carousels support up to 20 items.'
    return null
  }

  // Bluesky: one native MP4 video (no images), or the existing text/image post.
  if (platform === 'BLUESKY') {
    const kinds = mediaUrls.map((url, index) => mediaTypes?.[index] ?? detectMediaType(url))
    if (kinds.includes('video')) {
      const characters = countDestinationCharacters('BLUESKY', text)
      if (characters > charLimit) return `${name} allows ${charLimit} characters. This post has ${characters}.`
      if (new TextEncoder().encode(text).byteLength > 3000) return 'Bluesky allows up to 3,000 bytes of text.'
      if (mediaUrls.length !== 1 || kinds[0] !== 'video') {
        return 'Bluesky accepts one video with no images. Remove the extra attachments.'
      }
      const format = mediaFormat(mediaUrls[0])
      if (format !== 'mp4') return 'Bluesky native video uploads require an MP4 file.'
      const bytes = mediaSizesBytes?.[0]
      if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'Bluesky uploads are limited to 90 MiB through Postify.'
      if (typeof videoDurationSeconds === 'number' && (videoDurationSeconds <= 0 || videoDurationSeconds > 600)) {
        return 'Bluesky videos must be longer than 0 seconds and at most 10 minutes.'
      }
      if (typeof videoWidth === 'number' && videoWidth <= 0) return 'Bluesky needs valid video dimensions.'
      if (typeof videoHeight === 'number' && videoHeight <= 0) return 'Bluesky needs valid video dimensions.'
      if (String(bluesky?.videoAlt ?? '').length > 2000) return 'Bluesky video alt text is limited to 2,000 characters.'
      return null
    }
  }

  // LinkedIn: native video (Videos API) or images on a personal profile.
  if (platform === 'LINKEDIN') {
    const kinds = mediaUrls.map((url, index) => mediaTypes?.[index] ?? detectMediaType(url))
    if (kinds.includes('video')) {
      if (mediaUrls.length !== 1 || kinds[0] !== 'video') return 'LinkedIn accepts a single video per post. Remove the extra attachments.'
      if (mediaFormat(mediaUrls[0]) !== 'mp4') return 'LinkedIn native video requires an MP4 file.'
      const bytes = mediaSizesBytes?.[0]
      if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'LinkedIn uploads are limited to 90 MiB through Postify.'
      if (typeof videoDurationSeconds === 'number' && (videoDurationSeconds < 3 || videoDurationSeconds > 1800)) {
        return 'LinkedIn videos must be between 3 seconds and 30 minutes long.'
      }
      if (linkedin?.videoTitle && linkedin.videoTitle.length > 200) return 'LinkedIn video titles are limited to 200 characters.'
      return null
    }
  }

  // TikTok: Direct Post or creator-inbox upload, one video per post.
  if (platform === 'TIKTOK') {
    if (mediaUrls.length !== 1) return 'TikTok needs exactly one video. Remove the extra attachments.'
    const kind = mediaTypes?.[0] ?? detectMediaType(mediaUrls[0])
    if (kind !== 'video') return 'TikTok only accepts video attachments.'
    const format = mediaFormat(mediaUrls[0])
    if (!['mp4', 'mov', 'webm'].includes(format)) return 'TikTok accepts MP4, MOV or WebM video.'
    const bytes = mediaSizesBytes?.[0]
    if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'TikTok uploads are limited to 90 MiB through Postify.'
    if (typeof videoDurationSeconds === 'number') {
      const max = typeof tiktok?.creatorMaxDurationSeconds === 'number' ? tiktok.creatorMaxDurationSeconds : 600
      if (videoDurationSeconds <= 0 || videoDurationSeconds > Math.min(max, 600)) {
        return `TikTok allows up to ${Math.min(max, 600)} seconds for this creator.`
      }
    }
    if (typeof videoWidth === 'number' && typeof videoHeight === 'number') {
      if (videoWidth < 360 || videoHeight < 360 || videoWidth > 4096 || videoHeight > 4096) {
        return 'TikTok requires both video sides between 360 and 4096 pixels.'
      }
    }
    const delivery = tiktok?.delivery === 'direct' ? 'direct' : 'inbox'
    if (!tiktok?.consent) return 'Confirm you have permission to send this video to TikTok.'
    if (delivery === 'direct') {
      const privacy = String(tiktok.privacy || '')
      if (!['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'].includes(privacy)) {
        return 'Choose one of the privacy options TikTok reports for this creator.'
      }
      if (tiktok.coverTimestampMs !== undefined && (!Number.isInteger(tiktok.coverTimestampMs) || tiktok.coverTimestampMs < 0)) {
        return 'Choose a valid TikTok cover timestamp.'
      }
    }
    return null
  }

  // Facebook: native Page video or the dedicated Reels API.
  if (platform === 'FACEBOOK') {
    const kinds = mediaUrls.map((url, index) => mediaTypes?.[index] ?? detectMediaType(url))
    const hasVideo = kinds.includes('video')
    if (facebook?.format === 'reel' && !hasVideo) {
      return 'Facebook Reels need a single video. Attach a video or switch this destination to Facebook Video.'
    }
    if (hasVideo) {
      if (mediaUrls.length !== 1 || kinds[0] !== 'video') return 'Facebook accepts a single video per post. Remove the extra attachments.'
      const format = mediaFormat(mediaUrls[0])
      const bytes = mediaSizesBytes?.[0]
      if (facebook?.format === 'reel') {
        if (format !== 'mp4') return 'Facebook Reels accept MP4 video.'
        if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'Facebook uploads are limited to 90 MiB through Postify.'
        if (typeof videoDurationSeconds === 'number' && (videoDurationSeconds < 3 || videoDurationSeconds > 90)) {
          return 'Facebook Reels must be between 3 and 90 seconds long.'
        }
        if (typeof videoWidth === 'number' && typeof videoHeight === 'number' && videoHeight > 0) {
          if (videoWidth < 540 || videoHeight < 960) return 'Facebook Reels require at least 540×960 resolution.'
          const ratio = videoWidth / videoHeight
          if (ratio < 0.55 || ratio > 0.58) {
            return 'Facebook Reels require a 9:16 vertical video (1080×1920 recommended).'
          }
        }
        return null
      }
      if (!['mp4', 'mov'].includes(format)) return 'Facebook accepts MP4 or MOV video.'
      return null
    }
  }

  // Instagram: one Reels video, or 1-10 images (single photo or carousel).
  if (platform === 'INSTAGRAM') {
    if (mediaUrls.length === 0) return 'Instagram requires at least one image or a Reels video.'
    const kinds = mediaUrls.map((url, index) => mediaTypes?.[index] ?? detectMediaType(url))
    if (kinds.includes('video')) {
      if (mediaUrls.length !== 1 || kinds[0] !== 'video') return 'Instagram Reels accept a single video. Remove the other attachments.'
      const format = mediaFormat(mediaUrls[0])
      if (!['mp4', 'mov'].includes(format)) return 'Instagram Reels accept MP4 or MOV video.'
      const bytes = mediaSizesBytes?.[0]
      if (bytes !== undefined && bytes > 90 * 1024 * 1024) return 'Instagram uploads are limited to 90 MiB through Postify.'
      if (typeof videoDurationSeconds === 'number' && (videoDurationSeconds < 3 || videoDurationSeconds > 900)) {
        return 'Instagram Reels must be between 3 seconds and 15 minutes long.'
      }
      if (typeof videoWidth === 'number' && typeof videoHeight === 'number' && videoHeight > 0) {
        const ratio = videoWidth / videoHeight
        if (ratio < 0.01 || ratio > 10) {
          return 'Instagram Reels require an aspect ratio between 0.01:1 and 10:1 (9:16 vertical is recommended).'
        }
      }
      if (instagram?.coverUrl) {
        if (!/^https:\/\//i.test(instagram.coverUrl)) return 'Upload the Reels cover image through Postify before publishing.'
        if (!/\.jpe?g(?:\?|$)/i.test(instagram.coverUrl)) return 'Instagram Reels cover images must be JPEG.'
      }
      return null
    }
    if (mediaUrls.length > 10) return 'Instagram supports up to 10 images in a carousel.'
    for (const [index, url] of mediaUrls.entries()) {
      if (mediaFormat(url) !== 'jpeg') return 'Instagram accepts these image formats: JPEG.'
      const bytes = mediaSizesBytes?.[index]
      if (bytes !== undefined && bytes > MANAGED_IMAGE_MAX_BYTES) return 'Instagram allows up to 8 MiB per image.'
    }
    if (instagram?.coverUrl) {
      if (!/^https:\/\//i.test(instagram.coverUrl)) return 'Upload the Reels cover image through Postify before publishing.'
      if (!/\.jpe?g(?:\?|$)/i.test(instagram.coverUrl)) return 'Instagram Reels cover images must be JPEG.'
    }
    return null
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
