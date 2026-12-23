import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { dateAtUtcMidnight, isValidIsoDate } from './dates'
import { getMetricDefinition } from './metrics'
import type { CollectorCollectionResult, NormalizedMetricRecord } from './types'

const MAX_CAPTION_LENGTH = 2000

export function sanitizeAnalyticsError(error: unknown, maxLength = 400): string {
  const text = error instanceof Error ? error.message : String(error ?? 'unknown')
  return text
    .replace(/enc:v1:[A-Za-z0-9_:-]+/g, '[encrypted-token]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/bot\d{5,20}:[A-Za-z0-9_-]{20,}/gi, 'bot[redacted]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown })?.code
  if (typeof code === 'string' && code.length > 0) return code.slice(0, 80)
  const status = (error as { status?: unknown })?.status
  if (typeof status === 'number') return `http_${status}`
  return 'sync_error'
}

function metricMetadata(record: NormalizedMetricRecord): Prisma.InputJsonValue | undefined {
  return record.metadata ? (record.metadata as Prisma.InputJsonValue) : undefined
}

function validMetric(record: NormalizedMetricRecord): boolean {
  if (!Number.isFinite(record.value)) return false
  if (!getMetricDefinition(record.metricKey)) return false
  if (!record.providerMetric || typeof record.providerMetric !== 'string') return false
  return true
}

export interface PersistResult {
  snapshotsWritten: number
  contentWritten: number
  skippedRows: number
}

/**
 * Links successful Postify PostTargets to normalized analytics content rows.
 * This makes content published through Postify visible in the same top-content
 * view as content published directly on platforms, without duplicating rows on
 * repeated syncs.
 */
export async function linkPostifyContentForAccount(accountId: string, ownerId: string, now: Date = new Date()): Promise<number> {
  const targets = await prisma.postTarget.findMany({
    where: {
      socialAccountId: accountId,
      status: 'SUCCESS',
      externalPostId: { not: null },
      post: { userId: ownerId },
    },
    select: {
      id: true,
      externalPostId: true,
      externalUrl: true,
      publishedAt: true,
      post: { select: { text: true, mediaTypes: true, publishedAt: true } },
    },
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: 500,
  })
  let linked = 0
  for (const target of targets) {
    const providerContentId = target.externalPostId?.trim()
    if (!providerContentId) continue
    let existing = await prisma.analyticsContent.findUnique({
      where: {
        socialAccountId_providerContentId: { socialAccountId: accountId, providerContentId },
      },
      select: { id: true, postTargetId: true, source: true },
    })
    if (!existing && target.externalUrl) {
      // A provider may assign a different public content id than the id
      // returned at publish time (e.g. TikTok publish id vs video id). Match by
      // canonical provider URL to avoid duplicate native/Postify content rows.
      existing = await prisma.analyticsContent.findFirst({
        where: { socialAccountId: accountId, providerUrl: target.externalUrl },
        select: { id: true, postTargetId: true, source: true },
      })
    }
    const common = {
      providerUrl: target.externalUrl ?? null,
      caption: target.post.text.slice(0, MAX_CAPTION_LENGTH),
      mediaType: target.post.mediaTypes?.[0] ?? null,
      publishedAt: target.publishedAt ?? target.post.publishedAt ?? null,
      lastSyncedAt: now,
    }
    if (existing) {
      const update: Prisma.AnalyticsContentUpdateInput = { ...common }
      if (!existing.postTargetId) {
        update.postTarget = { connect: { id: target.id } }
        update.source = 'POSTIFY'
      }
      await prisma.analyticsContent.update({ where: { id: existing.id }, data: update })
      linked++
    } else {
      try {
        await prisma.analyticsContent.create({
          data: {
            socialAccountId: accountId,
            postTargetId: target.id,
            providerContentId,
            ...common,
            source: 'POSTIFY',
            firstSeenAt: now,
          },
        })
        linked++
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
      }
    }
  }
  return linked
}

/**
 * Performs idempotent upserts of collector output. Unique keys include the
 * provider metric name and date bucket, so reruns update the same rows rather
 * than duplicating them.
 */
