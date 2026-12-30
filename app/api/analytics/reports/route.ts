import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { safeError } from '@/lib/safe-error'
import {
  buildAnalyticsReport,
  getLatestReportDelivery,
  getReportDeliveryConfig,
  isReportPreset,
  publicDeliveryConfig,
  type ReportPreset,
} from '@/lib/analytics/reports'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/analytics/reports?preset=daily|weekly|monthly
 * Signed-in owner read-only executive report plus delivery configuration
 * status (never returns SMTP/Telegram secrets or recipient addresses).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  const presetRaw = req.nextUrl.searchParams.get('preset')?.trim() || 'daily'
  if (!isReportPreset(presetRaw)) {
    return NextResponse.json({ error: 'Invalid report preset.' }, { status: 400, headers: NO_STORE })
  }
  const preset: ReportPreset = presetRaw
  let owner = {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  }
  if (!owner.email) {
    owner = await prisma.user.findUnique({
      where: { id: owner.id },
      select: { id: true, email: true, name: true },
    }) ?? owner
  }
  try {
    const report = await buildAnalyticsReport({ owner, preset })
    const config = getReportDeliveryConfig(process.env)
    const latest = await getLatestReportDelivery(owner.id, preset)
    return NextResponse.json({
      ok: true,
      report,
      delivery: {
        config: publicDeliveryConfig(config),
        latest,
      },
    }, { headers: NO_STORE })
  } catch (error) {
    console.error(`analytics reports route error: ${safeError(error)}`)
    return NextResponse.json({ error: 'Could not build analytics report.' }, { status: 500, headers: NO_STORE })
  }
}
