import { z } from 'zod'

/** Facebook publication format for one Page destination. */
export const FacebookSettingsSchema = z.object({
  format: z.enum(['video', 'reel']).optional(),
})

export const FacebookMapSchema = z.record(z.string(), FacebookSettingsSchema).optional()
export type FacebookSettings = z.infer<typeof FacebookSettingsSchema>
