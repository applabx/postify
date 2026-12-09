import type { PlatformId } from './platforms'

/**
 * Server-side configuration presence only. Never returns values.
 *
 * Some platforms need application credentials before an operator can connect an
 * account; others (Bluesky, Telegram, WordPress) only need the account's own
 * password/token. The Accounts screen uses this to distinguish "ready to
 * connect" from "application configuration required".
 */
const REQUIRED: Record<string, string[]> = {
  LINKEDIN: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  FACEBOOK: ['META_CLIENT_ID', 'META_CLIENT_SECRET'],
  INSTAGRAM: ['META_CLIENT_ID', 'META_CLIENT_SECRET'],
  TWITTER: ['TWITTER_CLIENT_ID', 'TWITTER_CLIENT_SECRET'],
  PINTEREST: ['PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET'],
  TUMBLR: ['TUMBLR_CONSUMER_KEY', 'TUMBLR_CONSUMER_SECRET'],
  YOUTUBE: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  TIKTOK: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
  BLUESKY: [],
  TELEGRAM: [],
  WORDPRESS: [],
}

export type PlatformConfiguration = Record<string, { configured: boolean; missing: string[] }>

function pair(names: string[]): { configured: boolean; missing: string[] } {
  const missing = names.filter(name => !process.env[name]?.trim())
  return { configured: missing.length === 0, missing }
}

export function platformConfiguration(): PlatformConfiguration {
  const out: PlatformConfiguration = {}
  for (const [platform, names] of Object.entries(REQUIRED)) {
    out[platform] = pair(names)
  }
  // Threads uses its own app credentials when present, else the Meta app.
  const threads = pair(['THREADS_APP_ID', 'THREADS_APP_SECRET'])
  const meta = pair(['META_CLIENT_ID', 'META_CLIENT_SECRET'])
  out.THREADS = threads.configured || meta.configured
    ? { configured: true, missing: [] }
    : { configured: false, missing: ['THREADS_APP_ID/THREADS_APP_SECRET or META_CLIENT_ID/META_CLIENT_SECRET'] }
  return out
}

export function mediaConfiguration(): { cloudinaryConfigured: boolean; missing: string[] } {
  const cloudinary = pair(['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'])
  return { cloudinaryConfigured: cloudinary.configured, missing: cloudinary.missing }
}

export const IMPLEMENTED_PLATFORMS: PlatformId[] = [
  'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'THREADS', 'TWITTER', 'BLUESKY',
  'PINTEREST', 'TUMBLR', 'TELEGRAM', 'WORDPRESS', 'YOUTUBE', 'TIKTOK',
]
