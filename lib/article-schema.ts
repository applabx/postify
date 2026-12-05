import { z } from 'zod'
import { ARTICLE_LIMITS } from './wordpress-article'

/** Article payload for one WordPress destination (composer → API). */
export const ArticleInputSchema = z.object({
  title: z.string().max(ARTICLE_LIMITS.title),
  content: z.string().max(ARTICLE_LIMITS.content),
  excerpt: z.string().max(ARTICLE_LIMITS.excerpt).optional(),
  slug: z.string().max(ARTICLE_LIMITS.slug).optional(),
  categories: z.array(z.number().int().positive()).max(ARTICLE_LIMITS.categories).optional(),
  tags: z.array(z.number().int().positive()).max(ARTICLE_LIMITS.tags).optional(),
  // Empty strings come from the composer's untouched fields; normalizeArticle
  // enforces that a non-empty value is an https managed upload.
  featuredImageUrl: z.string().max(2048).optional(),
  status: z.enum(['publish', 'draft']).optional(),
})

export const ArticleMapSchema = z.record(z.string(), ArticleInputSchema).optional()
export type ArticlePayload = z.infer<typeof ArticleInputSchema>
