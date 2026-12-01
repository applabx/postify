import { NextRequest, NextResponse } from 'next/server'
import { refreshExpiringTokens } from '@/lib/token-refresh'
import { safeError } from '@/lib/safe-error'
import { authorizeCron } from '@/lib/cron-auth'

/**
 * Daily token refresh.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` only. The secret is compared in
 * constant time and is never accepted from the query string (URLs are written
 * to proxy/CDN access logs).
 *
 *   curl -fsS -H "Authorization: Bearer $CRON_SECRET" \
 *     https://postify.applabx.com/api/cron/refresh-tokens
 *
 * Fails closed when CRON_SECRET is not configured.
 */

export async function GET(req: NextRequest) {
  const auth = authorizeCron({
    authorization: req.headers.get('authorization'),
    querySecret: new URL(req.url).searchParams.get('secret'),
    expectedSecret: process.env.CRON_SECRET,
    allowLegacyQuery: process.env.CRON_ALLOW_LEGACY_QUERY === 'true',
  })
  if (auth.via === 'query-legacy') {
    // Migration aid only: values are never logged.
    console.warn('[Cron] legacy ?secret= authentication used — switch to Authorization: Bearer')
  }
  if (!auth.ok) {
    if (auth.status === 503) {
      console.error('[Cron] CRON_SECRET is not configured — refusing to run')
      return NextResponse.json({ error: 'Cron is not configured' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await refreshExpiringTokens()
    return NextResponse.json({ success: true, timestamp: new Date().toISOString() })
  } catch (err) {
    console.error('[Cron] Token refresh failed:', safeError(err))
    return NextResponse.json({ error: 'Token refresh failed' }, { status: 500 })
  }
}
