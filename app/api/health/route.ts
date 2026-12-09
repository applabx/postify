import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getPublishQueue } from '@/lib/scheduler'
import { readWorkerHeartbeats } from '@/lib/worker'
import { linkedInApiVersion } from '@/lib/oauth/linkedin'
import { META_GRAPH_VERSION } from '@/lib/oauth/meta'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mediaConfiguration } from '@/lib/platform-config'

// GET /api/health — liveness/readiness + lightweight observability.
// No auth required. Returns 200 if the server is up. When a dependency is
// unhealthy the response remains 200 with the failing component marked so
// orchestrators can keep serving during partial outages (the app degrades
// gracefully: in-memory rate limiting, deferred reconciliation).

function safe<T>(fn: () => Promise<T>): Promise<{ ok: boolean; value?: T; error?: string }> {
  return fn()
    .then((value) => ({ ok: true, value }))
    .catch((e: Error) => ({ ok: false, error: e.message }))
}

export async function GET() {
  const startedAt = Number(process.env.POSTIFY_STARTED_AT || Date.now())
  const uptimeSec = Math.round((Date.now() - startedAt) / 1000)

  const db = await safe(() => prisma.$queryRaw<Array<{ now: Date }>>`SELECT NOW() as now`)
  const queue = await safe(async () => {
    const q = getPublishQueue()
    const counts = await q.getJobCounts()
    return counts
  })
  const redis = queue.ok
  const recovery = await safe(async () => {
    const q = getPublishQueue()
    const value = await q.client.get(q.toKey('schedule-recovery:last'))
    if (!value) return null
    const receipt = JSON.parse(value) as { completedAt?: string; commit?: string | null }
    return {
      completedAt: typeof receipt.completedAt === 'string' && Number.isFinite(Date.parse(receipt.completedAt)) ? receipt.completedAt : null,
      commit: typeof receipt.commit === 'string' && /^[a-f0-9]{40}$/.test(receipt.commit) ? receipt.commit : null,
    }
  })
  const mediaSelfTest = await safe(async () => {
    const q = getPublishQueue()
    const value = await q.client.get('postify:media-self-test:last')
    if (!value) return null
    const raw = JSON.parse(value) as Record<string, unknown>
    const clean = (entry: unknown) => {
      const e = entry as Record<string, unknown> | null
      if (!e) return null
      const delivery = e.delivery as Record<string, unknown> | undefined
      return {
        ok: e.ok === true,
        bytes: typeof e.bytes === 'number' ? e.bytes : null,
        width: typeof e.width === 'number' ? e.width : null,
        height: typeof e.height === 'number' ? e.height : null,
        format: typeof e.format === 'string' ? e.format : null,
        deliveryStatus: typeof delivery?.status === 'number' ? delivery.status : null,
        deliveryContentType: typeof delivery?.contentType === 'string' ? delivery.contentType : null,
        deliveryOk: delivery?.ok === true,
        cleaned: e.cleaned === true,
      }
    }
    return {
      at: typeof raw.at === 'string' ? raw.at : null,
      stage: typeof raw.stage === 'string' ? raw.stage : null,
      plan: typeof raw.plan === 'string' ? raw.plan : null,
      mediaLimits: raw.mediaLimits ?? null,
      usageStatus: typeof raw.usageStatus === 'number' ? raw.usageStatus : null,
      usageError: typeof raw.usageError === 'string' ? raw.usageError : null,
      image: clean(raw.image),
      video: clean(raw.video),
      error: typeof raw.error === 'string' ? raw.error : null,
    }
  })
  const statusRefresh = await safe(async () => {
    const q = getPublishQueue()
    const value = await q.client.get(q.toKey('status-refresh:last'))
    if (!value) return null
    const receipt = JSON.parse(value) as { completedAt?: string; checked?: number; refreshed?: number; commit?: string | null }
    return {
      completedAt: typeof receipt.completedAt === 'string' && Number.isFinite(Date.parse(receipt.completedAt)) ? receipt.completedAt : null,
      checked: Number.isInteger(receipt.checked) ? receipt.checked : null,
      refreshed: Number.isInteger(receipt.refreshed) ? receipt.refreshed : null,
      commit: typeof receipt.commit === 'string' && /^[a-f0-9]{40}$/.test(receipt.commit) ? receipt.commit : null,
    }
  })
  const migration = await safe(() => prisma.$queryRaw<Array<{ name: string }>>`
    SELECT migration_name AS name FROM "_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name DESC, finished_at DESC LIMIT 1
  `)
  let linkedInVersion: string | null = null
  try { linkedInVersion = linkedInApiVersion() } catch { /* Invalid version is reported as null. */ }

  // Live worker heartbeats (dedicated publish workers write postify:worker:*)
  const workers = await safe(readWorkerHeartbeats)

  // In legacy mode (PUBLISH_WORKER unset) the web process itself processes
  // jobs, so "worker" health follows the queue. In split mode (worker
  // containers configured) it requires live worker heartbeats.
  const splitMode =
    process.env.PUBLISH_WORKER === 'true' || process.env.PUBLISH_WORKER === 'false'

  // Publish metrics — cheap aggregate counts scoped to nothing (public)
  const publish = await safe(async () => {
    const [published24h, failed24h] = await Promise.all([
      prisma.post.count({ where: { status: { in: ['PUBLISHED', 'PARTIAL'] }, publishedAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } } }),
      prisma.postTarget.count({ where: { status: 'FAILED', publishedAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } } }),
    ])
    return { published24h, failedTargets24h: failed24h }
  })

  return NextResponse.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    commit: process.env.SOURCE_COMMIT || null,
    // Commit the builder actually compiled. If it differs from `commit`, the
    // orchestrator deployed a newer label than the code it built (stale-code
    // guard; see scripts/check-health.py).
    // Content fingerprint of the sources this image was built from. Unlike
    // SOURCE_COMMIT (runtime, from the deploy event) it cannot be stale.
    ...(() => {
      try {
        const raw = readFileSync(join(process.cwd(), '.build-fingerprint'), 'utf8').trim()
        try {
          const parsed = JSON.parse(raw) as {
            fingerprint?: string
            fileCount?: number
            mode?: string
            groups?: Record<string, string>
            rootFiles?: Record<string, string>
          }
          return {
            buildFingerprint: parsed.fingerprint ?? null,
            buildFingerprintFiles: parsed.fileCount ?? null,
            buildFingerprintMode: parsed.mode ?? null,
            buildFingerprintGroups: parsed.groups ?? null,
            buildFingerprintRootFiles: parsed.rootFiles ?? null,
          }
        } catch {
          return { buildFingerprint: raw || null }
        }
      } catch {
        return { buildFingerprint: null }
      }
    })(),
    buildSha: process.env.NEXT_PUBLIC_BUILD_SHA || null,
    stale: Boolean(
      process.env.NEXT_PUBLIC_BUILD_SHA &&
        process.env.SOURCE_COMMIT &&
        process.env.NEXT_PUBLIC_BUILD_SHA !== process.env.SOURCE_COMMIT
    ),
    // Immutable-deployment fingerprint: set by the orchestrator when the
    // container is pinned to a GHCR digest (see docs/OPERATIONS.md). Absent
    // until the deployment is digest-pinned.
    image: process.env.CONTAINER_IMAGE || null,
    uptimeSec,
    components: {
      db: db.ok ? 'healthy' : `unhealthy: ${db.error}`,
      redis: redis ? 'healthy' : `unhealthy: ${queue.error}`,
      queue: queue.ok ? 'healthy' : `unhealthy: ${queue.error}`,
      worker: !splitMode
        ? queue.ok
          ? 'running'
          : 'degraded'
        : workers.ok && (workers.value?.length ?? 0) > 0
          ? 'running'
          : 'degraded',
    },
    scheduleRecovery: recovery.value ?? null,
    statusRefresh: statusRefresh.value ?? null,
    media: mediaConfiguration(),
    mediaSelfTest: mediaSelfTest.value ?? null,
    latestMigration: migration.value?.[0]?.name ?? null,
    providerApiVersions: { linkedIn: linkedInVersion, meta: /^v[0-9]+\.[0-9]+$/.test(META_GRAPH_VERSION) ? META_GRAPH_VERSION : null },
    workers: workers.ok ? workers.value : [],
    queue: queue.value ?? null,
    publish: publish.ok ? publish.value : null,
  })
}
