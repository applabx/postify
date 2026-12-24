import { createHash, randomUUID } from 'node:crypto'
import { getSharedRedis } from '../redis'
import { buildDashboardData, type BuildDashboardInput } from './dashboard'
import type { AnalyticsDashboardResponse } from './contracts'
import { todayUtc } from './dates'

const CACHE_PREFIX = 'postify:analytics:dashboard:v3'
const VERSION_PREFIX = 'postify:analytics:dashboard:version'
const LOCK_PREFIX = 'postify:analytics:dashboard:lock'
const SWR_LOCK_PREFIX = 'postify:analytics:dashboard:swr-lock'
const STATS_KEY = 'postify:analytics:cache:stats'

interface LocalEntry {
  data: AnalyticsDashboardResponse
  freshUntil: number
  staleUntil: number
  generatedAt: number
}

interface CacheEnvelope {
  v: 2
  data: AnalyticsDashboardResponse
  freshUntil: number
  staleUntil: number
  generatedAt: number
}

const localCache = new Map<string, LocalEntry>()
const localVersions = new Map<string, number>()
const backgroundRefreshes = new Set<string>()
const MAX_LOCAL_ENTRIES = 200

type CacheEvent = 'hitMemory' | 'hitRedis' | 'stale' | 'miss' | 'bypass' | 'backgroundRefresh' | 'prewarm'

const localStats: Record<CacheEvent, number> = {
  hitMemory: 0,
  hitRedis: 0,
  stale: 0,
  miss: 0,
  bypass: 0,
  backgroundRefresh: 0,
  prewarm: 0,
}

function recordCacheEvent(event: CacheEvent): void {
  localStats[event]++
  // Best-effort cross-process counters; never block or fail the request path.
  void (async () => {
    try {
      const redis = await getSharedRedis()
      if (redis) await redis.hincrby(STATS_KEY, event, 1)
    } catch {
      // ignore stats failures
    }
  })()
}

export async function getAnalyticsCacheStats(): Promise<{
  process: Record<CacheEvent, number> & { total: number }
  redis: Record<string, number> | null
}> {
  const processStats = {
    ...localStats,
    total: Object.values(localStats).reduce((sum, value) => sum + value, 0),
  }
  let redisStats: Record<string, number> | null = null
  try {
    const redis = await getSharedRedis()
    if (redis) {
      const raw = await redis.hgetall(STATS_KEY)
      redisStats = {}
      for (const [key, value] of Object.entries(raw)) {
        const numeric = Number(value)
        if (Number.isFinite(numeric)) redisStats[key] = numeric
      }
    }
  } catch {
    redisStats = null
  }
  return { process: processStats, redis: redisStats }
}

export function resetLocalAnalyticsCacheStatsForTests(): void {
  for (const key of Object.keys(localStats) as CacheEvent[]) localStats[key] = 0
}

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
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 3600) return Math.floor(parsed)
  return 60
}

function cacheStaleSeconds(env: Record<string, string | undefined> = process.env): number {
  const parsed = Number(env.ANALYTICS_SWR_SECONDS)
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 3600) return Math.floor(parsed)
  return 300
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
 * key scans are needed. Called after successful synchronization, brand
 * mapping changes, website/GA4 changes and UTM link updates.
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
    if (entry.staleUntil <= now) localCache.delete(key)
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

function parseEnvelope(raw: string): CacheEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CacheEnvelope> & { data?: AnalyticsDashboardResponse }
    if (!parsed || typeof parsed !== 'object' || !parsed.data) return null
    if (typeof parsed.freshUntil === 'number' && typeof parsed.staleUntil === 'number') {
      return {
        v: 2,
        data: parsed.data,
        freshUntil: parsed.freshUntil,
        staleUntil: parsed.staleUntil,
        generatedAt: typeof parsed.generatedAt === 'number' ? parsed.generatedAt : Date.now(),
      }
    }
    // Defensive fallback for legacy entries without SWR metadata.
    return {
      v: 2,
      data: parsed.data,
      freshUntil: Date.now() + 10_000,
      staleUntil: Date.now() + 10_000,
      generatedAt: Date.now(),
    }
  } catch {
    return null
  }
}

function toEnvelope(data: AnalyticsDashboardResponse, freshUntil: number, staleUntil: number): CacheEnvelope {
  return { v: 2, data, freshUntil, staleUntil, generatedAt: Date.now() }
}

