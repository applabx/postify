import type { AnalyticsAccountLike, AnalyticsSyncMode, CollectorResult, CollectorWindow, ProviderAnalyticsKey } from '../types'

export interface TumblrClientLike {
  userInfo(cb: (err: unknown, data: unknown) => void): void
  blogPosts(
    blogIdentifier: string,
    params: Record<string, unknown>,
    cb: (err: unknown, data: unknown) => void,
  ): void
}

export interface ProviderHistoryItemLike {
  providerPublicationId: string
  caption: string | null
  publishedAt: string | null
  url: string | null
  mediaIds: string[]
  mediaType: string | null
}

export interface ProviderHistoryLike {
  items: ProviderHistoryItemLike[]
  coverage: unknown
}

export type LinkedInHistoryFetcher = (
  accessToken: string,
  providerAccountId: string,
  options?: { maxPages?: number; stopAtId?: string; startOffset?: number },
) => Promise<ProviderHistoryLike>

export type ThreadsHistoryFetcher = (
  accessToken: string,
  providerAccountId: string,
  options?: { maxPages?: number; stopAtId?: string; startOffset?: number },
) => Promise<ProviderHistoryLike>

export interface CollectorContext {
  account: AnalyticsAccountLike
  window: CollectorWindow
  mode: AnalyticsSyncMode
  cursor?: string | null
  now?: Date
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  tumblrClientFactory?: (params: {
    consumerKey: string
    consumerSecret: string
    token: string
    tokenSecret: string
  }) => TumblrClientLike
  /** Recent stored content IDs for this account, newest first. */
  recentContent?: Array<{ providerContentId: string }>
  /** Pinterest accounts are board-scoped; account-level metrics use one canonical board. */
  pinterestOwnerGroup?: { canonicalAccountId: string; accountIds: string[] }
  /** Injectable LinkedIn publication-history fetcher (tests/fixtures). */
  linkedInHistoryFetcher?: LinkedInHistoryFetcher
  /** Injectable Threads publication-history fetcher (tests/fixtures). */
  threadsHistoryFetcher?: ThreadsHistoryFetcher
}

export interface AnalyticsCollector {
  id: string
  providerKey: ProviderAnalyticsKey
  collect(context: CollectorContext): Promise<CollectorResult>
}

export function envOf(context: CollectorContext): Record<string, string | undefined> {
  return context.env ?? process.env
}
