import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { AnalyticsQueryError, parseDashboardFilters } from '@/lib/analytics/dashboard'
import { getDashboardDataCached } from '@/lib/analytics/cache'
import type { AnalyticsDashboardResponse } from '@/lib/analytics/contracts'
import AnalyticsClient from './analytics-client'
import { loadBrandPortfolio } from '@/lib/brand-portfolio'

export const dynamic = 'force-dynamic'

const VIEWS = ['overview', 'brands', 'content', 'traffic', 'accounts', 'operations', 'intelligence'] as const

function firstValue(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return null
}

function buildSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(raw)) {
    const single = firstValue(value)
    if (single !== null && single !== '') params.set(key, single)
  }
  return params
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    redirect('/login?callbackUrl=%2Fanalytics')
  }
  const raw = await searchParams
  const sp = buildSearchParams(raw)
  const globalBrand = sp.get('brand')
  let unresolvedBrand = false
  if (globalBrand && globalBrand !== 'all' && !sp.get('brandId')) {
    try {
      const portfolio = await loadBrandPortfolio({ id: session.user.id, email: session.user.email })
      const brand = portfolio.brands.find(item => item.key === globalBrand || item.id === globalBrand)
      if (brand) sp.set('brandId', brand.id)
      else unresolvedBrand = true
    } catch {
      unresolvedBrand = true
    }
  }
  const requestedView = sp.get('view') || 'overview'
  const initialView = (VIEWS as readonly string[]).includes(requestedView) ? requestedView : 'overview'
  let initialData: AnalyticsDashboardResponse | null = null
  let initialError: string | null = null
  let initialCacheInfo: { status: string; source: string | null; ageSeconds: number; refreshing: boolean } | null = null
  try {
    if (unresolvedBrand) throw new AnalyticsQueryError('Brand not found.', 'brand_not_found', 404)
    const filters = parseDashboardFilters(sp)
    if (initialView === 'brands' && filters.includeAccounts === undefined) {
      filters.includeAccounts = '1'
    }
    const result = await getDashboardDataCached({
      owner: {
        id: session.user.id,
        email: session.user.email ?? null,
        name: session.user.name ?? null,
      },
      filters,
    })
    initialData = result.data
    initialCacheInfo = {
      status: result.cacheStatus,
      source: result.cacheSource,
      ageSeconds: result.ageSeconds,
      refreshing: result.refreshing,
    }
  } catch (error) {
    if (error instanceof AnalyticsQueryError) {
      initialError = error.message
    } else {
      console.error('analytics server page error:', error instanceof Error ? error.message : 'unknown')
      initialError = 'Could not load analytics.'
    }
  }
  return (
    <AnalyticsClient
      initialData={initialData}
      initialError={initialError}
      initialQueryString={sp.toString()}
      initialView={initialView}
      initialCacheInfo={initialCacheInfo}
    />
  )
}
