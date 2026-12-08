import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { SocialAccount } from '@prisma/client'
import { prisma } from './prisma'
import { http } from './oauth/http'
import { decryptSecret, encryptSecret } from './secrets'
import { refreshBlueskySession } from './oauth/platforms'
import { refreshYouTubeToken } from './youtube'
import { refreshTikTokToken } from './oauth/tiktok'
import { refreshThreadsToken } from './oauth/threads'
import { blueskyAccessExpiry } from './oauth/bluesky-expiry'
import { safeCaptureException } from './sentry'
import { safeError } from './safe-error'
import { getSharedRedis } from './redis'

const REFRESH_LOCK_KEY = 'postify:token-refresh:lock'
const JIT_WINDOW_MS = 5 * 60_000
const REFRESHABLE = ['TWITTER', 'BLUESKY', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'THREADS'] as const

export class ReauthRequiredError extends Error {
  constructor(message = 'Reconnect this account before publishing.') {
    super(`[REAUTH_REQUIRED] ${message}`)
  }
}

async function acquireLock(key: string, ttl: number) {
  const redis = await getSharedRedis()
  if (!redis) return null
  const token = randomUUID()
  try {
    if (await redis.set(key, token, 'EX', ttl, 'NX') !== 'OK') return null
  } catch {
    return null
  }
  return async () => {
    try {
      await redis.eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
        1, key, token
      )
    } catch {
      // The lock expires on its own.
    }
  }
}

export function acquireRefreshLock() {
  return acquireLock(REFRESH_LOCK_KEY, 900)
}

export function isAuthRefreshError(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: { error?: string } } })?.response
  const code = response?.data?.error
  return code === 'invalid_grant' || code === 'invalid_token' || code === 'ExpiredToken' || code === 'InvalidToken'
}

function readAccount(id: string, userId: string) {
  return prisma.socialAccount.findFirst({ where: { id, userId, isActive: true } })
}

function dueForRefresh(account: SocialAccount, horizon: number): boolean {
  return Boolean(account.tokenExpiry && account.tokenExpiry.getTime() <= horizon &&
    account.refreshToken && REFRESHABLE.some(platform => platform === account.platform))
}

async function requestReplacement(account: SocialAccount, refreshToken: string) {
  if (account.platform === 'THREADS') {
    const refreshed = await refreshThreadsToken(refreshToken)
    return {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.accessToken,
      tokenExpiry: refreshed.tokenExpiry,
    }
  }
  if (account.platform === 'TIKTOK') {
    const refreshed = await refreshTikTokToken(refreshToken)
    return {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      tokenExpiry: refreshed.tokenExpiry,
    }
  }
  if (account.platform === 'YOUTUBE') {
    const refreshed = await refreshYouTubeToken(refreshToken)
    return {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      tokenExpiry: refreshed.tokenExpiry,
    }
  }
  if (account.platform === 'BLUESKY') {
    const { accessJwt, refreshJwt } = await refreshBlueskySession(refreshToken)
    return { accessToken: accessJwt, refreshToken: refreshJwt, tokenExpiry: blueskyAccessExpiry(accessJwt) }
  }
  const twitter = account.platform === 'TWITTER'
  const id = twitter ? process.env.TWITTER_CLIENT_ID : process.env.PINTEREST_CLIENT_ID
  const secret = twitter ? process.env.TWITTER_CLIENT_SECRET : process.env.PINTEREST_CLIENT_SECRET
  const credentials = Buffer.from(`${id}:${secret}`).toString('base64')
  const endpoint = twitter ? 'https://api.twitter.com/2/oauth2/token' : 'https://api.pinterest.com/v5/oauth/token'
  const res = await http.post(endpoint,
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
    { headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' } }
  )
  const seconds = Number(res.data.expires_in)
  return {
    accessToken: res.data.access_token,
    refreshToken: res.data.refresh_token ?? refreshToken,
    tokenExpiry: Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000) : null,
  }
}

