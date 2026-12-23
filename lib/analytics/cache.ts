import { createHash, randomUUID } from 'node:crypto'
import { getSharedRedis } from '../redis'
import { buildDashboardData, type BuildDashboardInput } from './dashboard'
import type { AnalyticsDashboardResponse } from './contracts'
import { todayUtc } from './dates'

const CACHE_PREFIX = 'postify:analytics:dashboard:v2'
const VERSION_PREFIX = 'postify:analytics:dashboard:version'
const LOCK_PREFIX = 'postify:analytics:dashboard:lock'

interface LocalEntry {
  expiresAt: number
  data: AnalyticsDashboardResponse
}

const localCache = new Map<string, LocalEntry>()
const localVersions = new Map<string, number>()
const MAX_LOCAL_ENTRIES = 200

function hashKey(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

function normalizeCacheInput(input: BuildDashboardInput): Record<string, unknown> {
  const filters = input.filters ?? {}
  const now = input.now ?? new Date()
  return {
    from: filters.from ?? '',
    to: filters.to ?? '',
    today: todayUtc(now),
    brandId: filters.brandId ?? '',
    platform: filters.platform ?? '',
    accountId: filters.accountId ?? '',
    brandsPage: filters.brandsPage ?? '',
    brandsPageSize: filters.brandsPageSize ?? '',
    freshnessPage: filters.freshnessPage ?? '',
    freshnessPageSize: filters.freshnessPageSize ?? '',
    contentPage: filters.contentPage ?? '',
    contentPageSize: filters.contentPageSize ?? '',
    includeAccounts: filters.includeAccounts ?? '',
    accountsPage: filters.accountsPage ?? '',
    accountsPageSize: filters.accountsPageSize ?? '',
    allowedAccountIds: input.allowedAccountIds ? [...input.allowedAccountIds].sort() : null,
    restrictOptionsToScope: input.restrictOptionsToScope === true,
  }
}

function cacheTtlSeconds(env: Record<string, string | undefined> = process.env): number {
  const parsed = Number(env.ANALYTICS_CACHE_TTL_SECONDS)
  if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 3600) return Math.floor(parsed)
  return 60
}

export async function readAnalyticsCacheVersion(ownerId: string): Promise<string> {
  return readVersion(ownerId)
}

async function readVersion(ownerId: string): Promise<string> {
  const redis = await getSharedRedis()
  if (redis) {
    try {
      const value = await redis.get(`${VERSION_PREFIX}:${ownerId}`)
      return value ?? '0'
    } catch {
      // fall through to local fallback
    }
  }
  return String(localVersions.get(ownerId) ?? 0)
}

/**
 * Invalidates every cached dashboard variant for an owner by bumping a
 * version component in the cache key. Existing entries expire naturally; no
 * key scans are needed. Called after successful synchronization and brand
 * mapping changes.
 */
export async function invalidateAnalyticsCache(ownerId: string): Promise<void> {
  const redis = await getSharedRedis()
  if (redis) {
    try {
      await redis.incr(`${VERSION_PREFIX}:${ownerId}`)
    } catch {
      // fall through to local version bump so this process sees fresh data
    }
  }
  localVersions.set(ownerId, (localVersions.get(ownerId) ?? 0) + 1)
  for (const key of localCache.keys()) {
    if (key.startsWith(`${ownerId}:`)) localCache.delete(key)
  }
}

function pruneLocalCache(): void {
  if (localCache.size <= MAX_LOCAL_ENTRIES) return
  const now = Date.now()
  for (const [key, entry] of localCache.entries()) {
    if (entry.expiresAt <= now) localCache.delete(key)
  }
  while (localCache.size > MAX_LOCAL_ENTRIES) {
    const firstKey = localCache.keys().next().value
    if (firstKey === undefined) break
    localCache.delete(firstKey)
  }
}