export async function persistCollectionResult(
  accountId: string,
  result: CollectorCollectionResult,
  now: Date = new Date(),
): Promise<PersistResult> {
  let snapshotsWritten = 0
  let contentWritten = 0
  let skippedRows = 0

  for (const snapshot of result.accountSnapshots) {
    if (!validMetric(snapshot) || !isValidIsoDate(snapshot.snapshotDate)) {
      skippedRows++
      continue
    }
    const capturedAt = snapshot.capturedAt && Number.isFinite(Date.parse(snapshot.capturedAt))
      ? new Date(snapshot.capturedAt)
      : now
    await prisma.accountMetricSnapshot.upsert({
      where: {
        socialAccountId_metricKey_snapshotDate_providerMetric: {
          socialAccountId: accountId,
          metricKey: snapshot.metricKey,
          snapshotDate: dateAtUtcMidnight(snapshot.snapshotDate),
          providerMetric: snapshot.providerMetric,
        },
      },
      create: {
        socialAccountId: accountId,
        metricKey: snapshot.metricKey,
        providerMetric: snapshot.providerMetric,
        value: snapshot.value,
        unit: snapshot.unit,
        snapshotDate: dateAtUtcMidnight(snapshot.snapshotDate),
        capturedAt,
        source: snapshot.source,
        isEstimated: snapshot.isEstimated,
        metadata: metricMetadata(snapshot),
      },
      update: {
        value: snapshot.value,
        unit: snapshot.unit,
        capturedAt,
        source: snapshot.source,
        isEstimated: snapshot.isEstimated,
        metadata: metricMetadata(snapshot),
      },
    })
    snapshotsWritten++
  }

  for (const daily of result.dailyMetrics) {
    if (!validMetric(daily) || !isValidIsoDate(daily.metricDate)) {
      skippedRows++
      continue
    }
    await prisma.metricDailyAggregate.upsert({
      where: {
        socialAccountId_metricKey_metricDate_providerMetric: {
          socialAccountId: accountId,
          metricKey: daily.metricKey,
          metricDate: dateAtUtcMidnight(daily.metricDate),
          providerMetric: daily.providerMetric,
        },
      },
      create: {
        socialAccountId: accountId,
        metricKey: daily.metricKey,
        providerMetric: daily.providerMetric,
        value: daily.value,
        unit: daily.unit,
        metricDate: dateAtUtcMidnight(daily.metricDate),
        capturedAt: now,
        source: daily.source,
        isEstimated: daily.isEstimated,
        metadata: metricMetadata(daily),
      },
      update: {
        value: daily.value,
        unit: daily.unit,
        capturedAt: now,
        source: daily.source,
        isEstimated: daily.isEstimated,
        metadata: metricMetadata(daily),
      },
    })
    snapshotsWritten++
  }

  const contentIds = new Map<string, string>()
  for (const item of result.content) {
    if (!item.providerContentId) {
      skippedRows++
      continue
    }
    let existing = await prisma.analyticsContent.findUnique({
      where: {
        socialAccountId_providerContentId: { socialAccountId: accountId, providerContentId: item.providerContentId },
      },
      select: { id: true, source: true, providerContentId: true },
    })
    if (!existing && item.providerUrl) {
      // Deduplicate historical content whose provider id differs from the
      // stored Postify target id (or another provider alias) by canonical URL.
      existing = await prisma.analyticsContent.findFirst({
        where: { socialAccountId: accountId, providerUrl: item.providerUrl },
        select: { id: true, source: true, providerContentId: true },
        orderBy: [{ source: 'desc' }, { id: 'asc' }],
      })
    }
    const publishedAt = item.publishedAt && Number.isFinite(Date.parse(item.publishedAt))
      ? new Date(item.publishedAt)
      : null
    const common = {
      providerUrl: item.providerUrl ?? null,
      caption: item.caption ? item.caption.slice(0, MAX_CAPTION_LENGTH) : null,
      mediaType: item.mediaType ?? null,
      publishedAt,
      lastSyncedAt: now,
    }
    if (existing) {
      // Preserve POSTIFY origin/link/caption if a Postify target already owns
      // this row; provider metadata (URL/type/lastSyncedAt) still refreshes.
      const update = existing.source === 'POSTIFY'
        ? {
            ...(item.providerUrl ? { providerUrl: item.providerUrl } : {}),
            ...(item.mediaType ? { mediaType: item.mediaType } : {}),
            lastSyncedAt: now,
          }
        : common
      const updated = await prisma.analyticsContent.update({
        where: { id: existing.id },
        data: update,
        select: { id: true },
      })
      contentIds.set(item.providerContentId, updated.id)
      contentWritten++
    } else {
      const created = await prisma.analyticsContent.create({
        data: {
          socialAccountId: accountId,
          providerContentId: item.providerContentId,
          ...common,
          source: item.source ?? 'HISTORICAL',
          firstSeenAt: now,
          metadata: item.metadata ? (item.metadata as Prisma.InputJsonValue) : undefined,
        },
        select: { id: true },
      })
      contentIds.set(item.providerContentId, created.id)
      contentWritten++
    }
  }

  for (const metric of result.contentMetrics) {
    if (!validMetric(metric) || !isValidIsoDate(metric.snapshotDate)) {
      skippedRows++
      continue
    }
    let contentId = contentIds.get(metric.providerContentId)
    if (!contentId) {
      const existing = await prisma.analyticsContent.findUnique({
        where: {
          socialAccountId_providerContentId: { socialAccountId: accountId, providerContentId: metric.providerContentId },
        },
        select: { id: true },
      })
      if (!existing) {
        skippedRows++
        continue
      }
      contentId = existing.id
      contentIds.set(metric.providerContentId, contentId)
    }
    await prisma.contentMetricSnapshot.upsert({
      where: {
        contentId_metricKey_snapshotDate_providerMetric: {
          contentId,
          metricKey: metric.metricKey,
          snapshotDate: dateAtUtcMidnight(metric.snapshotDate),
          providerMetric: metric.providerMetric,
        },
      },
      create: {
        contentId,
        metricKey: metric.metricKey,
        providerMetric: metric.providerMetric,
        value: metric.value,
        unit: metric.unit,
        snapshotDate: dateAtUtcMidnight(metric.snapshotDate),
        capturedAt: now,
        periodStart: metric.periodStart && Number.isFinite(Date.parse(metric.periodStart)) ? new Date(metric.periodStart) : null,
        periodEnd: metric.periodEnd && Number.isFinite(Date.parse(metric.periodEnd)) ? new Date(metric.periodEnd) : null,
        source: metric.source,
        isEstimated: metric.isEstimated,
        metadata: metricMetadata(metric),
      },
      update: {
        value: metric.value,
        unit: metric.unit,
        capturedAt: now,
        source: metric.source,
        isEstimated: metric.isEstimated,
        metadata: metricMetadata(metric),
      },
    })
    snapshotsWritten++
  }

  return { snapshotsWritten, contentWritten, skippedRows }
}
