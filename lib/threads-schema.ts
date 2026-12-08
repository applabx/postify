import { z } from 'zod'

/** Threads publication settings for one destination account. */
export const ThreadsSettingsSchema = z.object({
  replyControl: z.enum(['everyone', 'accounts_you_follow', 'mentioned_only']).optional(),
  topicTag: z.string().max(50).optional(),
})

export const ThreadsMapSchema = z.record(z.string(), ThreadsSettingsSchema).optional()
export type ThreadsSettingsInput = z.infer<typeof ThreadsSettingsSchema>
