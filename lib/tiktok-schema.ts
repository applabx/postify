import { z } from 'zod'

/** TikTok Content Posting settings for one destination account. */
export const TikTokSettingsSchema = z.object({
  delivery: z.enum(['direct', 'inbox']).optional(),
  privacy: z.string().max(40).optional(),
  disableComment: z.boolean().optional(),
  disableDuet: z.boolean().optional(),
  disableStitch: z.boolean().optional(),
  coverTimestampMs: z.number().int().min(0).max(3_600_000).optional(),
  brandContent: z.boolean().optional(),
  brandOrganic: z.boolean().optional(),
  aigc: z.boolean().optional(),
  consent: z.boolean().optional(),
  // Creator facts used for client-side validation only (max duration).
  creatorMaxDurationSeconds: z.number().int().positive().max(3600).optional(),
})

export const TikTokMapSchema = z.record(z.string(), TikTokSettingsSchema).optional()
export type TikTokSettingsInput = z.infer<typeof TikTokSettingsSchema>

export type TikTokSettingsStored = {
  delivery?: 'direct' | 'inbox'
  privacy?: string
  disableComment?: boolean
  disableDuet?: boolean
  disableStitch?: boolean
  coverTimestampMs?: number
  brandContent?: boolean
  brandOrganic?: boolean
  aigc?: boolean
  consent?: boolean
  creatorMaxDurationSeconds?: number
}
