import { Prisma } from '@prisma/client'
import { prisma } from '../../prisma'
import { addDaysIso, daysInclusive, isValidIsoDate, isoDate } from '../dates'
import {
  Ga4Error,
  getGa4AccessToken,
  getGa4AuthStatus,
} from './auth'
import { runGa4ReportPaged } from './client'
import {
  GA4_METRIC_DEFINITIONS,
  GA4_REPORT_DEFINITIONS,
  buildGa4ReportRequest,
  deriveAverageEngagementTime,
  hostnameMatchesWebsite,
  isoDateFromGa4Date,
  normalizeGa4ReportResponse,
  type Ga4NormalizedRow,
  type Ga4ReportType,
} from './schema'

type Env = Record<string, string | undefined>

export class Ga4SyncError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'Ga4SyncError'
    this.code = code
    this.status = status
  }
}

const MAX_BACKFILL_DAYS = 730

function toDateAtUtcMidnight(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

function isoFromDate(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date && Number.isFinite(value.getTime())) return isoDate(value)
  if (typeof value === 'string' && isValidIsoDate(value.slice(0, 10))) return value.slice(0, 10)
  return null
}

export function dateInTimeZone(now: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now)
    const year = parts.find(part => part.type === 'year')?.value
    const month = parts.find(part => part.type === 'month')?.value
    const day = parts.find(part => part.type === 'day')?.value
    if (year && month && day) return `${year}-${month}-${day}`
  } catch {
    // fall through to UTC
  }
  return isoDate(now)
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.floor(numeric)))
}

function dbDateRangeBounds(windowStart: string, windowEnd: string): { from: Date; to: Date } {
  const from = toDateAtUtcMidnight(windowStart)
  const to = new Date(toDateAtUtcMidnight(windowEnd).getTime() + 24 * 60 * 60 * 1000 - 1)
  return { from, to }
}

function parseCursor(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...(value as Record<string, unknown>) }
}

function reportTypesForWebsite(conversionEventNames: string[]): Ga4ReportType[] {
  const reports: Ga4ReportType[] = [
    'date_totals', 'traffic_source', 'campaign', 'landing_page', 'content', 'device', 'country',
  ]
  if (conversionEventNames.length > 0) reports.push('conversion_events')
  return reports
}

