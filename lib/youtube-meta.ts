/**
 * YouTube video metadata rules (official limits):
 * - title: up to 100 characters, no angle brackets
 * - description: up to 5000 characters, no angle brackets
 * - tags: up to 500 characters in total
 * - category: id from videoCategories.list
 * - visibility: public | unlisted | private
 * - selfDeclaredMadeForKids is required by the API
 * - containsSyntheticMedia declares altered/synthetic content
 *
 * Shorts have no separate upload endpoint: YouTube classifies a video from its
 * duration and aspect ratio. Guidance (current docs): up to 3 minutes, vertical
 * or square. A "#Shorts" hint can be added to the title, but classification is
 * always YouTube's decision.
 */

export const YOUTUBE_LIMITS = {
  title: 100,
  description: 5000,
  tagsTotal: 500,
  playlistId: 64,
} as const

export type YouTubePrivacy = 'public' | 'unlisted' | 'private'

export type YouTubeMeta = {
  title: string
  description: string
  tags: string[]
  categoryId: string
  privacy: YouTubePrivacy
  madeForKids: boolean
  syntheticMedia: boolean
  thumbnailUrl?: string
  playlistId?: string
}

export type YouTubeMetaInput = Partial<Omit<YouTubeMeta, 'tags'>> & { tags?: string[] | string }

const PRIVACY: readonly YouTubePrivacy[] = ['public', 'unlisted', 'private']

function splitTags(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : String(raw ?? '').split(',')
  return values
    .map(tag => String(tag).trim())
    .filter(Boolean)
    .slice(0, 60)
}

export function normalizeYouTubeMeta(
  input: YouTubeMetaInput | null | undefined,
): { ok: true; meta: YouTubeMeta } | { ok: false; error: string } {
  if (!input) return { ok: false, error: 'Add a video title for this YouTube channel.' }

  const title = String(input.title ?? '').trim()
  if (!title) return { ok: false, error: 'YouTube needs a video title for this channel.' }
  if (title.length > YOUTUBE_LIMITS.title) return { ok: false, error: `YouTube titles are limited to ${YOUTUBE_LIMITS.title} characters.` }
  if (/[<>]/.test(title)) return { ok: false, error: 'YouTube titles cannot contain < or >.' }

  const description = String(input.description ?? '').trim()
  if (description.length > YOUTUBE_LIMITS.description) {
    return { ok: false, error: `YouTube descriptions are limited to ${YOUTUBE_LIMITS.description} characters.` }
  }
  if (/[<>]/.test(description)) return { ok: false, error: 'YouTube descriptions cannot contain < or >.' }

  const tags = [...new Set(splitTags(input.tags))]
  if (tags.some(tag => /[<>]/.test(tag))) return { ok: false, error: 'YouTube tags cannot contain < or >.' }
  if (tags.join(',').length > YOUTUBE_LIMITS.tagsTotal) {
    return { ok: false, error: `YouTube tags are limited to ${YOUTUBE_LIMITS.tagsTotal} characters in total.` }
  }

  const categoryId = String(input.categoryId ?? '').trim()
  if (!/^\d{1,3}$/.test(categoryId)) return { ok: false, error: 'Choose a YouTube category.' }

  const privacy = String(input.privacy ?? 'private') as YouTubePrivacy
  if (!PRIVACY.includes(privacy)) return { ok: false, error: 'Choose public, unlisted or private visibility for YouTube.' }

  if (typeof input.madeForKids !== 'boolean') {
    return { ok: false, error: 'Declare whether this video is made for kids (required by YouTube).' }
  }

  const thumbnailUrl = String(input.thumbnailUrl ?? '').trim()
  if (thumbnailUrl && !/^https:\/\//i.test(thumbnailUrl)) {
    return { ok: false, error: 'Upload the thumbnail through Postify before publishing.' }
  }

  const playlistId = String(input.playlistId ?? '').trim()
  if (playlistId && !/^[A-Za-z0-9_-]{10,64}$/.test(playlistId)) {
    return { ok: false, error: 'Choose a playlist from this channel.' }
  }

  return {
    ok: true,
    meta: {
      title,
      description,
      tags,
      categoryId,
      privacy,
      madeForKids: input.madeForKids,
      syntheticMedia: Boolean(input.syntheticMedia),
      thumbnailUrl: thumbnailUrl || undefined,
      playlistId: playlistId || undefined,
    },
  }
}

export const YOUTUBE_SHORTS_GUIDANCE =
  'Shorts: up to 3 minutes, vertical or square video. YouTube classifies Shorts itself — a "#Shorts" hint in the title helps, but the composer setting cannot guarantee it.'
