import { http } from './oauth/http'
import { decryptSecret } from './secrets'
import { inspectTelegramChannel } from './oauth/telegram'
import { inspectWordPressSite, splitBasicCredential } from './oauth/wordpress'
import { listYouTubeChannels } from './youtube'
import { getTikTokUser } from './oauth/tiktok'
import { getThreadsProfile } from './oauth/threads'
import { blueskyApiOrigin, getBlueskyVideoLimits } from './oauth/bluesky'
import { linkedInApiVersion, verifyLinkedInDestination } from './oauth/linkedin'

/**
 * Non-destructive connection diagnostics.
 *
 * Uses the account's own encrypted credentials inside the application runtime,
 * performs a single read-only identity request per platform and returns only
 * sanitized facts. Raw tokens, headers and provider bodies are never returned.
 */

export type ProbeState = 'confirmed' | 'failed' | 'unsupported'

export interface AccountLike {
  id: string
  platform: string
  accountType: string
  name: string
  externalId: string
  handle?: string | null
  accessToken: string
  pageToken?: string | null
  pageId?: string | null
  tokenExpiry?: Date | null
  isActive?: boolean
}

export interface HealthResult {
  accountId: string
  platform: string
  accountType: string
  name: string
  externalId: string
  isActive: boolean
  tokenExpiry: string | null
  tokenExpired: boolean
  identity: ProbeState
  identityDetail: string | null
  /** Sanitized, Bluesky-specific video eligibility detail (null for other platforms). */
  videoDetail: string | null
  apiVersion: string | null
  publishingCapability: 'implemented' | 'unsupported'
  reconnectRequired: boolean
  checkedAt: string
  error: string | null
}

class YouTubeChannelError extends Error {
  constructor() { super('This Google account has no YouTube channel. Create one and reconnect.') }
}

class WordPressCredentialError extends Error {
  constructor() { super('WordPress credentials are invalid — reconnect the site.') }
}

function isExpired(account: AccountLike, now = Date.now()): boolean {
  return !!account.tokenExpiry && account.tokenExpiry.getTime() <= now
}

export function baseHealth(account: AccountLike, now = Date.now()): HealthResult {
  const expired = isExpired(account, now)
  return {
    accountId: account.id,
    platform: account.platform,
    accountType: account.accountType,
    name: account.name,
    externalId: account.externalId,
    isActive: account.isActive !== false,
    tokenExpiry: account.tokenExpiry ? account.tokenExpiry.toISOString() : null,
    tokenExpired: expired,
    identity: 'unsupported',
    identityDetail: null,
    videoDetail: null,
    apiVersion: null,
    publishingCapability: [
      'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'TWITTER', 'BLUESKY', 'PINTEREST', 'TUMBLR', 'TELEGRAM', 'WORDPRESS', 'YOUTUBE', 'TIKTOK', 'THREADS',
    ].includes(account.platform) ? 'implemented' : 'unsupported',
    reconnectRequired: account.isActive === false || expired,
    checkedAt: new Date(now).toISOString(),
    error: null,
  }
}

