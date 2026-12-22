import type { SocialAccount } from '@prisma/client'
import { decryptSecret } from './secrets'
import { http } from './oauth/http'
import { getLinkedInAdminPages, getLinkedInMemberUrn, linkedInApiVersion } from './oauth/linkedin'
import { getFacebookPages, getInstagramAccount, getMetaEffectiveExpiry, getMetaTokenInfo, META_GRAPH_VERSION, type MetaTokenInfo } from './oauth/meta'
import { inspectTelegramChannel } from './oauth/telegram'
import { inspectWordPressSite, splitBasicCredential } from './oauth/wordpress'
import { listYouTubeChannels } from './youtube'
import { getTikTokUser } from './oauth/tiktok'
import { getThreadsProfile } from './oauth/threads'
import { blueskyApiOrigin } from './oauth/bluesky'

const META_PUBLISH_SCOPES = ['pages_manage_posts', 'pages_show_list', 'instagram_content_publish'] as const
const bearer = (token: string) => ({
  headers: { Authorization: `Bearer ${token}` },
  timeout: 8_000,
  maxRedirects: 0,
})

export function verifiedMetaPublishingScopes(info: MetaTokenInfo, targetIds: Array<string | null>) {
  const relevant = new Set(targetIds.filter(Boolean))
  return META_PUBLISH_SCOPES.filter(scope => {
    if (!info.scopes?.includes(scope)) return false
    const grants = info.granular_scopes?.filter(grant => grant.scope === scope) ?? []
    return grants.length === 0 || grants.some(grant =>
      grant.target_ids.length === 0 || grant.target_ids.some(id => relevant.has(id)),
    )
  })
}

export async function inspectProviderAccount(account: SocialAccount) {
  const token = decryptSecret(account.accessToken)
  switch (account.platform) {
    case 'LINKEDIN': {
      if (account.accountType === 'PAGE' && account.pageId) {
        const pages = await getLinkedInAdminPages(token)
        return {
          version: linkedInApiVersion(),
          tokenAccepted: true,
          identityMatches: pages.some(page => page.urn === account.pageId),
          publishAccess: 'unverified',
        }
      }
      const me = await http.get<{ id: string }>('https://api.linkedin.com/v2/me', bearer(token))
      return {
        version: linkedInApiVersion(),
        tokenAccepted: true,
        identityMatches: getLinkedInMemberUrn(me.data.id) === getLinkedInMemberUrn(account.externalId),
        publishAccess: 'unverified',
      }
    }
    case 'BLUESKY': {
      const session = await http.get<{ did: string }>(`${blueskyApiOrigin()}/xrpc/com.atproto.server.getSession`, bearer(token))
      return { tokenAccepted: true, identityMatches: session.data.did === account.externalId, publishAccess: 'unverified' }
    }
    case 'TWITTER': {
      const me = await http.get<{ data?: { id: string } }>('https://api.twitter.com/2/users/me', bearer(token))
      return { version: '2', tokenAccepted: true, identityMatches: me.data.data?.id === account.externalId, publishAccess: 'unverified' }
    }
    case 'FACEBOOK':
    case 'INSTAGRAM': {
      const pageToken = account.pageToken ? decryptSecret(account.pageToken) : token
      const info = await getMetaTokenInfo(pageToken)
      const pageId = account.pageId || info.profile_id || (account.platform === 'FACEBOOK' ? account.externalId : null)
      const scopes = verifiedMetaPublishingScopes(info, [pageId, account.externalId])
      if (!info.is_valid || !pageId || !/^[0-9]+$/.test(pageId)) {
        return { version: META_GRAPH_VERSION, tokenAccepted: info.is_valid, identityMatches: null, scopes }
      }
      const [pages, instagram] = await Promise.allSettled([
        getFacebookPages(token, pageId),
        account.platform === 'INSTAGRAM' ? getInstagramAccount(pageId, pageToken) : Promise.resolve(null),
      ])
      const page = pages.status === 'fulfilled' ? pages.value.find(candidate => candidate.id === pageId) : undefined
      const linked = account.platform === 'INSTAGRAM' && instagram.status === 'fulfilled'
        ? instagram.value?.id === account.externalId
        : null
      return {
        version: META_GRAPH_VERSION,
        tokenAccepted: info.is_valid,
        identityMatches: account.platform === 'FACEBOOK'
          ? (info.profile_id ? info.profile_id === account.externalId : (page ? page.id === account.externalId : null))
          : linked,
        expiry: getMetaEffectiveExpiry(info),
        scopes,
        pageTasks: page?.tasks?.filter((task: unknown) => typeof task === 'string') ?? null,
        instagramLinked: linked,
        publishAccess: 'unverified',
      }
    }
    case 'THREADS': {
      const profile = await getThreadsProfile(token)
      return {
        version: 'v1.0',
        tokenAccepted: true,
        identityMatches: profile.id === account.externalId,
        publishAccess: 'unverified',
        username: profile.username,
      }
    }
    case 'TIKTOK': {
      const user = await getTikTokUser(token)
      return {
        version: 'v2',
        tokenAccepted: true,
        identityMatches: user.openId === account.externalId,
        publishAccess: 'unverified',
        creatorUsername: user.username,
      }
    }
    case 'YOUTUBE': {
      const channels = await listYouTubeChannels(token)
      const channel = channels.find(candidate => candidate.id === account.externalId)
      return {
        version: 'v3',
        tokenAccepted: true,
        identityMatches: Boolean(channel),
        // Upload scope is granted at connect; actual upload is not exercised here.
        publishAccess: 'unverified',
        channelTitle: channel?.title ?? null,
      }
    }
    case 'WORDPRESS': {
      const credential = splitBasicCredential(token)
      if (!credential) throw new Error('WordPress credentials are invalid — reconnect the site.')
      const identity = await inspectWordPressSite({
        siteUrl: account.externalId,
        username: credential.username,
        applicationPassword: credential.password,
      })
      return {
        version: 'wp/v2',
        tokenAccepted: true,
        identityMatches: true,
        publishAccess: identity.publishingVerified ? 'verified' : 'unverified',
        siteName: identity.site.name,
        userName: identity.user.name,
        canUpload: identity.canUpload,
      }
    }
    case 'TELEGRAM': {
      const connection = await inspectTelegramChannel(token, account.externalId)
      return {
        version: 'Bot API',
        tokenAccepted: true,
        identityMatches: connection.chat.id === account.externalId,
        // getChatMember verified the bot can post to this channel.
        publishAccess: 'verified',
        channelUsername: connection.chat.username,
        botUsername: connection.bot.username,
      }
    }
    default:
      return { publishAccess: 'unsupported by this diagnostic' }
  }
}
