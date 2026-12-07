import { z } from 'zod'

/** Instagram Reels settings for one destination account. */
export const InstagramSettingsSchema = z.object({
  shareToFeed: z.boolean().optional(),
  // Uploaded through Postify; validated as a managed image in the API route.
  coverUrl: z.string().max(2048).optional(),
})

export const InstagramMapSchema = z.record(z.string(), InstagramSettingsSchema).optional()
export type InstagramSettings = z.infer<typeof InstagramSettingsSchema>
