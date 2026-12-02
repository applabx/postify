import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { summarisePosts, SUMMARY_ROW_LIMIT } from '@/lib/calendar-summary'

const Query = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  status: z.string().max(20).optional(),
  platform: z.string().max(32).optional(),
  accountId: z.string().max(64).optional(),
})

/**
 * GET /api/posts/summary — accurate calendar counts.
 *
 * Returns counts per status and per UTC day for the requested window, computed
 * from a narrow projection (no text/media) so payloads stay small even with
 * thousands of posts. `truncated` is explicit: nothing is silently dropped.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const parsed = Query.safeParse({
    from: searchParams.get('from') ?? undefined,
    to: searchParams.get('to') ?? undefined,
    status: searchParams.get('status') ?? undefined,
    platform: searchParams.get('platform') ?? undefined,
    accountId: searchParams.get('accountId') ?? undefined,
  })
  if (!parsed.success) return NextResponse.json({ error: 'Invalid query' }, { status: 400 })
  const { from, to, status, platform, accountId } = parsed.data

  const windowFilter = from || to
    ? {
        OR: [
          { scheduledAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
          { publishedAt: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
        ],
      }
    : {}
  const targetFilter = platform || accountId
    ? {
        targets: {
          some: {
            ...(platform && { socialAccount: { platform: platform as never } }),
            ...(accountId && { socialAccountId: accountId }),
          },
        },
      }
    : {}

  const rows = await prisma.post.findMany({
    where: {
      userId: session.user.id,
      ...(status && { status: status as never }),
      ...windowFilter,
      ...targetFilter,
    },
    select: { status: true, scheduledAt: true, publishedAt: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: SUMMARY_ROW_LIMIT,
  })

  return NextResponse.json(summarisePosts(rows))
}