async function releaseLock(redis: Awaited<ReturnType<typeof getSharedRedis>>, lockKey: string, token: string): Promise<void> {
  if (!redis) return
  try {
    await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      lockKey,
      token,
    )
  } catch {
    // best effort
  }
}

export interface CachedDashboardResult {
  data: AnalyticsDashboardResponse
  cacheStatus: 'HIT' | 'MISS' | 'BYPASS'
  cacheSource: 'memory' | 'redis' | null
}

/**
 * Short-TTL dashboard cache using the existing Redis instance with an
 * in-process L1 fallback. Keys include owner, cache version and all normalized
 * filters/pagination. A short Redis lock prevents cache stampedes when a cold
 * entry expires; losers briefly poll for the winner's value before computing.
 */
export async function getDashboardDataCached(input: BuildDashboardInput): Promise<CachedDashboardResult> {
  const env = input.env ?? process.env
  if (env.ANALYTICS_CACHE_DISABLED === 'true') {
    return { data: await buildDashboardData(input), cacheStatus: 'BYPASS', cacheSource: null }
  }
  const ownerId = input.owner.id
  const ttl = cacheTtlSeconds(env)
  const version = await readVersion(ownerId)
  const keyHash = hashKey({ ownerId, version, ...normalizeCacheInput(input) })
  const localKey = `${ownerId}:${version}:${keyHash}`
  const redisKey = `${CACHE_PREFIX}:${ownerId}:${version}:${keyHash}`
  const now = Date.now()

  const local = localCache.get(localKey)
  if (local && local.expiresAt > now) {
    return { data: local.data, cacheStatus: 'HIT', cacheSource: 'memory' }
  }
  if (local) localCache.delete(localKey)

  const redis = await getSharedRedis()
  if (redis) {
    try {
      const cached = await redis.get(redisKey)
      if (cached) {
        const data = JSON.parse(cached) as AnalyticsDashboardResponse
        localCache.set(localKey, { expiresAt: now + Math.min(ttl, 10) * 1000, data })
        pruneLocalCache()
        return { data, cacheStatus: 'HIT', cacheSource: 'redis' }
      }
    } catch {
      // invalid/corrupt cache entry — treat as miss
    }
  }

  let lockToken: string | null = null
  if (redis) {
    try {
      lockToken = randomUUID()
      const locked = await redis.set(`${LOCK_PREFIX}:${keyHash}`, lockToken, 'PX', 15_000, 'NX')
      if (locked !== 'OK') {
        // Another request is computing this key; wait for the winner's value
        // (up to the lock TTL), exiting early if the lock disappears without
        // producing a cache entry (e.g. the winner failed).
        const lockKey = `${LOCK_PREFIX}:${keyHash}`
        for (let attempt = 0; attempt < 120; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 100))
          const waited = await redis.get(redisKey).catch(() => null)
          if (waited) {
            const data = JSON.parse(waited) as AnalyticsDashboardResponse
            localCache.set(localKey, { expiresAt: Date.now() + Math.min(ttl, 10) * 1000, data })
            pruneLocalCache()
            return { data, cacheStatus: 'HIT', cacheSource: 'redis' }
          }
          const stillLocked = await redis.exists(lockKey).catch(() => 0)
          if (!stillLocked) break
        }
        lockToken = null // lock holder failed/timed out; compute independently
      }
    } catch {
      lockToken = null
    }
  }

  try {
    const data = await buildDashboardData(input)
    const expiresAt = Date.now() + ttl * 1000
    localCache.set(localKey, { expiresAt, data })
    pruneLocalCache()
    if (redis) {
      try {
        await redis.set(redisKey, JSON.stringify(data), 'EX', ttl)
      } catch {
        // caching is best-effort
      }
    }
    return { data, cacheStatus: 'MISS', cacheSource: null }
  } finally {
    if (redis && lockToken) {
      await releaseLock(redis, `${LOCK_PREFIX}:${keyHash}`, lockToken)
    }
  }
}
