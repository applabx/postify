import { z } from 'zod'

/** YouTube metadata payload for one channel (composer → API). */
export const YouTubeMetaSchema = z.object({
  title: z.string().max(100),
  description: z.string().max(5000).optional(),
  tags: z.union([
    z.string().max(500),
    z.array(z.string().max(60)).max(60),
  ]).optional(),
  categoryId: z.string().regex(/^\d{1,3}$/),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  madeForKids: z.boolean().optional(),
  syntheticMedia: z.boolean().optional(),
  thumbnailUrl: z.string().max(2048).optional(),
  playlistId: z.string().max(64).optional(),
})

export const YouTubeMapSchema = z.record(z.string(), YouTubeMetaSchema).optional()
