import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { isReviewer } from '@/lib/authz'
import { rateLimitAsync } from '@/lib/rate-limit'
import { safeError } from '@/lib/safe-error'
import { sanitizeAnalyticsError } from '@/lib/analytics/store'
import { parseInternalBrands, resolveBrandGroups } from '@/lib/analytics/brands'
import { isValidIsoDate } from '@/lib/analytics/dates'
import { enqueueAccountSync, getAnalyticsQueue } from '@/lib/analytics/queue'
import { getAnalyticsCacheStats, invalidateAnalyticsCache } from '@/lib/analytics/cache'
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
  retryFailed?: unknown
}

function extractRunWarnings(metadata: unknown): Array<{ code: string; message: string }> {
  if (!metadata || typeof metadata !== 'object') return []
  const raw = (metadata as { warnings?: unknown }).warnings
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(item => ({
      code: typeof item.code === 'string' ? item.code.slice(0, 120) : 'warning',
      message: typeof item.message === 'string' ? item.message.slice(0, 300) : '',
    }))
    .slice(0, 20)
}

// GET /api/analytics/sync — recent sync progress, failures and queue counts
// for the signed-in owner (read-only; no credentials returned).
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  try {
    const [runs, states, accounts, cacheStats] = await Promise.all([
      prisma.analyticsSyncRun.findMany({
        where: { socialAccount: { userId: session.user.id } },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 50,
        select: {
          id: true, socialAccountId: true, kind: true, status: true,
          startedAt: true, completedAt: true, windowStart: true, windowEnd: true,
          recordsFetched: true, snapshotsWritten: true, httpRequests: true,
          errorCode: true, errorMessage: true, cursorBefore: true, cursorAfter: true,
          metadata: true,
          socialAccount: { select: { name: true, platform: true, accountType: true } },
        },
      }),
      prisma.analyticsSyncState.findMany({
        where: { socialAccount: { userId: session.user.id } },
        select: {
          socialAccountId: true, enabled: true, syncFrequencyMinutes: true,
          lastAttemptAt: true, lastSuccessAt: true, lastErrorCode: true,
          lastErrorMessage: true, lastErrorAt: true, backfillStatus: true,
          backfillWindowStart: true, backfillWindowEnd: true, backfillCompletedAt: true,
        },
      }),
      prisma.socialAccount.findMany({
        where: { userId: session.user.id },
        select: { id: true, name: true, platform: true, accountType: true, isActive: true },
      }),
      getAnalyticsCacheStats().catch(() => null),
    ])
    let queue: { waiting: number; active: number; completed: number; failed: number; delayed: number; paused: number } | null = null
    let queueDiagnostics: {
      rawFailedJobs: number
      inspectedFailedJobs: number
      resolvedHistoricalFailures: number
      activeUnresolvedFailures: number
      oldestFailedAt: string | null
      newestFailedAt: string | null
      failures: Array<{
        jobId: string | null
        jobName?: string | null
        accountId: string | null
        accountName: string | null
        failedAt: string | null
        errorSummary: string | null
        resolvedByLaterSuccess: boolean
        resolvedAt: string | null
      }>
      schedule: {
        repeatable: Array<{ name: string | null; key: string | null; pattern: string | null; next: string | null; tz: string | null }>
        delayed: Array<{ name: string | null; processAt: string | null; accountId: string | null }>
      }
    } | null = null
    try {
      const analyticsQueue = getAnalyticsQueue()
      const counts = await analyticsQueue.getJobCounts() as unknown as Record<string, number>
      const [failedJobs, completedJobs, repeatableJobs, delayedJobs] = await Promise.all([
        analyticsQueue.getFailed(0, 199).catch(() => [] as Awaited<ReturnType<typeof analyticsQueue.getFailed>>),
        analyticsQueue.getCompleted(0, 199).catch(() => [] as Awaited<ReturnType<typeof analyticsQueue.getCompleted>>),
        analyticsQueue.getRepeatableJobs().catch(() => [] as Awaited<ReturnType<typeof analyticsQueue.getRepeatableJobs>>),
        analyticsQueue.getDelayed(0, 24).catch(() => [] as Awaited<ReturnType<typeof analyticsQueue.getDelayed>>),
      ])
      // Latest completed timestamp per job name lets maintenance jobs (warm /
      // schedule-enqueue) that failed during a rolling deploy be classified as
      // resolved once a later run of the same job type succeeds.
      const latestCompletedByName = new Map<string, number>()
      for (const job of completedJobs) {
        const name = job.name ?? ''
        const finished = typeof job.finishedOn === 'number' ? job.finishedOn : null
        if (!name || finished === null) continue
        if (finished > (latestCompletedByName.get(name) ?? 0)) latestCompletedByName.set(name, finished)
      }
      queue = {
        waiting: Number(counts.waiting ?? 0),
        active: Number(counts.active ?? 0),
        completed: Number(counts.completed ?? 0),
        failed: Number(counts.failed ?? 0),
        delayed: Number(counts.delayed ?? 0),
        paused: Number(counts.paused ?? 0),
      }
      const stateByAcct = new Map(states.map(state => [state.socialAccountId, state]))
      const acctById = new Map(accounts.map(account => [account.id, account]))
      const failureRows = failedJobs.map(job => {
        const data = (job.data ?? {}) as { accountId?: unknown }
        const accountId = typeof data.accountId === 'string' ? data.accountId : null
        const jobName = job.name ?? null
        const state = accountId ? stateByAcct.get(accountId) : undefined
        const failedAtMs = typeof job.finishedOn === 'number' ? job.finishedOn : null
        const lastSuccessMs = state?.lastSuccessAt ? state.lastSuccessAt.getTime() : null
        const laterMaintenanceSuccess = jobName ? (latestCompletedByName.get(jobName) ?? null) : null
        const maintenanceResolved = Boolean(
          !accountId && failedAtMs !== null && laterMaintenanceSuccess !== null && laterMaintenanceSuccess >= failedAtMs,
        )
        const resolvedByLaterSuccess = Boolean(
          maintenanceResolved || (failedAtMs !== null && lastSuccessMs !== null && lastSuccessMs >= failedAtMs),
        )
        const resolvedAtMs = maintenanceResolved ? laterMaintenanceSuccess : (resolvedByLaterSuccess ? lastSuccessMs : null)
        return {
          jobId: job.id === undefined ? null : String(job.id),
          jobName,
          accountId,
          accountName: accountId ? (acctById.get(accountId)?.name ?? null) : null,
          failedAt: failedAtMs !== null ? new Date(failedAtMs).toISOString() : null,
          errorSummary: job.failedReason ? sanitizeAnalyticsError(job.failedReason, 180) : null,
          resolvedByLaterSuccess,
          resolvedAt: resolvedAtMs !== null ? new Date(resolvedAtMs).toISOString() : null,
        }
      })
      const failedTimes = failureRows.map(row => row.failedAt).filter((value): value is string => Boolean(value)).sort()
      queueDiagnostics = {
        rawFailedJobs: Number(counts.failed ?? 0),
        inspectedFailedJobs: failureRows.length,
        resolvedHistoricalFailures: failureRows.filter(row => row.resolvedByLaterSuccess).length,
        activeUnresolvedFailures: failureRows.filter(row => !row.resolvedByLaterSuccess).length,
        oldestFailedAt: failedTimes[0] ?? null,
        newestFailedAt: failedTimes[failedTimes.length - 1] ?? null,
        failures: failureRows.slice(0, 12),
        schedule: {
          repeatable: repeatableJobs.map(job => {
            const raw = job as unknown as { name?: string | null; key?: string | null; pattern?: string | null; every?: string | number | null; next?: number | string | null; tz?: string | null }
            return {
              name: raw.name ?? null,
              key: raw.key ?? null,
              pattern: raw.pattern ?? (raw.every !== undefined && raw.every !== null ? String(raw.every) : null),
              next: raw.next ? new Date(raw.next).toISOString() : null,
              tz: raw.tz ?? null,
            }
          }),
          delayed: delayedJobs.map(job => {
            const data = (job.data ?? {}) as { accountId?: unknown }
            return {
              name: job.name ?? null,
              processAt: typeof job.timestamp === 'number' && typeof job.opts?.delay === 'number'
                ? new Date(job.timestamp + job.opts.delay).toISOString()
                : null,
              accountId: typeof data.accountId === 'string' ? data.accountId : null,
            }
          }),
        },
      }
    } catch {
      queue = null
      queueDiagnostics = null
    }
    const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
    const latestRunByAccount = new Map<string, typeof runs[number]>()
    for (const run of runs) {
      if (!latestRunByAccount.has(run.socialAccountId)) latestRunByAccount.set(run.socialAccountId, run)
    }
    const failedAccounts = accounts
      .filter(account => {
        const latest = latestRunByAccount.get(account.id)
        const state = stateByAccount.get(account.id)
        return latest?.status === 'FAILED' || Boolean(state?.lastErrorAt && (!state.lastSuccessAt || state.lastErrorAt > state.lastSuccessAt))
      })
      .map(account => {
        const latest = latestRunByAccount.get(account.id)
        const state = stateByAccount.get(account.id)
        return {
          accountId: account.id,
          accountName: account.name,
          platform: String(account.platform),
          accountType: String(account.accountType),
          isActive: account.isActive,
          lastRunStatus: latest?.status ?? null,
          lastErrorCode: latest?.errorCode ?? state?.lastErrorCode ?? null,
          lastErrorMessage: latest?.errorMessage ?? state?.lastErrorMessage ?? null,
          lastAttemptAt: (latest?.startedAt ?? state?.lastAttemptAt)?.toISOString() ?? null,
          lastSuccessAt: state?.lastSuccessAt?.toISOString() ?? null,
        }
      })
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      queue,
      queueDiagnostics,
      cacheStats,
      states: states.map(state => ({
        ...state,
        lastAttemptAt: state.lastAttemptAt?.toISOString() ?? null,
        lastSuccessAt: state.lastSuccessAt?.toISOString() ?? null,
        lastErrorAt: state.lastErrorAt?.toISOString() ?? null,
        backfillWindowStart: state.backfillWindowStart?.toISOString() ?? null,
        backfillWindowEnd: state.backfillWindowEnd?.toISOString() ?? null,
        backfillCompletedAt: state.backfillCompletedAt?.toISOString() ?? null,
      })),
      recentRuns: runs.map(run => ({
        id: run.id,
        accountId: run.socialAccountId,
        accountName: run.socialAccount.name,
        platform: String(run.socialAccount.platform),
        accountType: String(run.socialAccount.accountType),
        kind: run.kind,
        status: run.status,
        startedAt: run.startedAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        windowStart: run.windowStart?.toISOString() ?? null,
        windowEnd: run.windowEnd?.toISOString() ?? null,
        recordsFetched: run.recordsFetched,
        snapshotsWritten: run.snapshotsWritten,
        httpRequests: run.httpRequests,
        errorCode: run.errorCode,
        errorMessage: run.errorMessage,
        hasMoreCursor: Boolean(run.cursorAfter),
        warnings: extractRunWarnings(run.metadata),
      })),
      failedAccounts,
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics sync status error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not load sync status.' }, { status: 500, headers: NO_STORE })
  }
}

