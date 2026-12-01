import { randomBytes } from 'crypto'

/**
 * Temporary store for in-flight OAuth results (access tokens, page lists…)
 * between the provider callback and the user's "which accounts?" save step.
 *
 * Security properties:
 *  - the key is never returned to the browser as the only credential: every
 *    read/consume is bound to the authenticated user that started the flow.
 *  - entries expire (5 min) and are single-use (`consume` tombstones the data
 *    and wipes the plaintext tokens, so a replayed key yields nothing).
 *  - repeated access with the wrong userId destroys the entry (key guessing is
 *    infeasible with 192 bits, but a stolen key should not survive probing).
 *
 * Limitation: the store is per-process. Postify runs a single web process;
 * if it is ever scaled horizontally this must move to Redis.
 */

const TTL_MS = 5 * 60 * 1000
const MAX_ENTRIES = 1000
const MAX_BAD_ATTEMPTS = 5

export interface PendingEntry {
  data: unknown
  userId: string
  expiresAt: number
  consumedAt?: number
  badAttempts?: number
}

const store = new Map<string, PendingEntry>()

export function storeOAuthData(data: unknown, userId: string): string {
  if (!userId) throw new Error('storeOAuthData requires an authenticated userId')
  const key = randomBytes(24).toString('hex')
  store.set(key, { data, userId, expiresAt: Date.now() + TTL_MS })
  if (store.size > MAX_ENTRIES) prune()
  return key
}

function liveEntry(key: string): PendingEntry | null {
  const entry = store.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    store.delete(key)
    return null
  }
  return entry
}

function recordBadAttempt(key: string, entry: PendingEntry) {
  entry.badAttempts = (entry.badAttempts ?? 0) + 1
  if (entry.badAttempts >= MAX_BAD_ATTEMPTS) {
    store.delete(key)
    console.warn('[OAuth] pending key destroyed after repeated owner mismatch')
  }
}

/** Read (without consuming) an entry owned by `userId`. */
export function peekOAuthData<T>(key: string, userId: string): T | null {
  const entry = liveEntry(key)
  if (!entry) return null
  if (entry.userId !== userId) {
    recordBadAttempt(key, entry)
    return null
  }
  if (entry.consumedAt) return null
  return entry.data as T
}

/** Single-use read: wipes the payload so the key cannot be replayed. */
export function consumeOAuthData<T>(key: string, userId: string): T | null {
  const entry = liveEntry(key)
  if (!entry) return null
  if (entry.userId !== userId) {
    recordBadAttempt(key, entry)
    return null
  }
  if (entry.consumedAt) {
    console.warn('[OAuth] rejected replay of an already-consumed pending key')
    return null
  }
  const data = entry.data as T
  entry.consumedAt = Date.now()
  entry.data = null
  return data
}

function prune() {
  const now = Date.now()
  for (const [key, entry] of store) {
    if (now > entry.expiresAt) store.delete(key)
  }
}

/** Test helper: drop every entry. */
export function __clearOAuthTempStore() {
  store.clear()
}

/** Test helper: entry count (expired entries included until pruned). */
export function __oauthTempStoreSize() {
  return store.size
}
