import type { AnalyticsAccountLike, AnalyticsSyncMode, CollectorResult, CollectorWindow, ProviderAnalyticsKey } from '../types'

export interface TumblrClientLike {
  userInfo(cb: (err: unknown, data: unknown) => void): void
  blogPosts(
    blogIdentifier: string,
    params: Record<string, unknown>,
    cb: (err: unknown, data: unknown) => void,
  ): void
}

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
}

export interface AnalyticsCollector {
  id: string
  providerKey: ProviderAnalyticsKey
  collect(context: CollectorContext): Promise<CollectorResult>
}

export function envOf(context: CollectorContext): Record<string, string | undefined> {
  return context.env ?? process.env
}
