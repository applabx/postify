import type { Platform } from '@prisma/client'

/** Stable provider keys used by analytics capabilities and collectors. */
export type ProviderAnalyticsKey =
  | 'LINKEDIN_PERSONAL'
  | 'LINKEDIN_PAGE'
  | 'INSTAGRAM'
  | 'FACEBOOK_PAGE'
  | 'THREADS'
  | 'PINTEREST'
  | 'YOUTUBE'
  | 'TIKTOK'
  | 'BLUESKY'
  | 'TELEGRAM'
  | 'TWITTER'
  | 'TUMBLR'

export type AnalyticsSyncMode = 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'

export interface AnalyticsAccountLike {
  id: string
  userId: string
  platform: Platform | string
  accountType: string
  externalId: string
  name: string
  handle?: string | null
  pageId?: string | null
  accessToken: string
  refreshToken?: string | null
  pageToken?: string | null
  tokenExpiry?: Date | string | null
  scopes?: string[]
  isActive: boolean
  brandId?: string | null
}

export interface NormalizedMetricRecord {
  metricKey: string
  providerMetric: string
  value: number
  unit: string
  isEstimated: boolean
  source: 'PROVIDER' | 'POSTIFY' | 'DERIVED'
  metadata?: Record<string, unknown>
}

export interface NormalizedAccountSnapshot extends NormalizedMetricRecord {
  snapshotDate: string // YYYY-MM-DD (UTC date bucket)
  capturedAt?: string
}

export interface NormalizedDailyMetric extends NormalizedMetricRecord {
  metricDate: string // YYYY-MM-DD (provider/UTC date bucket)
}

export interface NormalizedContentRecord {
  providerContentId: string
  providerUrl?: string | null
  caption?: string | null
  mediaType?: string | null
  publishedAt?: string | null
  source?: 'POSTIFY' | 'HISTORICAL' | 'PROVIDER'
  metadata?: Record<string, unknown>
}

export interface NormalizedContentMetric extends NormalizedMetricRecord {
  providerContentId: string
  snapshotDate: string
  periodStart?: string | null
  periodEnd?: string | null
}

export interface CollectorCollectionResult {
  accountSnapshots: NormalizedAccountSnapshot[]
  dailyMetrics: NormalizedDailyMetric[]
  content: NormalizedContentRecord[]
  contentMetrics: NormalizedContentMetric[]
  cursorAfter?: string | null
  httpRequests: number
  warnings?: Array<{ code: string; message: string }>
  metadata?: Record<string, unknown>
}

export interface CollectorSkipResult {
  skipped: true
  reasonCode: string
  reasonMessage: string
  httpRequests?: number
  metadata?: Record<string, unknown>
}

export type CollectorResult = CollectorCollectionResult | CollectorSkipResult

export interface CollectorWindow {
  startDate: string // YYYY-MM-DD inclusive
  endDate: string // YYYY-MM-DD inclusive
}

export class AnalyticsProviderError extends Error {
  readonly status?: number
  readonly code: string
  readonly retryAfterMs?: number
  readonly definitive: boolean

  constructor(message: string, options: { status?: number; code?: string; retryAfterMs?: number; definitive?: boolean } = {}) {
    super(message)
    this.name = 'AnalyticsProviderError'
    this.status = options.status
    this.code = options.code ?? 'provider_error'
    this.retryAfterMs = options.retryAfterMs
    this.definitive = options.definitive ?? false
  }
}
