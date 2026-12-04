import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { rateLimitAsync } from '@/lib/rate-limit'
import { probeIdentity } from '@/lib/connection-health'

/**
 * GET /api/accounts/health — non-destructive connection diagnostics.
 *
 * Owner-scoped (only the caller's accounts), rate limited, bounded (20 accounts,
 * max 4 concurrent probes) and sanitized: no token, header or provider body is
 * ever returned. Requests are read-only identity calls; nothing is published and
 * no account is modified.
 */
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limit = await rateLimitAsync(`conn-health:${session.user.id}`, { windowMs: 60_000, max: 12 })
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many diagnostic requests. Try again in a minute.' },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) } }
    )
  }

  const accounts = await prisma.socialAccount.findMany({
    where: { userId: session.user.id },
    select: {
      id: true, platform: true, accountType: true, name: true, externalId: true,
      handle: true, accessToken: true, pageToken: true, pageId: true, tokenExpiry: true, isActive: true,
    },
    take: 20,
    orderBy: { createdAt: 'asc' },
  })

  const results: Awaited<ReturnType<typeof probeIdentity>>[] = []
  for (let i = 0; i < accounts.length; i += 4) {
    const batch = accounts.slice(i, i + 4)
    results.push(...await Promise.all(batch.map((a) => probeIdentity(a))))
  }

  return NextResponse.json({ checkedAt: new Date().toISOString(), results })
}
