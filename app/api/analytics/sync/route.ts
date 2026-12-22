import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { isReviewer } from '@/lib/authz'
import { rateLimitAsync } from '@/lib/rate-limit'
import { safeError } from '@/lib/safe-error'
import { parseInternalBrands, resolveBrandGroups } from '@/lib/analytics/brands'
import { isValidIsoDate } from '@/lib/analytics/dates'
import { enqueueAccountSync } from '@/lib/analytics/queue'
import { evaluateAccountCapability } from '@/lib/analytics/providers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

type Body = {
  accountId?: unknown
  brandId?: unknown
  mode?: unknown
  windowStart?: unknown
  windowEnd?: unknown
}

/**
 * POST /api/analytics/sync — queues a manual read-only provider sync for owned
 * accounts. Blocked providers (missing scopes, paused Facebook, paid X, etc.)
 * are skipped with their capability reason and never perform network calls.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  if (isReviewer(session)) {
    return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  }
  const userId = session.user.id
  const limit = await rateLimitAsync(`analytics-sync:${userId}`, { windowMs: 60_000, max: 10 })
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Too many analytics sync requests. Try again in a minute.' }, { status: 429, headers: NO_STORE })
  }
  const body = (await req.json().catch(() => ({}))) as Body
  const mode = body.mode === 'BACKFILL' || body.mode === 'MANUAL' || body.mode === 'INCREMENTAL'
    ? body.mode
    : 'MANUAL'
  const windowStart = typeof body.windowStart === 'string' && body.windowStart.trim() ? body.windowStart.trim() : undefined
  const windowEnd = typeof body.windowEnd === 'string' && body.windowEnd.trim() ? body.windowEnd.trim() : undefined
  if (windowStart && !isValidIsoDate(windowStart)) {
    return NextResponse.json({ error: 'windowStart must be YYYY-MM-DD.' }, { status: 400, headers: NO_STORE })
  }
  if (windowEnd && !isValidIsoDate(windowEnd)) {
    return NextResponse.json({ error: 'windowEnd must be YYYY-MM-DD.' }, { status: 400, headers: NO_STORE })
  }
  if (windowStart && windowEnd && windowStart > windowEnd) {
    return NextResponse.json({ error: 'windowStart must be on or before windowEnd.' }, { status: 400, headers: NO_STORE })
  }

  try {
    const owner = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    })
    let accounts: Array<{
      id: string
      userId: string
      platform: string
      accountType: string
      externalId: string
      name: string
      handle: string | null
      pageId: string | null
      accessToken: string
      refreshToken: string | null
      pageToken: string | null
      tokenExpiry: Date | null
      scopes: string[]
      isActive: boolean
      brandId: string | null
    }>
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : null
    const brandIdFilter = typeof body.brandId === 'string' ? body.brandId.trim() : null
    if (accountId) {
      const account = await prisma.socialAccount.findFirst({
        where: { id: accountId, userId },
        select: {
          id: true, userId: true, platform: true, accountType: true, externalId: true, name: true,
          handle: true, pageId: true, accessToken: true, refreshToken: true, pageToken: true,
          tokenExpiry: true, scopes: true, isActive: true, brandId: true,
        },
      })
      if (!account) return NextResponse.json({ error: 'Account not found.' }, { status: 404, headers: NO_STORE })
      accounts = [{ ...account, platform: String(account.platform), accountType: String(account.accountType) }]
    } else {
      const all = await prisma.socialAccount.findMany({
        where: { userId },
        select: {
          id: true, userId: true, platform: true, accountType: true, externalId: true, name: true,
          handle: true, pageId: true, accessToken: true, refreshToken: true, pageToken: true,
          tokenExpiry: true, scopes: true, isActive: true, brandId: true,
        },
        orderBy: [{ platform: 'asc' }, { name: 'asc' }],
      })
      accounts = all.map(account => ({ ...account, platform: String(account.platform), accountType: String(account.accountType) }))
      if (brandIdFilter) {
        const brandRows = await prisma.brand.findMany({
          where: { ownerId: userId },
          select: { id: true, key: true, name: true, ownerId: true, isActive: true },
        })
        const groups = resolveBrandGroups({
          ownerId: userId,
          ownerEmail: owner?.email ?? session.user.email ?? null,
          brands: brandRows,
          accounts: accounts.map(account => ({
            ...account,
            platform: String(account.platform),
            accountType: String(account.accountType),
          })),
          internalBrands: parseInternalBrands(),
        })
        const group = groups.find(item => item.id === brandIdFilter || item.key === brandIdFilter)
        if (!group) return NextResponse.json({ error: 'Brand not found.' }, { status: 404, headers: NO_STORE })
        accounts = accounts.filter(account => group.accountIds.includes(account.id))
      }
    }

    const now = new Date()
    const queued: Array<{ accountId: string; accountName: string; providerKey: string | null; jobId: string | null }> = []
    const skipped: Array<{ accountId: string; accountName: string; code: string; reason: string }> = []
    for (const account of accounts) {
      const evaluation = evaluateAccountCapability(account)
      if (!evaluation.available && !accountId) {
        skipped.push({
          accountId: account.id,
          accountName: account.name,
          code: evaluation.code,
          reason: evaluation.reason,
        })
        continue
      }
      if (!account.isActive) {
        skipped.push({ accountId: account.id, accountName: account.name, code: 'account_inactive', reason: 'Account is inactive.' })
        continue
      }
      if (evaluation.available) {
        const job = await enqueueAccountSync(account.id, {
          mode,
          windowStart,
          windowEnd,
          force: true,
          jobId: `analytics:manual:${account.id}:${mode}:${Math.floor(now.getTime() / 60_000)}`,
        })
        queued.push({ accountId: account.id, accountName: account.name, providerKey: evaluation.providerKey, jobId: job.jobId })
      } else {
        // Specific-account manual request still records a SKIPPED sync run for auditability.
        const job = await enqueueAccountSync(account.id, {
          mode,
          windowStart,
          windowEnd,
          force: true,
          jobId: `analytics:manual:${account.id}:${mode}:${Math.floor(now.getTime() / 60_000)}`,
        })
        skipped.push({ accountId: account.id, accountName: account.name, code: evaluation.code, reason: evaluation.reason })
        queued.push({ accountId: account.id, accountName: account.name, providerKey: evaluation.providerKey, jobId: job.jobId })
      }
    }
    return NextResponse.json({ ok: true, queued, skipped }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics sync route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not queue analytics sync.' }, { status: 503, headers: NO_STORE })
  }
}
