export type BrandAccountStatus = 'operational' | 'awaiting_live' | 'connected' | 'expired'

export interface BrandPortfolioBrand {
  id: string
  key: string
  name: string
  ownerId: string
  isActive: boolean
  isArchived: boolean
  archivedAt: string | null
  isFavorite: boolean
  sortOrder: number
  logoUrl: string | null
  website: string | null
  blogSource: string | null
  primaryColor: string
  brandVoice: string | null
  defaultHashtags: string[]
  openclawBrand: boolean
  persisted: boolean
  source: 'explicit' | 'openclaw' | 'default'
  accountCount: number
  connectedAccounts: number
  operationalDestinations: number
  awaitingLiveAcceptance: number
  attentionCount: number
  platforms: string[]
  pendingPublications: number
  healthLabel: string
  healthTone: 'good' | 'warn' | 'bad' | 'muted'
}

export interface BrandPortfolioAccount {
  id: string
  userId: string
  platform: string
  accountType: string
  name: string
  handle: string | null
  externalId: string
  avatarUrl: string | null
  scopes: string[]
  isActive: boolean
  tokenExpiry: string | null
  isExpired: boolean
  status: BrandAccountStatus
  operational: boolean
  successfulPublications: number
  lastPublishedAt: string | null
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  brandSource: 'explicit' | 'openclaw' | 'default' | null
  effectiveBrandId: string | null
  openclawBrandKeys: string[]
  assignmentLocked: boolean
}

export interface BrandInventoryCandidate {
  id: string
  brandId: string | null
  brandKey: string | null
  brandName: string | null
  platform: string
  accountType: string
  displayName: string
  handle: string | null
  profileUrl: string | null
  providerAccountId: string | null
  notes: string | null
  connectionStatus: string
  blockerMessage: string | null
  isArchived: boolean
}

export interface BrandPortfolioSummary {
  activeBrands: number
  totalBrands: number
  archivedBrands: number
  connectedAccounts: number
  operationalDestinations: number
  awaitingLiveAcceptance: number
  pendingPublications: number
  platformsConnected: number
  unassignedAccounts: number
}

export interface BrandPortfolio {
  brands: BrandPortfolioBrand[]
  accounts: BrandPortfolioAccount[]
  candidates: BrandInventoryCandidate[]
  unassignedCount: number
  openclawBrandKeys: string[]
  summary: BrandPortfolioSummary
}

export interface AccountsResponse {
  accounts: BrandPortfolioAccount[]
  grouped: Record<string, BrandPortfolioAccount[]>
  platforms: Record<string, { configured: boolean; missing: string[] }>
  media: { cloudinaryConfigured: boolean; missing: string[] } | null
  brand: BrandPortfolioBrand | null
  candidates: BrandInventoryCandidate[]
  scope: { brandKey?: string; unassigned?: boolean }
  stats: {
    connected: number
    operational: number
    awaitingLiveAcceptance: number
    attention: number
    platforms: number
    platformList: string[]
    expired: number
    candidates: number
  }
  portfolioSummary: BrandPortfolioSummary
}