function writeLocal(localKey: string, envelope: CacheEnvelope): void {
  localCache.set(localKey, {
    data: envelope.data,
    freshUntil: envelope.freshUntil,
    staleUntil: envelope.staleUntil,
    generatedAt: envelope.generatedAt,
  })
  pruneLocalCache()
}

async function writeRedisEnvelope(
  redis: Awaited<ReturnType<typeof getSharedRedis>>,
  redisKey: string,
  envelope: CacheEnvelope,
  totalTtlSeconds: number,
): Promise<void> {
  if (!redis) return
  try {
    await redis.set(redisKey, JSON.stringify(envelope), 'EX', Math.max(5, totalTtlSeconds))
  } catch {
    // caching is best-effort
  }
}

export interface CachedDashboardResult {
  data: AnalyticsDashboardResponse
  cacheStatus: 'HIT' | 'MISS' | 'STALE' | 'BYPASS'
  cacheSource: 'memory' | 'redis' | null
  ageSeconds: number
  freshUntil: string | null
  staleUntil: string | null
  refreshing: boolean
}

function resultFromEntry(
  entry: { data: AnalyticsDashboardResponse; freshUntil: number; staleUntil: number; generatedAt: number },
  cacheStatus: CachedDashboardResult['cacheStatus'],
  cacheSource: CachedDashboardResult['cacheSource'],
  refreshing: boolean,
): CachedDashboardResult {
  const now = Date.now()
  return {
    data: entry.data,
    cacheStatus,
    cacheSource,
    ageSeconds: Math.max(0, Math.round((now - entry.generatedAt) / 1000)),
    freshUntil: new Date(entry.freshUntil).toISOString(),
    staleUntil: new Date(entry.staleUntil).toISOString(),
    refreshing,
  }
}

async function refreshInBackground(input: {
  input: BuildDashboardInput
  localKey: string
  redisKey: string
  lockKey: string
  ttl: number
  staleTtl: number
  redis: Awaited<ReturnType<typeof getSharedRedis>>
}): Promise<void> {
  const { input: buildInput, localKey, redisKey, lockKey, ttl, staleTtl, redis } = input
  if (backgroundRefreshes.has(localKey)) return
  backgroundRefreshes.add(localKey)
  recordCacheEvent('backgroundRefresh')
  let lockToken: string | null = null
  if (redis) {
    try {
      lockToken = randomUUID()
      const locked = await redis.set(lockKey, lockToken, 'PX', 20_000, 'NX')
      if (locked !== 'OK') {
        backgroundRefreshes.delete(localKey)
        return
      }
    } catch {
      lockToken = null
    }
  }
  void (async () => {
    try {
      const data = await buildDashboardData(buildInput)
      const freshUntil = Date.now() + ttl * 1000
      const staleUntil = freshUntil + staleTtl * 1000
      const envelope = toEnvelope(data, freshUntil, staleUntil)
      writeLocal(localKey, envelope)
      await writeRedisEnvelope(redis, redisKey, envelope, ttl + staleTtl)
    } catch (error) {
      console.error('[AnalyticsCache] background refresh failed:', error instanceof Error ? error.message : 'unknown')
    } finally {
      if (redis && lockToken) await releaseLock(redis, lockKey, lockToken)
      backgroundRefreshes.delete(localKey)
    }
  })()
}

/**
 * Dashboard cache using Redis + in-process L1 with stale-while-revalidate.
 *
 * - fresh hit (now < freshUntil): returned immediately (HIT)
 * - stale hit (freshUntil <= now < staleUntil): returned immediately with
 *   cacheStatus STALE while one background refresh rebuilds the entry
 * - expired/missing: stampede-protected synchronous build (MISS)
 *
 * Keys include owner, cache version and all normalized filters/pagination.
 * Version bumps invalidate all variants. Freshness metadata is returned so
 * callers can show age/staleness indicators instead of silently serving stale data.
 */
