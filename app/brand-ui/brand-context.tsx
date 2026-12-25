'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import type { BrandPortfolio, BrandPortfolioBrand } from './types'

interface BrandContextValue {
  loaded: boolean
  error: string | null
  portfolio: BrandPortfolio | null
  brands: BrandPortfolioBrand[]
  activeBrands: BrandPortfolioBrand[]
  selectedBrandKey: string
  selectedBrand: BrandPortfolioBrand | null
  isAllBrands: boolean
  recentBrandKeys: string[]
  favoriteBrands: BrandPortfolioBrand[]
  selectBrand: (key: string) => void
  refresh: () => Promise<void>
  toggleFavorite: (brand: BrandPortfolioBrand) => Promise<void>
  reorderBrands: (orderedIds: string[]) => Promise<boolean>
}

const BrandContext = createContext<BrandContextValue | null>(null)
const STORAGE_SELECTED = 'postify.selectedBrand'
const STORAGE_RECENT = 'postify.recentBrands'
const MAX_RECENT = 5

function readStorage(key: string): string | null {
  if (typeof window === 'undefined') return null
  try { return window.localStorage.getItem(key) } catch { return null }
}

function writeStorage(key: string, value: string) {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(key, value) } catch { /* storage disabled */ }
}

export function BrandProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [portfolio, setPortfolio] = useState<BrandPortfolio | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedBrandKey, setSelectedBrandKey] = useState('all')
  const [recentBrandKeys, setRecentBrandKeys] = useState<string[]>([])
  const selectedRef = useRef('all')
  const pendingNavigationRef = useRef<string | null>(null)
  const hydratedRef = useRef(false)

  const applySelection = useCallback((key: string) => {
    selectedRef.current = key
    setSelectedBrandKey(prev => (prev === key ? prev : key))
  }, [])

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/brands/portfolio', { cache: 'no-store' })
      if (!res.ok) throw new Error('load_failed')
      const data = await res.json() as BrandPortfolio
      setPortfolio(data)
      setError(null)
    } catch {
      setError('Could not load brands.')
    } finally {
      setLoaded(true)
    }
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial portfolio fetch; state updates happen after the request resolves
  useEffect(() => { void refresh() }, [refresh])

  const brands = useMemo(() => portfolio?.brands ?? [], [portfolio])
  const activeBrands = useMemo(() => brands.filter(brand => !brand.isArchived), [brands])

  const syncFromLocation = useCallback((initial: boolean) => {
    if (typeof window === 'undefined' || activeBrands.length === 0) return
    const params = new URLSearchParams(window.location.search)
    const queryBrand = params.get('brand')
    const queryBrandId = params.get('brandId')
    const pending = pendingNavigationRef.current
    if (pending !== null) {
      const urlKey = queryBrand || (queryBrandId ? brands.find(brand => brand.id === queryBrandId)?.key ?? null : null)
      if (urlKey === pending || (pending === 'all' && !queryBrand && !queryBrandId)) {
        pendingNavigationRef.current = null
      } else {
        return
      }
    }
    let recent: string[] = []
    try { recent = JSON.parse(readStorage(STORAGE_RECENT) || '[]') } catch { recent = [] }
    if (initial) {
      const validRecent = Array.isArray(recent)
        ? recent.filter((key): key is string => typeof key === 'string' && activeBrands.some(brand => brand.key === key)).slice(0, MAX_RECENT)
        : []
      setRecentBrandKeys(validRecent)
    }
    let next: string | null = null
    if (queryBrand === 'all') next = 'all'
    else if (queryBrand) {
      const match = activeBrands.find(brand => brand.key === queryBrand)
      if (match) next = match.key
    } else if (queryBrandId) {
      const match = brands.find(brand => brand.id === queryBrandId)
      if (match && !match.isArchived) next = match.key
    } else if (initial) {
      const stored = readStorage(STORAGE_SELECTED)
      if (stored === 'all') next = 'all'
      else if (stored) {
        const match = activeBrands.find(brand => brand.key === stored)
        if (match) next = match.key
      }
      if (next === null) next = 'all'
    } else {
      // Bare URL navigation inside the app: preserve the selected brand and
      // make the URL shareable again.
      if (selectedRef.current !== 'all' && activeBrands.some(brand => brand.key === selectedRef.current)) {
        next = selectedRef.current
      } else if (selectedRef.current === 'all') {
        next = 'all'
      }
    }
    if (next === null) next = 'all'
    if (next !== 'all' && !activeBrands.some(brand => brand.key === next)) next = 'all'
    const changed = selectedRef.current !== next
    hydratedRef.current = true
    applySelection(next)
    if (initial && next !== 'all') {
      writeStorage(STORAGE_SELECTED, next)
    }
    // Keep brand-scoped URLs shareable when a persisted brand was restored on
    // a bare path. Do not fight pages that use other query params.
    if (next !== 'all' && !queryBrand && !queryBrandId) {
      const nextParams = new URLSearchParams(window.location.search)
      nextParams.set('brand', next)
      router.replace(`${window.location.pathname}?${nextParams.toString()}`, { scroll: false })
    }
    void changed
  }, [activeBrands, brands, applySelection, router])

  useEffect(() => {
    if (!portfolio) return
    syncFromLocation(!hydratedRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sync on portfolio/path change; location read explicitly
  }, [portfolio, pathname])

  useEffect(() => {
    const onPop = () => {
      // Browser back/forward is authoritative: clear any optimistic pending
      // navigation guard so the URL always wins.
      pendingNavigationRef.current = null
      syncFromLocation(false)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [syncFromLocation])

  const persistRecent = useCallback((key: string) => {
    if (key === 'all') return
    setRecentBrandKeys(prev => {
      const next = [key, ...prev.filter(item => item !== key)].slice(0, MAX_RECENT)
      writeStorage(STORAGE_RECENT, JSON.stringify(next))
      return next
    })
  }, [])

  const selectBrand = useCallback((key: string) => {
    const next = key === 'all' ? 'all' : activeBrands.find(brand => brand.key === key)?.key ?? 'all'
    pendingNavigationRef.current = next
    applySelection(next)
    writeStorage(STORAGE_SELECTED, next)
    if (next !== 'all') persistRecent(next)
    if (typeof window === 'undefined') return
    // The guard only covers the optimistic window while router.push settles;
    // do not let a same-pathname navigation leave it stuck and swallow later
    // browser back/forward navigation.
    window.setTimeout(() => {
      if (pendingNavigationRef.current === next) pendingNavigationRef.current = null
    }, 1200)
    const params = new URLSearchParams(window.location.search)
    params.delete('brandId')
    if (next === 'all') params.delete('brand')
    else params.set('brand', next)
    const qs = params.toString()
    router.push(`${window.location.pathname}${qs ? `?${qs}` : ''}`, { scroll: false })
  }, [activeBrands, applySelection, persistRecent, router])

  const selectedBrand = useMemo(
    () => (selectedBrandKey === 'all' ? null : activeBrands.find(brand => brand.key === selectedBrandKey) ?? null),
    [activeBrands, selectedBrandKey],
  )
  const isAllBrands = selectedBrandKey === 'all' || !selectedBrand

  const toggleFavorite = useCallback(async (brand: BrandPortfolioBrand) => {
    if (!brand.persisted) {
      setError('Brand backfill is pending; run the backfill before pinning brands.')
      return
    }
    setPortfolio(prev => prev ? {
      ...prev,
      brands: prev.brands.map(item => (item.id === brand.id ? { ...item, isFavorite: !item.isFavorite } : item)),
    } : prev)
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brand.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isFavorite: !brand.isFavorite }),
      })
      if (!res.ok) throw new Error('failed')
      await refresh()
    } catch {
      setError('Could not update favourite brand.')
      await refresh()
    }
  }, [refresh])

  const reorderBrands = useCallback(async (orderedIds: string[]) => {
    try {
      const persistedIds = new Set(
        (portfolio?.brands ?? []).filter(brand => brand.persisted).map(brand => brand.id),
      )
      const brandIds = orderedIds.filter(id => persistedIds.has(id))
      if (brandIds.length === 0) return false
      const res = await fetch('/api/brands/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brandIds }),
      })
      if (!res.ok) throw new Error('failed')
      await refresh()
      return true
    } catch {
      setError('Could not save brand order.')
      return false
    }
  }, [portfolio, refresh])

  const value: BrandContextValue = {
    loaded,
    error,
    portfolio,
    brands,
    activeBrands,
    selectedBrandKey,
    selectedBrand,
    isAllBrands,
    recentBrandKeys,
    favoriteBrands: activeBrands.filter(brand => brand.isFavorite),
    selectBrand,
    refresh,
    toggleFavorite,
    reorderBrands,
  }

  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>
}

export function useBrand(): BrandContextValue {
  const context = useContext(BrandContext)
  if (!context) throw new Error('useBrand must be used inside BrandProvider')
  return context
}
