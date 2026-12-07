import { http } from './oauth/http'
import { META_GRAPH_ORIGIN, META_GRAPH_VERSION } from './oauth/meta'
import { prisma } from './prisma'
import { isInstagramMediaId } from './publication-link'
import { decryptSecret } from './secrets'

export async function getOwnedInstagramPermalink(ownerId: string, postId: string, targetId: string): Promise<string | null> {
  const target = await prisma.postTarget.findFirst({
    where: {
      id: targetId,
      postId,
      post: { userId: ownerId },
      status: 'SUCCESS',
      socialAccount: { userId: ownerId, platform: 'INSTAGRAM', isActive: true },
    },
    select: { externalPostId: true, socialAccount: { select: { accessToken: true, pageToken: true } } },
  })
  if (!target || !isInstagramMediaId(target.externalPostId)) return null

  const token = decryptSecret(target.socialAccount.pageToken || target.socialAccount.accessToken)
  if (!token) return null

  const { data } = await http.get<{ permalink?: string }>(
    `${META_GRAPH_ORIGIN}/${META_GRAPH_VERSION}/${target.externalPostId}`,
    {
      params: { fields: 'permalink' },
      headers: { Authorization: `Bearer ${token}` },
      maxRedirects: 0,
      timeout: 8_000,
    },
  )
  if (typeof data?.permalink !== 'string') return null

  let url: URL
  try {
    url = new URL(data.permalink)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['instagram.com', 'www.instagram.com'].includes(url.hostname) ||
      !/^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    return null
  }
  return `https://www.instagram.com${url.pathname}`
}