export async function getDashboardDataCached(input: BuildDashboardInput): Promise<CachedDashboardResult> {
  const env = input.env ?? process.env
  if (env.ANALYTICS_CACHE_DISABLED === 'true') {
    recordCacheEvent('bypass')
    const data = await buildDashboardData(input)
    return {
      data,
      cacheStatus: 'BYPASS',
      cacheSource: null,
      ageSeconds: 0,
      freshUntil: null,
      staleUntil: null,
      refreshing: false,
    }
  }
  const ownerId = input.owner.id
  const ttl = cacheTtlSeconds(env)
  const staleTtl = cacheStaleSeconds(env)
  const version = await readVersion(ownerId)
  const keyHash = hashKey({ ownerId, version, ...normalizeCacheInput(input) })
  const localKey = `${ownerId}:${version}:${keyHash}`
  const redisKey = `${CACHE_PREFIX}:${ownerId}:${version}:${keyHash}`
  const lockKey = `${LOCK_PREFIX}:${keyHash}`
  const swrLockKey = `${SWR_LOCK_PREFIX}:${keyHash}`
  const now = Date.now()

  const local = localCache.get(localKey)
  if (local && local.freshUntil > now) {
    recordCacheEvent('hitMemory')
    return resultFromEntry(local, 'HIT', 'memory', false)
  }
  if (local && local.staleUntil > now) {
    recordCacheEvent('stale')
    void getSharedRedis()
      .then(redis => refreshInBackground({ input, localKey, redisKey, lockKey: swrLockKey, ttl, staleTtl, redis }))
      .catch(() => {})
    return resultFromEntry(local, 'STALE', 'memory', true)
  }
  if (local) localCache.delete(localKey)

  const redis = await getSharedRedis()
  if (redis) {
    try {
      const cached = await redis.get(redisKey)
      if (cached) {
        const envelope = parseEnvelope(cached)
        if (envelope) {
          if (envelope.freshUntil > now) {
            writeLocal(localKey, envelope)
            recordCacheEvent('hitRedis')
            return resultFromEntry(envelope, 'HIT', 'redis', false)
          }
          if (envelope.staleUntil > now) {
            writeLocal(localKey, envelope)
            recordCacheEvent('stale')
            void refreshInBackground({ input, localKey, redisKey, lockKey: swrLockKey, ttl, staleTtl, redis })
            return resultFromEntry(envelope, 'STALE', 'redis', true)
          }
        }
      }
    } catch {
      // invalid/corrupt cache entry — treat as miss
    }
  }

  let lockToken: string | null = null
  if (redis) {
    try {
      lockToken = randomUUID()
      const locked = await redis.set(lockKey, lockToken, 'PX', 15_000, 'NX')
      if (locked !== 'OK') {
        // Another request is computing this key; wait for the winner's value
        // (up to the lock TTL), exiting early if the lock disappears without
        // producing a cache entry (e.g. the winner failed).
        for (let attempt = 0; attempt < 120; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 100))
          const waited = await redis.get(redisKey).catch(() => null)
          if (waited) {
            const envelope = parseEnvelope(waited)
            if (envelope) {
              writeLocal(localKey, envelope)
              recordCacheEvent('hitRedis')
              return resultFromEntry(envelope, envelope.freshUntil > Date.now() ? 'HIT' : 'STALE', 'redis', envelope.freshUntil <= Date.now())
            }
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
    const freshUntil = Date.now() + ttl * 1000
    const staleUntil = freshUntil + staleTtl * 1000
    const envelope = toEnvelope(data, freshUntil, staleUntil)
    writeLocal(localKey, envelope)
    await writeRedisEnvelope(redis, redisKey, envelope, ttl + staleTtl)
    recordCacheEvent('miss')
    return resultFromEntry(envelope, 'MISS', null, false)
  } finally {
    if (redis && lockToken) {
      await releaseLock(redis, lockKey, lockToken)
    }
  }
}

/**
 * Prewarms a fresh dashboard cache entry (used by the scheduled warm job and
 * available for operational warmup). Writes both local and Redis entries.
 */
export async function prewarmDashboardCache(input: BuildDashboardInput): Promise<CachedDashboardResult> {
  const env = input.env ?? process.env
  const ttl = cacheTtlSeconds(env)
  const staleTtl = cacheStaleSeconds(env)
  const ownerId = input.owner.id
  const version = await readVersion(ownerId)
  const keyHash = hashKey({ ownerId, version, ...normalizeCacheInput(input) })
  const localKey = `${ownerId}:${version}:${keyHash}`
  const redisKey = `${CACHE_PREFIX}:${ownerId}:${version}:${keyHash}`
  const data = await buildDashboardData(input)
  const freshUntil = Date.now() + ttl * 1000
  const staleUntil = freshUntil + staleTtl * 1000
  const envelope = toEnvelope(data, freshUntil, staleUntil)
  writeLocal(localKey, envelope)
  const redis = await getSharedRedis()
  await writeRedisEnvelope(redis, redisKey, envelope, ttl + staleTtl)
  recordCacheEvent('prewarm')
  return resultFromEntry(envelope, 'MISS', null, false)
}