/** One read-only identity request. Never logs or returns the credential. */
export async function probeIdentity(account: AccountLike): Promise<HealthResult> {
  const result = baseHealth(account)
  if (account.isActive === false) {
    return { ...result, identity: 'failed', error: 'Account is disconnected — reconnect required' }
  }
  if (result.tokenExpired) {
    return { ...result, identity: 'failed', error: 'Access token expired — reconnect required' }
  }

  const token = decryptSecret(account.accessToken)
  const headers = { Authorization: `Bearer ${token}` }
  const timeout = 8000

  try {
    switch (account.platform) {
      case 'LINKEDIN': {
        // The posting app is provisioned for r_basicprofile + Community
        // Management organization scopes, not OpenID Connect /userinfo.
        try {
          const detail = await verifyLinkedInDestination(token, account.accountType, account.externalId)
          return {
            ...result,
            identity: 'confirmed',
            identityDetail: detail,
            apiVersion: linkedInApiVersion(),
          }
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: status ? `Provider rejected the LinkedIn destination check (HTTP ${status})` : (error instanceof Error ? error.message : 'LinkedIn destination check failed'),
            reconnectRequired: status === 401 || result.reconnectRequired,
          }
        }
      }
      case 'BLUESKY': {
        const res = await http.get(`${blueskyApiOrigin()}/xrpc/com.atproto.server.getSession`, { headers, timeout })
        const emailConfirmed = typeof res.data?.emailConfirmed === 'boolean' ? res.data.emailConfirmed : undefined
        let videoDetail: string | null = null
        if (emailConfirmed === false) {
          videoDetail = 'Video: blocked — verify the account email in Bluesky settings.'
        } else {
          try {
            const limits = await getBlueskyVideoLimits(token)
            if (!limits.canUpload) {
              videoDetail = `Video: blocked — ${limits.message || limits.error || 'this account cannot upload video right now.'}`
            } else {
              const videos = typeof limits.remainingDailyVideos === 'number' ? `${limits.remainingDailyVideos} videos` : null
              const bytes = typeof limits.remainingDailyBytes === 'number' ? `${(limits.remainingDailyBytes / 1_000_000_000).toFixed(1)} GB` : null
              videoDetail = `Video: eligible${videos || bytes ? ` · ${[videos, bytes].filter(Boolean).join(' / ')} left today` : ''}`
            }
          } catch (error) {
            const code = (error as { code?: string })?.code
            if (code === 'reauth') {
              return {
                ...result,
                identity: 'failed',
                error: error instanceof Error ? error.message : 'Bluesky video check failed',
                reconnectRequired: true,
              }
            }
            videoDetail = `Video: eligibility check failed — ${error instanceof Error ? error.message : 'provider error'}`
          }
        }
        return {
          ...result,
          identity: 'confirmed',
          identityDetail: String(res.data?.handle ?? ''),
          videoDetail,
        }
      }
      case 'FACEBOOK':
      case 'INSTAGRAM': {
        const pageToken = account.pageToken ? decryptSecret(account.pageToken) : token
        const res = await http.get('https://graph.facebook.com/v23.0/me', {
          headers: { Authorization: `Bearer ${pageToken}` },
          params: { fields: 'id,name' },
          timeout,
        })
        return {
          ...result,
          identity: 'confirmed',
          identityDetail: String(res.data?.name ?? res.data?.id ?? ''),
          apiVersion: process.env.META_GRAPH_VERSION || 'v23.0',
        }
      }
      case 'TWITTER': {
        const res = await http.get('https://api.twitter.com/2/users/me', { headers, timeout })
        return { ...result, identity: 'confirmed', identityDetail: String(res.data?.data?.username ?? '') }
      }
      case 'PINTEREST': {
        const res = await http.get('https://api.pinterest.com/v5/user_account', { headers, timeout })
        return { ...result, identity: 'confirmed', identityDetail: String(res.data?.username ?? '') }
      }
      case 'THREADS': {
        try {
          const profile = await getThreadsProfile(token)
          if (profile.id !== account.externalId) throw new Error('Threads account identity changed — reconnect.')
          return { ...result, identity: 'confirmed', identityDetail: profile.name, apiVersion: 'v1.0' }
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: error instanceof Error ? error.message : 'Threads check failed',
            reconnectRequired: status === 401 || status === 403 || result.reconnectRequired,
          }
        }
      }
      case 'TIKTOK': {
        try {
          const user = await getTikTokUser(token)
          if (user.openId !== account.externalId) throw new Error('TikTok account identity changed — reconnect.')
          return { ...result, identity: 'confirmed', identityDetail: user.displayName, apiVersion: 'v2' }
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: error instanceof Error ? error.message : 'TikTok check failed',
            reconnectRequired: status === 401 || status === 403 || result.reconnectRequired,
          }
        }
      }
      case 'YOUTUBE': {
        try {
          const channels = await listYouTubeChannels(token)
          const channel = channels.find(candidate => candidate.id === account.externalId) ?? channels[0]
          if (!channel) throw new YouTubeChannelError()
          return {
            ...result,
            identity: 'confirmed',
            identityDetail: channel.title,
            apiVersion: 'v3',
          }
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: error instanceof Error ? error.message : 'YouTube check failed',
            reconnectRequired: status === 401 || status === 403 || result.reconnectRequired,
          }
        }
      }
      case 'WORDPRESS': {
        try {
          const credential = splitBasicCredential(token)
          if (!credential) throw new WordPressCredentialError()
          const identity = await inspectWordPressSite({
            siteUrl: account.externalId,
            username: credential.username,
            applicationPassword: credential.password,
            requestTimeoutMs: timeout,
          })
          return {
            ...result,
            identity: 'confirmed',
            identityDetail: `${identity.site.name} · ${identity.user.name}`,
            apiVersion: 'wp/v2',
          }
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: error instanceof Error ? error.message : 'WordPress check failed',
            reconnectRequired: status === 401 || status === 403 || result.reconnectRequired,
          }
        }
      }
      case 'TELEGRAM': {
        // Telegram is token-based: verify the bot token, the channel, and the
        // bot's posting rights in one non-destructive check.
        try {
          const connection = await inspectTelegramChannel(token, account.externalId, timeout)
          return {
            ...result,
            identity: 'confirmed',
            identityDetail: connection.bot.username ? `@${connection.bot.username}` : String(connection.bot.id),
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Telegram check failed'
          const status = (error as { response?: { status?: number } })?.response?.status
          return {
            ...result,
            identity: 'failed',
            error: message,
            // A rejected token needs reconnecting; missing channel rights do not.
            reconnectRequired: status === 401 || result.reconnectRequired,
          }
        }
      }
      default:
        return { ...result, identity: 'unsupported', error: 'No non-destructive identity probe for this platform' }
    }
  } catch (err) {
    // sanitize: status only, never a body or header
    const status = (err as { response?: { status?: number } })?.response?.status
    return {
      ...result,
      identity: 'failed',
      error: status ? `Provider rejected the identity request (HTTP ${status})` : 'Provider unreachable or timed out',
      reconnectRequired: status === 401 || status === 403 || result.reconnectRequired,
    }
  }
}
