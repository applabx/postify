import type { ProviderAnalyticsKey } from '../types'
import type { AnalyticsCollector } from './shared'
import { blueskyCollector } from './bluesky'
import { linkedInPageCollector, linkedInPersonalCollector } from './linkedin'
import { pinterestCollector } from './pinterest'
import { telegramCollector } from './telegram'
import { tumblrCollector } from './tumblr'

const COLLECTORS: AnalyticsCollector[] = [
  linkedInPageCollector,
  linkedInPersonalCollector,
  blueskyCollector,
  telegramCollector,
  tumblrCollector,
  pinterestCollector,
]

const BY_PROVIDER = new Map<ProviderAnalyticsKey, AnalyticsCollector>(COLLECTORS.map(collector => [collector.providerKey, collector]))
const BY_ID = new Map<string, AnalyticsCollector>(COLLECTORS.map(collector => [collector.id, collector]))

export function collectorForProvider(providerKey: ProviderAnalyticsKey | null): AnalyticsCollector | null {
  if (!providerKey) return null
  return BY_PROVIDER.get(providerKey) ?? null
}

export function collectorById(id: string | null): AnalyticsCollector | null {
  if (!id) return null
  return BY_ID.get(id) ?? null
}

export function listCollectors(): Array<{ id: string; providerKey: ProviderAnalyticsKey }> {
  return COLLECTORS.map(collector => ({ id: collector.id, providerKey: collector.providerKey }))
}