function rowToPrismaInput(websiteId: string, row: Ga4NormalizedRow): Prisma.Ga4DailyMetricUncheckedCreateInput {
  return {
    websiteId,
    reportType: row.reportType,
    metricDate: toDateAtUtcMidnight(row.metricDate),
    dimensionKey: row.dimensionKey,
    sessionSource: row.sessionSource,
    sessionMedium: row.sessionMedium,
    sessionCampaign: row.sessionCampaign,
    sessionDefaultChannelGroup: row.sessionDefaultChannelGroup,
    landingPage: row.landingPage,
    deviceCategory: row.deviceCategory,
    country: row.country,
    utmContent: row.utmContent,
    eventName: row.eventName,
    metricKey: row.metricKey,
    providerMetric: row.providerMetric,
    value: row.value,
    unit: row.unit,
    currency: row.currency,
    isThresholded: row.isThresholded,
    capturedAt: new Date(),
    metadata: (row.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
  }
}

async function replaceReportRowsForWindow(input: {
  websiteId: string
  reportType: Ga4ReportType
  windowStart: string
  windowEnd: string
  rows: Ga4NormalizedRow[]
}): Promise<number> {
  const bounds = dbDateRangeBounds(input.windowStart, input.windowEnd)
  const rows = input.rows.map(row => rowToPrismaInput(input.websiteId, row))
  await prisma.$transaction(async tx => {
    await tx.ga4DailyMetric.deleteMany({
      where: {
        websiteId: input.websiteId,
        reportType: input.reportType,
        metricDate: { gte: bounds.from, lte: bounds.to },
      },
    })
    for (let offset = 0; offset < rows.length; offset += 1000) {
      await tx.ga4DailyMetric.createMany({
        data: rows.slice(offset, offset + 1000),
        skipDuplicates: true,
      })
    }
  }, { timeout: 60_000 })
  return rows.length
}

export interface SyncWebsiteInput {
  kind?: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'
  windowStart?: string
  windowEnd?: string
  now?: Date
  env?: Env
  fetchImpl?: typeof fetch
  /** Used by tests to inject a custom transport or short-circuit external calls. */
  maxPages?: number
}

export interface SyncWebsiteResult {
  websiteId: string
  ownerId: string
  runId: string
  kind: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'SKIPPED'
  windowStart: string
  windowEnd: string
  recordsFetched: number
  rowsWritten: number
  httpRequests: number
  warnings: Array<{ code: string; message: string }>
  reportsRun: string[]
  skippedReports: string[]
  backfillStatus: string
  cursorAfter: string | null
  completed: boolean
  metadata: Record<string, unknown>
}

function resolveSyncWindow(input: {
  kind: 'INCREMENTAL' | 'BACKFILL' | 'MANUAL'
  website: { reportingTimezone: string }
  state: {
    lastSuccessAt: Date | null
    backfillWindowStart: Date | null
    backfillWindowEnd: Date | null
    backfillStatus: string
    cursor: unknown
  }
  windowStart?: string
  windowEnd?: string
  now: Date
  env: Env
}): {
  windowStart: string
  windowEnd: string
  fullBackfillStart: string | null
  fullBackfillEnd: string | null
  nextBackfillFrom: string | null
  backfillComplete: boolean
  requestedWindowStart: string | null
  requestedWindowEnd: string | null
} {
  const today = dateInTimeZone(input.now, input.website.reportingTimezone || 'UTC')
  const yesterday = addDaysIso(today, -1)
  const cursor = parseCursor(input.state.cursor)

  if (input.kind === 'BACKFILL') {
    const explicitStart = input.windowStart?.trim() || null
    const explicitEnd = input.windowEnd?.trim() || null
    if (explicitStart && !isValidIsoDate(explicitStart)) throw new Ga4SyncError('Backfill start date must be YYYY-MM-DD.', 'invalid_date', 400)
    if (explicitEnd && !isValidIsoDate(explicitEnd)) throw new Ga4SyncError('Backfill end date must be YYYY-MM-DD.', 'invalid_date', 400)
    const storedStart = isoFromDate(input.state.backfillWindowStart)
    const storedEnd = isoFromDate(input.state.backfillWindowEnd)
    let fullStart = explicitStart ?? (input.state.backfillStatus !== 'IDLE' && input.state.backfillStatus !== 'COMPLETED' ? storedStart : null) ?? addDaysIso(yesterday, -89)
    let fullEnd = explicitEnd ?? (input.state.backfillStatus !== 'IDLE' && input.state.backfillStatus !== 'COMPLETED' ? storedEnd : null) ?? yesterday
    if (fullStart > fullEnd) throw new Ga4SyncError('Backfill start date must be on or before end date.', 'invalid_date_range', 400)
    // Clamp to standard-property retention ceiling and today in reporting timezone.
    const earliest = addDaysIso(today, -MAX_BACKFILL_DAYS)
    if (fullStart < earliest) fullStart = earliest
    if (fullEnd > today) fullEnd = today
    if (fullStart > fullEnd) fullStart = fullEnd
    const sameWindow = storedStart === fullStart && storedEnd === fullEnd
    const storedNext = typeof cursor.backfillNextFrom === 'string' && isValidIsoDate(cursor.backfillNextFrom)
      ? cursor.backfillNextFrom
      : null
    const resuming = sameWindow && storedNext && input.state.backfillStatus !== 'CANCELLED' && input.state.backfillStatus !== 'COMPLETED'
    let nextFrom = resuming ? storedNext : fullStart
    if (nextFrom < fullStart || nextFrom > fullEnd) nextFrom = fullStart
    const chunkDays = clampInteger(input.env.GA4_BACKFILL_CHUNK_DAYS, 30, 1, 180)
    let chunkEnd = addDaysIso(nextFrom, chunkDays - 1)
    if (chunkEnd > fullEnd) chunkEnd = fullEnd
    return {
      windowStart: nextFrom,
      windowEnd: chunkEnd,
      fullBackfillStart: fullStart,
      fullBackfillEnd: fullEnd,
      nextBackfillFrom: chunkEnd < fullEnd ? addDaysIso(chunkEnd, 1) : null,
      backfillComplete: chunkEnd >= fullEnd,
      requestedWindowStart: fullStart,
      requestedWindowEnd: fullEnd,
    }
  }

  const explicitStart = input.windowStart?.trim() || null
  const explicitEnd = input.windowEnd?.trim() || null
  if (explicitStart && !isValidIsoDate(explicitStart)) throw new Ga4SyncError('Start date must be YYYY-MM-DD.', 'invalid_date', 400)
  if (explicitEnd && !isValidIsoDate(explicitEnd)) throw new Ga4SyncError('End date must be YYYY-MM-DD.', 'invalid_date', 400)
  let windowEnd = explicitEnd ?? yesterday
  if (windowEnd > today) windowEnd = today
  let windowStart = explicitStart
  if (!windowStart) {
    const cursorEnd = typeof cursor.incrementalEndDate === 'string' && isValidIsoDate(cursor.incrementalEndDate)
      ? cursor.incrementalEndDate
      : null
    if (cursorEnd) {
      const lookback = clampInteger(input.env.GA4_INCREMENTAL_LOOKBACK_DAYS, 3, 1, 30)
      windowStart = addDaysIso(cursorEnd, -(lookback - 1))
    } else if (input.state.lastSuccessAt) {
      const lastDate = dateInTimeZone(input.state.lastSuccessAt, input.website.reportingTimezone || 'UTC')
      const lookback = clampInteger(input.env.GA4_INCREMENTAL_LOOKBACK_DAYS, 3, 1, 30)
      windowStart = addDaysIso(lastDate, -(lookback - 1))
    } else {
      windowStart = addDaysIso(windowEnd, -6)
    }
    if (windowStart > windowEnd) windowStart = windowEnd
  }
  if (windowStart > windowEnd) throw new Ga4SyncError('Start date must be on or before end date.', 'invalid_date_range', 400)
  if (daysInclusive(windowStart, windowEnd) > MAX_BACKFILL_DAYS) {
    throw new Ga4SyncError(`Date window cannot exceed ${MAX_BACKFILL_DAYS} days.`, 'date_range_too_large', 400)
  }
  return {
    windowStart,
    windowEnd,
    fullBackfillStart: null,
    fullBackfillEnd: null,
    nextBackfillFrom: null,
    backfillComplete: false,
    requestedWindowStart: explicitStart,
    requestedWindowEnd: explicitEnd,
  }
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
    .slice(0, 30)
}

export async function syncWebsiteGa4(
  websiteId: string,
  input: SyncWebsiteInput = {},
): Promise<SyncWebsiteResult> {
  const env = input.env ?? process.env
  const now = input.now ?? new Date()
  const website = await prisma.website.findUnique({
    where: { id: websiteId },
    include: {
      conversionEvents: { where: { isEnabled: true }, orderBy: [{ eventName: 'asc' }] },
      ga4SyncState: true,
    },
  })
  if (!website) throw new Ga4SyncError('Website not found.', 'website_not_found', 404)
  if (!website.isActive) throw new Ga4SyncError('Website is inactive.', 'website_inactive', 400)
  if (!website.ga4PropertyId) throw new Ga4SyncError('Website has no GA4 property mapped.', 'ga4_property_not_mapped', 400)
  if (!website.propertyVerifiedAt) {
    throw new Ga4SyncError('Validate the GA4 property identity before synchronizing.', 'ga4_property_not_validated', 400)
  }
  if (!website.propertyVerifiedHostnames.some(host => hostnameMatchesWebsite(host, website.canonicalHostname, website.domain))) {
    throw new Ga4SyncError('GA4 property web stream hostname does not match this website.', 'property_hostname_mismatch', 400)
  }

  const state = website.ga4SyncState ?? await prisma.ga4SyncState.upsert({
    where: { websiteId },
    update: {},
    create: { websiteId },
  })
  const kind = input.kind ?? 'INCREMENTAL'
  if (kind === 'BACKFILL' && (state.backfillCancelRequestedAt || state.backfillStatus === 'CANCELLED')) {
    throw new Ga4SyncError('GA4 backfill was cancelled.', 'ga4_backfill_cancelled', 409)
  }
  const window = resolveSyncWindow({
    kind,
    website: { reportingTimezone: website.reportingTimezone },
    state,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    now,
    env,
  })

  const cursorBefore = parseCursor(state.cursor)
  const cursorBeforeString = JSON.stringify(cursorBefore)
  const run = await prisma.ga4SyncRun.create({
    data: {
      websiteId,
      kind,
      status: 'RUNNING',
      startedAt: now,
      windowStart: toDateAtUtcMidnight(window.windowStart),
      windowEnd: toDateAtUtcMidnight(window.windowEnd),
      cursorBefore: cursorBeforeString,
    },
  })
  await prisma.ga4SyncState.upsert({
    where: { websiteId },
    create: {
      websiteId,
      lastAttemptAt: now,
      backfillStatus: kind === 'BACKFILL' ? 'IN_PROGRESS' : 'IDLE',
      ...(kind === 'BACKFILL' ? {
        backfillWindowStart: toDateAtUtcMidnight(window.fullBackfillStart as string),
        backfillWindowEnd: toDateAtUtcMidnight(window.fullBackfillEnd as string),
        backfillStartedAt: state.backfillStatus === 'IDLE' || !state.backfillStartedAt ? now : state.backfillStartedAt,
        cursor: { ...cursorBefore, ...(window.nextBackfillFrom ? { backfillNextFrom: window.nextBackfillFrom } : { backfillNextFrom: window.windowStart }) },
      } : {}),
    },
    update: {
      lastAttemptAt: now,
      ...(kind === 'BACKFILL' ? {
        backfillStatus: 'IN_PROGRESS',
        backfillWindowStart: toDateAtUtcMidnight(window.fullBackfillStart as string),
        backfillWindowEnd: toDateAtUtcMidnight(window.fullBackfillEnd as string),
        backfillStartedAt: state.backfillStatus === 'IDLE' || !state.backfillStartedAt ? now : state.backfillStartedAt,
        backfillCompletedAt: null,
        backfillCancelRequestedAt: null,
        cursor: { ...cursorBefore, ...(window.nextBackfillFrom ? { backfillNextFrom: window.nextBackfillFrom } : { backfillNextFrom: window.windowStart }) },
      } : {}),
    },
  })
  await prisma.website.update({
    where: { id: website.id },
    data: { lastAttemptAt: now },
  }).catch(() => {})

  const warnings: Array<{ code: string; message: string }> = []
  const reportsRun: Ga4ReportType[] = []
  const skippedReports: string[] = []
  let httpRequests = 0
  let recordsFetched = 0
  let rowsWritten = 0
  let responseMetadata: { currencyCode: string | null; timeZone: string | null; subjectToThresholding: boolean; source: string | null } = {
    currencyCode: null, timeZone: null, subjectToThresholding: false, source: null,
  }
  const eventNames = website.conversionEvents.map(event => event.eventName)
  const reports = reportTypesForWebsite(eventNames)
  const storedCompatibility = website.ga4Compatibility && typeof website.ga4Compatibility === 'object'
    ? (website.ga4Compatibility as { reports?: Record<string, { compatible?: boolean }> }).reports ?? {}
    : {}

  try {
    // Validate authorization once up-front so missing credentials fail before reports run.
    await getGa4AccessToken(website.ownerId, env, { fetchImpl: input.fetchImpl })
    for (const reportType of reports) {
      if (storedCompatibility[reportType]?.compatible === false) {
        skippedReports.push(reportType)
        warnings.push({
          code: 'report_incompatible',
          message: `GA4 compatibility validation marked ${reportType} incompatible; report skipped.`,
        })
        continue
      }
      const request = buildGa4ReportRequest(
        reportType,
        { from: window.windowStart, to: window.windowEnd },
        { eventNames: reportType === 'conversion_events' ? eventNames : undefined },
      )
      const reportResult = await runGa4ReportPaged(
        website.ownerId,
        website.ga4PropertyId,
        reportType,
        request,
        env,
        {
          fetchImpl: input.fetchImpl,
          maxPages: input.maxPages ?? 20,
        },
      )
      httpRequests += reportResult.httpRequests
      const normalized = normalizeGa4ReportResponse(reportType, {
        dimensionHeaders: reportResult.dimensionHeaders,
        metricHeaders: reportResult.metricHeaders,
        rows: reportResult.rows,
        rowCount: reportResult.rowCount,
        metadata: reportResult.metadata,
      })
      warnings.push(...normalized.warnings.map(item => ({
        code: `${reportType}:${item.code}`,
        message: item.message,
      })))
      recordsFetched += normalized.rowCount
      if (!responseMetadata.timeZone && normalized.metadata.timeZone) {
        responseMetadata = {
          currencyCode: normalized.metadata.currencyCode,
          timeZone: normalized.metadata.timeZone,
          subjectToThresholding: normalized.metadata.subjectToThresholding,
          source: reportType,
        }
      } else if (normalized.metadata.subjectToThresholding) {
        responseMetadata.subjectToThresholding = true
      }
      if (normalized.rows.length > 0) {
        rowsWritten += await replaceReportRowsForWindow({
          websiteId: website.id,
          reportType,
          windowStart: window.windowStart,
          windowEnd: window.windowEnd,
          rows: normalized.rows,
        })
      } else {
        // Reconcile removals when GA4 returns no rows for the window.
        const bounds = dbDateRangeBounds(window.windowStart, window.windowEnd)
        await prisma.ga4DailyMetric.deleteMany({
          where: { websiteId: website.id, reportType, metricDate: { gte: bounds.from, lte: bounds.to } },
        })
      }
      reportsRun.push(reportType)
    }

    const completedAt = new Date()
    const hasWarnings = warnings.length > 0
    const status: SyncWebsiteResult['status'] = hasWarnings ? 'PARTIAL' : 'SUCCESS'
    const nextCursor: Record<string, unknown> = { ...cursorBefore }
    if (kind === 'BACKFILL') {
      if (window.nextBackfillFrom) {
        nextCursor.backfillNextFrom = window.nextBackfillFrom
      } else {
        delete nextCursor.backfillNextFrom
      }
    } else {
      nextCursor.incrementalEndDate = window.windowEnd
    }
    const cursorAfterString = JSON.stringify(nextCursor)
    const backfillStatus = kind === 'BACKFILL'
      ? (window.backfillComplete
        ? (hasWarnings ? 'PARTIAL' : 'COMPLETED')
        : 'IN_PROGRESS')
      : state.backfillStatus
    const metadata: Record<string, unknown> = {
      warnings,
      reportsRun,
      skippedReports,
      backfillComplete: window.backfillComplete,
      fullBackfillWindow: window.fullBackfillStart && window.fullBackfillEnd
        ? { start: window.fullBackfillStart, end: window.fullBackfillEnd }
        : null,
      responseMetadata,
      subjectToThresholding: responseMetadata.subjectToThresholding,
      includesToday: window.windowEnd === dateInTimeZone(now, website.reportingTimezone || 'UTC'),
      requestWindow: { start: window.windowStart, end: window.windowEnd },
      rowCount: recordsFetched,
      metricsRun: reportsRun.reduce<Record<string, string[]>>((acc, report) => {
        acc[report] = GA4_REPORT_DEFINITIONS[report].metrics.map(key => GA4_METRIC_DEFINITIONS[key].apiMetric)
        return acc
      }, {}),
    }
    await prisma.$transaction(async tx => {
      await tx.ga4SyncRun.update({
        where: { id: run.id },
        data: {
          status,
          completedAt,
          recordsFetched,
          rowsWritten,
          httpRequests,
          cursorAfter: cursorAfterString,
          metadata: metadata as Prisma.InputJsonValue,
        },
      })
      await tx.ga4SyncState.update({
        where: { websiteId },
        data: {
          lastAttemptAt: now,
          lastSuccessAt: completedAt,
          lastErrorCode: null,
          lastErrorMessage: null,
          lastErrorAt: null,
          cursor: nextCursor as Prisma.InputJsonValue,
          ...(kind === 'BACKFILL' ? {
            backfillStatus,
            ...(window.backfillComplete ? { backfillCompletedAt: completedAt } : {}),
          } : {}),
        },
      })
      await tx.website.update({
        where: { id: website.id },
        data: {
          lastSuccessfulSyncAt: completedAt,
          lastErrorCode: null,
          lastErrorMessage: null,
          lastErrorAt: null,
          ...(responseMetadata.timeZone ? { reportingTimezone: responseMetadata.timeZone } : {}),
          ...(responseMetadata.currencyCode ? { reportingCurrency: responseMetadata.currencyCode } : {}),
          connectionStatus: 'connected',
        },
      })
    })
    return {
      websiteId,
      ownerId: website.ownerId,
      runId: run.id,
      kind,
      status,
      windowStart: window.windowStart,
      windowEnd: window.windowEnd,
      recordsFetched,
      rowsWritten,
      httpRequests,
      warnings,
      reportsRun,
      skippedReports,
      backfillStatus,
      cursorAfter: window.nextBackfillFrom,
      completed: true,
      metadata,
    }
  } catch (error) {
    const completedAt = new Date()
    const isGa4 = error instanceof Ga4Error
    const code = isGa4 ? error.code : error instanceof Ga4SyncError ? error.code : 'ga4_sync_failed'
    const message = error instanceof Error ? error.message.slice(0, 400) : 'GA4 sync failed.'
    const retryAfterMs = isGa4 ? error.retryAfterMs ?? null : null
    const errorMetadata: Record<string, unknown> = {
      warnings,
      reportsRun,
      skippedReports,
      httpRequests,
      errorCode: code,
      retryable: isGa4 ? error.retryable : false,
      rateLimitResetAt: retryAfterMs ? new Date(Date.now() + retryAfterMs).toISOString() : null,
    }
    await prisma.$transaction(async tx => {
      await tx.ga4SyncRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          completedAt,
          recordsFetched,
          rowsWritten,
          httpRequests,
          errorCode: code,
          errorMessage: message,
          rateLimitResetAt: retryAfterMs ? new Date(Date.now() + retryAfterMs) : null,
          metadata: errorMetadata as Prisma.InputJsonValue,
        },
      })
      const existingState = await tx.ga4SyncState.findUnique({ where: { websiteId }, select: { cursor: true, backfillStatus: true } })
      const preserveCursor = parseCursor(existingState?.cursor)
      // Keep backfillNextFrom pointing at the failed chunk so resume retries it.
      if (kind === 'BACKFILL') preserveCursor.backfillNextFrom = window.windowStart
      await tx.ga4SyncState.update({
        where: { websiteId },
        data: {
          lastAttemptAt: now,
          lastErrorCode: code,
          lastErrorMessage: message,
          lastErrorAt: completedAt,
          cursor: preserveCursor as Prisma.InputJsonValue,
          ...(kind === 'BACKFILL' ? { backfillStatus: 'FAILED' } : {}),
        },
      })
      await tx.website.update({
        where: { id: website.id },
        data: {
          lastAttemptAt: now,
          lastErrorCode: code,
          lastErrorMessage: message,
          lastErrorAt: completedAt,
          connectionStatus: 'error',
        },
      })
    }).catch(() => {})
    throw error
  }
}

