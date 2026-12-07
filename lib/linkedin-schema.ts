import { z } from 'zod'

/** LinkedIn native video metadata for one destination account. */
export const LinkedInSettingsSchema = z.object({
  videoTitle: z.string().max(200).optional(),
})

export const LinkedInMapSchema = z.record(z.string(), LinkedInSettingsSchema).optional()
export type LinkedInSettingsInput = z.infer<typeof LinkedInSettingsSchema>
