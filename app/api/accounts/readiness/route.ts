import { getServerSession } from 'next-auth'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { authOptions } from '@/lib/auth'
import { downloadManagedImage } from '@/lib/media-download'
import { MAX_IMAGE_UPLOAD_BYTES } from '@/lib/image-upload'
import { prisma } from '@/lib/prisma'
import { inspectProviderAccount } from '@/lib/provider-readiness'
import { rateLimitAsync, rateLimitKey, RATE_LIMITS } from '@/lib/rate-limit'

const ReadinessRequest = z.object({
  accountId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  checkMedia: z.boolean().optional(),
})

export async function POST(request: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  if (user?.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const allowed = await rateLimitAsync(rateLimitKey(userId, 'readiness'), RATE_LIMITS.readiness)
  if (!allowed.allowed) return NextResponse.json({ error: 'Rate limit reached' }, { status: 429 })

  const input = ReadinessRequest.safeParse(await request.json().catch(() => null))
  if (!input.success) return NextResponse.json({ error: 'Invalid readiness check' }, { status: 400 })
  const account = await prisma.socialAccount.findFirst({ where: { id: input.data.accountId, userId, isActive: true } })
  if (!account) return NextResponse.json({ error: 'Connected account not found' }, { status: 404 })

  if (process.env.PUBLISH_DRY_RUN === 'true') {
    return NextResponse.json({ error: 'Provider readiness checks are disabled in dry-run mode' }, { status: 503 })
  }

  const provider = inspectProviderAccount(account).catch((error: unknown) => {
    const status = (error as { response?: { status?: number } })?.response?.status
    return { checked: false, providerStatus: typeof status === 'number' ? status : null }
  })
  let mediaDelivery: string | null = null
  if (input.data.checkMedia) {
    const post = await prisma.post.findFirst({
      where: { userId, NOT: { mediaUrls: { isEmpty: true } } },
      orderBy: { updatedAt: 'desc' },
      select: { mediaUrls: true },
    })
    mediaDelivery = 'no sample available'
    if (post?.mediaUrls[0]) {
      mediaDelivery = await downloadManagedImage(post.mediaUrls[0], { ownerId: userId }, MAX_IMAGE_UPLOAD_BYTES)
        .then(() => 'verified', () => 'could not verify')
    }
  }

  return NextResponse.json({ platform: account.platform, provider: await provider, mediaDelivery }, {
    headers: { 'Cache-Control': 'no-store' },
  })
}
