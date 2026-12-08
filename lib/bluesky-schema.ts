import { z } from 'zod'

/** Bluesky native-video metadata for one destination account. */
export const BlueskySettingsSchema = z.object({
  videoAlt: z.string().max(2000).optional(),
  width: z.number().int().positive().max(20000).optional(),
  height: z.number().int().positive().max(20000).optional(),
})

export const BlueskyMapSchema = z.record(z.string(), BlueskySettingsSchema).optional()
export type BlueskySettingsInput = z.infer<typeof BlueskySettingsSchema>
