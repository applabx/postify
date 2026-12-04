/**
 * Format a `YYYY-MM-DD` calendar day (already resolved in the workspace
 * timezone by SQL) for a chart label. Parsing it through Date is what caused the
 * old three-day-shifted buckets, so the string is used directly.
 */
export function formatDayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return day
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  const month = months[Number(m[2]) - 1] ?? m[2]
  return `${Number(m[3])} ${month}`
}
