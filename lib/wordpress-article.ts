/**
 * WordPress article helpers shared by the composer, API routes and publisher.
 *
 * The article body is authored as plain text with light Markdown (headings,
 * lists, quotes, bold/italic, links, images) or pasted HTML. Both are converted
 * to the HTML that the WordPress REST API expects. Nothing here renders HTML in
 * Postify; it is only stored and sent to the operator's own site.
 */

export const ARTICLE_LIMITS = {
  title: 200,
  excerpt: 2000,
  slug: 96,
  content: 63206,
  categories: 20,
  tags: 20,
} as const

export type ArticleStatus = 'publish' | 'draft'

export type ArticleFields = {
  title: string
  content: string
  excerpt?: string
  slug?: string
  categories: number[]
  tags: number[]
  featuredImageUrl?: string
  status: ArticleStatus
}

export type ArticleInput = Partial<Omit<ArticleFields, 'categories' | 'tags'>> & {
  categories?: number[]
  tags?: number[]
}

const HTML_BLOCK = /<(?:p|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|img|figure|figcaption|blockquote|pre|code|a|strong|em|br|hr)\b/i

export function looksLikeHtml(value: string): boolean {
  return HTML_BLOCK.test(value)
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function safeUrl(raw: string): string | null {
  const url = raw.trim()
  return /^https?:\/\/[^\s]+$/i.test(url) ? url : null
}

/** Inline Markdown: links, images, bold, italic, code and bare URLs. */
function inline(value: string): string {
  const tokens: string[] = []
  const hold = (html: string) => {
    tokens.push(html)
    return `\u0000${tokens.length - 1}\u0000`
  }

  let text = escapeHtml(value)
  // Images before links so ![alt](url) is not parsed as a link.
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, alt: string, href: string) => {
    const url = safeUrl(href)
    return url ? hold(`<img src="${url}" alt="${alt}" />`) : whole
  })
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, href: string) => {
    const url = safeUrl(href)
    return url ? hold(`<a href="${url}">${label}</a>`) : whole
  })
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
  text = text.replace(/`([^`]+)`/g, '<code>$1</code>')
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (whole, lead: string, url: string) =>
    hold(`${lead}<a href="${url}">${url}</a>`))
  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => tokens[Number(index)])
}

/**
 * Light Markdown → HTML. Content that already contains block-level HTML is
 * passed through untouched so tables and embedded elements survive.
 */
export function articleToHtml(content: string): string {
  const source = (content || '').replace(/\r\n?/g, '\n').trim()
  if (!source) return ''
  if (looksLikeHtml(source)) return source

  const blocks: string[] = []
  const lines = source.split('\n')
  let paragraph: string[] = []
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null

  const flushParagraph = () => {
    if (paragraph.length) blocks.push(`<p>${inline(paragraph.join(' '))}</p>`)
    paragraph = []
  }
  const flushList = () => {
    if (list) blocks.push(`<${list.type}>${list.items.map(item => `<li>${inline(item)}</li>`).join('')}</${list.type}>`)
    list = null
  }
  const flush = () => { flushParagraph(); flushList() }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) { flush(); continue }
    if (/^(-{3,}|\*{3,})$/.test(line)) { flush(); blocks.push('<hr />'); continue }
    const heading = line.match(/^(#{1,3})\s+(.*)$/)
    if (heading) {
      flush()
      const level = heading[1].length + 1 // article title is the page H1
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    const quote = line.match(/^>\s?(.*)$/)
    if (quote) {
      flush()
      blocks.push(`<blockquote><p>${inline(quote[1])}</p></blockquote>`)
      continue
    }
    const bullet = line.match(/^[-*]\s+(.*)$/)
    if (bullet) {
      flushParagraph()
      if (list?.type !== 'ul') { flushList(); list = { type: 'ul', items: [] } }
      list.items.push(bullet[1])
      continue
    }
    const ordered = line.match(/^\d+[.)]\s+(.*)$/)
    if (ordered) {
      flushParagraph()
      if (list?.type !== 'ol') { flushList(); list = { type: 'ol', items: [] } }
      list.items.push(ordered[1])
      continue
    }
    flushList()
    paragraph.push(line)
  }
  flush()
  return blocks.join('\n')
}

function cleanIntList(values: unknown, limit: number): number[] | null {
  if (values === undefined || values === null) return []
  if (!Array.isArray(values)) return null
  const unique = [...new Set(values)]
  if (unique.length > limit) return null
  if (!unique.every(value => Number.isInteger(value) && (value as number) > 0)) return null
  return unique as number[]
}

/** Validates and normalizes an article authored for one WordPress site. */
export function normalizeArticle(input: ArticleInput | null | undefined, fallbackStatus: ArticleStatus = 'publish'):
  { ok: true; article: ArticleFields } | { ok: false; error: string } {
  if (!input) return { ok: false, error: 'Add an article title and content for this WordPress site.' }

  const title = String(input.title ?? '').trim()
  if (!title) return { ok: false, error: 'WordPress needs an article title for this site.' }
  if (title.length > ARTICLE_LIMITS.title) return { ok: false, error: `WordPress titles are limited to ${ARTICLE_LIMITS.title} characters.` }

  const content = String(input.content ?? '').trim()
  if (!content) return { ok: false, error: 'WordPress needs article content for this site.' }
  if (content.length > ARTICLE_LIMITS.content) return { ok: false, error: 'This article is too long for a single WordPress post.' }

  const excerpt = String(input.excerpt ?? '').trim()
  if (excerpt.length > ARTICLE_LIMITS.excerpt) return { ok: false, error: `WordPress excerpts are limited to ${ARTICLE_LIMITS.excerpt} characters.` }

  const slug = String(input.slug ?? '').trim()
  if (slug && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > ARTICLE_LIMITS.slug)) {
    return { ok: false, error: 'Use a lowercase slug with letters, numbers and hyphens (for example my-article-title).' }
  }

  const categories = cleanIntList(input.categories, ARTICLE_LIMITS.categories)
  if (!categories) return { ok: false, error: `Choose at most ${ARTICLE_LIMITS.categories} existing categories.` }
  const tags = cleanIntList(input.tags, ARTICLE_LIMITS.tags)
  if (!tags) return { ok: false, error: `Choose at most ${ARTICLE_LIMITS.tags} existing tags.` }

  const featuredImageUrl = String(input.featuredImageUrl ?? '').trim()
  if (featuredImageUrl && !/^https:\/\//i.test(featuredImageUrl)) {
    return { ok: false, error: 'Upload the featured image through Postify before publishing.' }
  }

  const status: ArticleStatus = input.status === 'draft' ? 'draft' : fallbackStatus
  return {
    ok: true,
    article: {
      title, content, excerpt, slug,
      categories, tags,
      featuredImageUrl: featuredImageUrl || undefined,
      status,
    },
  }
}

/** PostTarget columns for a normalized article (body lives in `content`). */
export function articleStorageColumns(article: ArticleFields) {
  return {
    content: article.content,
    articleTitle: article.title,
    articleExcerpt: article.excerpt || null,
    articleSlug: article.slug || null,
    articleStatus: article.status,
    articleCategories: article.categories,
    articleTags: article.tags,
    featuredImageUrl: article.featuredImageUrl ?? null,
  }
}
