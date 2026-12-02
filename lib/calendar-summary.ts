/**
 * Calendar aggregation helpers.
 *
 * The calendar must show accurate per-day counts even when a workspace holds
 * thousands of posts. Counting is therefore done from a *narrow* projection
 * (id/status/timestamps only) instead of loading full posts, and day details
 * are fetched on demand.
 */

export interface SummaryRow {
  status: string
  scheduledAt: Date | string | null
  publishedAt: Date | string | null
  createdAt: Date | string
}

export interface CalendarSummary {
  total: number
  byStatus: Record<string, number>
  byDay: Record<string, Record<string, number>>
  truncated: boolean
}

export const SUMMARY_ROW_LIMIT = 20000

function dayKey(value: Date | string): string {
  const d = typeof value === 'string' ? new Date(value) : value
  return d.toISOString().slice(0, 10)
}

export function summarisePosts(rows: SummaryRow[], limit = SUMMARY_ROW_LIMIT): CalendarSummary {
  const byStatus: Record<string, number> = {}
  const byDay: Record<string, Record<string, number>> = {}
  let counted = 0

  for (const row of rows) {
    if (counted >= limit) break
    counted++
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1
    const when = row.scheduledAt ?? row.publishedAt ?? row.createdAt
    const day = dayKey(when)
    byDay[day] = byDay[day] ?? {}
    byDay[day][row.status] = (byDay[day][row.status] ?? 0) + 1
  }

  return { total: counted, byStatus, byDay, truncated: rows.length >= limit }
}