export async function cancelGa4Backfill(ownerId: string, websiteId: string): Promise<void> {
  const website = await prisma.website.findFirst({ where: { id: websiteId, ownerId }, select: { id: true } })
  if (!website) throw new Ga4SyncError('Website not found.', 'website_not_found', 404)
  await prisma.ga4SyncState.upsert({
    where: { websiteId },
    create: { websiteId, backfillStatus: 'CANCELLED', backfillCancelRequestedAt: new Date() },
    update: { backfillStatus: 'CANCELLED', backfillCancelRequestedAt: new Date() },
  })
}

export async function getGa4SyncOverview(ownerId: string): Promise<{
  websites: Array<{
    websiteId: string
    name: string
    brandKey: string
    ga4PropertyId: string | null
    connectionStatus: string
    lastAttemptAt: string | null
    lastSuccessAt: string | null
    lastErrorCode: string | null
    lastErrorMessage: string | null
    backfillStatus: string
    backfillWindowStart: string | null
    backfillWindowEnd: string | null
    backfillCompletedAt: string | null
    latestRunStatus: string | null
    latestRunAt: string | null
  }>
  recentRuns: Array<{
    id: string
    websiteId: string
    websiteName: string
    kind: string
    status: string
    startedAt: string
    completedAt: string | null
    windowStart: string | null
    windowEnd: string | null
    recordsFetched: number
    rowsWritten: number
    httpRequests: number
    errorCode: string | null
    errorMessage: string | null
    warnings: Array<{ code: string; message: string }>
  }>
  auth: Awaited<ReturnType<typeof getGa4AuthStatus>>
}> {
  const [websites, runs, auth] = await Promise.all([
    prisma.website.findMany({
      where: { ownerId },
      include: {
        ga4SyncState: true,
        ga4SyncRuns: { orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: 1 },
      },
      orderBy: [{ name: 'asc' }],
    }),
    prisma.ga4SyncRun.findMany({
      where: { website: { ownerId } },
      include: { website: { select: { name: true } } },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: 50,
    }),
    getGa4AuthStatus(ownerId),
  ])
  return {
    websites: websites.map(site => ({
      websiteId: site.id,
      name: site.name,
      brandKey: site.brandKey,
      ga4PropertyId: site.ga4PropertyId,
      connectionStatus: site.connectionStatus,
      lastAttemptAt: site.ga4SyncState?.lastAttemptAt?.toISOString() ?? null,
      lastSuccessAt: site.ga4SyncState?.lastSuccessAt?.toISOString() ?? null,
      lastErrorCode: site.ga4SyncState?.lastErrorCode ?? null,
      lastErrorMessage: site.ga4SyncState?.lastErrorMessage ?? null,
      backfillStatus: site.ga4SyncState?.backfillStatus ?? 'IDLE',
      backfillWindowStart: site.ga4SyncState?.backfillWindowStart?.toISOString() ?? null,
      backfillWindowEnd: site.ga4SyncState?.backfillWindowEnd?.toISOString() ?? null,
      backfillCompletedAt: site.ga4SyncState?.backfillCompletedAt?.toISOString() ?? null,
      latestRunStatus: site.ga4SyncRuns[0]?.status ?? null,
      latestRunAt: site.ga4SyncRuns[0]?.startedAt?.toISOString() ?? null,
    })),
    recentRuns: runs.map(run => ({
      id: run.id,
      websiteId: run.websiteId,
      websiteName: run.website.name,
      kind: run.kind,
      status: run.status,
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt?.toISOString() ?? null,
      windowStart: isoFromDate(run.windowStart),
      windowEnd: isoFromDate(run.windowEnd),
      recordsFetched: run.recordsFetched,
      rowsWritten: run.rowsWritten,
      httpRequests: run.httpRequests,
      errorCode: run.errorCode,
      errorMessage: run.errorMessage,
      warnings: extractRunWarnings(run.metadata),
    })),
    auth,
  }
}

export { deriveAverageEngagementTime, isoDateFromGa4Date }