// PATCH /api/analytics/sync — configure per-account sync cadence/enabled flag.
export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (isReviewer(session)) return NextResponse.json({ error: 'Reviewer workspace is read-only.' }, { status: 403, headers: NO_STORE })
  try {
    let body: Record<string, unknown>
    try {
      body = await req.json() as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE })
    }
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
    if (!accountId) return NextResponse.json({ error: 'accountId is required.' }, { status: 400, headers: NO_STORE })
    const account = await prisma.socialAccount.findFirst({
      where: { id: accountId, userId: session.user.id },
      select: { id: true, name: true },
    })
    if (!account) return NextResponse.json({ error: 'Account not found.' }, { status: 404, headers: NO_STORE })
    const data: { syncFrequencyMinutes?: number; enabled?: boolean } = {}
    if (body.syncFrequencyMinutes !== undefined) {
      const freq = Number(body.syncFrequencyMinutes)
      if (!Number.isFinite(freq) || freq < 15 || freq > 10080) {
        return NextResponse.json({ error: 'syncFrequencyMinutes must be between 15 and 10080.' }, { status: 400, headers: NO_STORE })
      }
      data.syncFrequencyMinutes = Math.floor(freq)
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        return NextResponse.json({ error: 'enabled must be a boolean.' }, { status: 400, headers: NO_STORE })
      }
      data.enabled = body.enabled
    }
    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: 'No supported fields to update.' }, { status: 400, headers: NO_STORE })
    }
    const state = await prisma.analyticsSyncState.upsert({
      where: { socialAccountId: account.id },
      create: { socialAccountId: account.id, ...data },
      update: data,
      select: { socialAccountId: true, enabled: true, syncFrequencyMinutes: true, lastAttemptAt: true, lastSuccessAt: true },
    })
    await invalidateAnalyticsCache(session.user.id).catch(() => {})
    return NextResponse.json({
      accountId: account.id,
      accountName: account.name,
      enabled: state.enabled,
      syncFrequencyMinutes: state.syncFrequencyMinutes,
      lastAttemptAt: state.lastAttemptAt?.toISOString() ?? null,
      lastSuccessAt: state.lastSuccessAt?.toISOString() ?? null,
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics sync config error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not update sync configuration.' }, { status: 500, headers: NO_STORE })
  }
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
      if (body.retryFailed === true) {
        const [states, runs] = await Promise.all([
          prisma.analyticsSyncState.findMany({
            where: { socialAccountId: { in: accounts.map(account => account.id) } },
            select: { socialAccountId: true, lastErrorAt: true, lastSuccessAt: true },
          }),
          prisma.$queryRaw<Array<{ socialAccountId: string; status: string }>>`
            SELECT DISTINCT ON (r."socialAccountId") r."socialAccountId", r.status::text AS status
            FROM "AnalyticsSyncRun" r
            JOIN "SocialAccount" a ON a.id = r."socialAccountId"
            WHERE a."userId" = ${userId}
            ORDER BY r."socialAccountId", r."startedAt" DESC, r.id DESC
          `,
        ])
        const stateByAccount = new Map(states.map(state => [state.socialAccountId, state]))
        const runByAccount = new Map(runs.map(run => [run.socialAccountId, run.status]))
        accounts = accounts.filter(account => {
          const state = stateByAccount.get(account.id)
          return runByAccount.get(account.id) === 'FAILED' ||
            Boolean(state?.lastErrorAt && (!state.lastSuccessAt || state.lastErrorAt > state.lastSuccessAt))
        })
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