async function refreshGrant(account: SocialAccount, horizon: number, waitForRotation: boolean) {
  if (!dueForRefresh(account, horizon) || !account.refreshToken) return account
  const refreshToken = decryptSecret(account.refreshToken)
  const grant = createHash('sha256').update(refreshToken).digest('hex')
  const release = await acquireLock(`${REFRESH_LOCK_KEY}:${account.platform}:${grant}`, 90)
  if (!release) {
    if (!waitForRotation) return account
    for (let attempt = 0; attempt < 12; attempt++) {
      await delay(250)
      const current = await readAccount(account.id, account.userId)
      if (!current) throw new ReauthRequiredError()
      if (current.accessToken !== account.accessToken || !dueForRefresh(current, horizon)) return current
    }
    throw new Error('Account token refresh is temporarily unavailable. Try again.')
  }

  try {
    const current = await readAccount(account.id, account.userId)
    if (!current) throw new ReauthRequiredError()
    if (current.refreshToken !== account.refreshToken || current.accessToken !== account.accessToken ||
        !dueForRefresh(current, horizon)) return current
    const grantVersion = {
      id: current.id,
      userId: current.userId,
      isActive: true,
      accessToken: current.accessToken,
      refreshToken: current.refreshToken,
    }
    try {
      const updated = await requestReplacement(current, refreshToken)
      if (typeof updated.accessToken !== 'string' || typeof updated.refreshToken !== 'string' ||
          !updated.accessToken || !updated.refreshToken || !updated.tokenExpiry || updated.tokenExpiry <= new Date()) {
        throw new Error('Provider returned an incomplete token refresh response')
      }
      await prisma.socialAccount.updateMany({
        where: grantVersion,
        data: {
          accessToken: encryptSecret(updated.accessToken),
          refreshToken: encryptSecret(updated.refreshToken),
          tokenExpiry: updated.tokenExpiry,
        },
      })
    } catch (error) {
      if (!isAuthRefreshError(error)) throw error
      const result = await prisma.socialAccount.updateMany({
        where: grantVersion,
        data: { isActive: false, tokenExpiry: new Date(0), accessToken: '', refreshToken: null, pageToken: null },
      })
      if (result.count) throw new ReauthRequiredError()
    }
    const replacement = await readAccount(account.id, account.userId)
    if (!replacement) throw new ReauthRequiredError()
    return replacement
  } finally {
    await release()
  }
}

export async function getPublishAccount(id: string, userId: string, allowRefresh = true): Promise<SocialAccount> {
  const active = await readAccount(id, userId)
  if (!active) throw new ReauthRequiredError()
  const account = allowRefresh ? await refreshGrant(active, Date.now() + JIT_WINDOW_MS, true) : active
  if (!account.accessToken) throw new ReauthRequiredError()
  if (account.tokenExpiry && account.tokenExpiry <= new Date()) {
    throw new ReauthRequiredError('The access token expired. Reconnect this account before publishing.')
  }
  return account
}

export async function refreshExpiringTokens() {
  const release = await acquireRefreshLock()
  if (!release) return { skipped: true as const }
  try {
    const horizon = Date.now() + 7 * 24 * 60 * 60_000
    const accounts = await prisma.socialAccount.findMany({
      where: {
        platform: { in: [...REFRESHABLE] },
        isActive: true,
        tokenExpiry: { lte: new Date(horizon) },
        refreshToken: { not: null },
      },
    })
    for (const account of accounts) {
      try {
        await refreshGrant(account, horizon, false)
      } catch (error) {
        if (error instanceof ReauthRequiredError) continue
        console.error(`[TokenRefresh] Failed for account ${account.id} (${account.platform}):`, safeError(error))
        safeCaptureException(error, { phase: 'token-refresh', platform: account.platform })
      }
    }
  } finally {
    await release()
  }
}
