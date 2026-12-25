export type PlatformKey =
  | 'LINKEDIN' | 'FACEBOOK' | 'INSTAGRAM' | 'THREADS' | 'TWITTER' | 'BLUESKY'
  | 'TELEGRAM' | 'YOUTUBE' | 'TIKTOK' | 'PINTEREST' | 'TUMBLR' | 'WORDPRESS'

export type AccountStatus =
  | 'operational'
  | 'awaiting_live'
  | 'connected'
  | 'expired'
  | 'externally_blocked'
  | 'setup_required'
  | 'owner_action'
  | 'inactive'
  | 'deferred'

export type ViewKey = 'brands' | 'accounts' | 'settings' | 'compose' | 'calendar' | 'queue' | 'history' | 'analytics'

export interface PreviewAccount {
  id: string
  brandId: string | null
  platform: PlatformKey
  name: string
  handle?: string | null
  accountType: 'PAGE' | 'PERSONAL' | 'CHANNEL' | 'BLOG'
  externalId?: string
  avatarUrl?: string
  status: AccountStatus
  note?: string
  liveAcceptance?: boolean
}

export interface PreviewBrand {
  id: string
  key: string
  name: string
  website: string
  blogSource?: string
  logo?: string
  color: string
  voice: string
  hashtags: string[]
  isActive: boolean
  openclawLocked: boolean
  pending: number
  healthLabel: string
  healthTone: 'good' | 'warn' | 'bad' | 'muted'
}

export const PLATFORM_ORDER: PlatformKey[] = [
  'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'THREADS', 'BLUESKY', 'TELEGRAM',
  'YOUTUBE', 'TIKTOK', 'PINTEREST', 'TUMBLR', 'TWITTER', 'WORDPRESS',
]

export const PLATFORM_META: Record<PlatformKey, { name: string; color: string; tint: string }> = {
  LINKEDIN: { name: 'LinkedIn', color: '#0a66c2', tint: 'rgba(10,102,194,0.09)' },
  FACEBOOK: { name: 'Facebook', color: '#1877f2', tint: 'rgba(24,119,242,0.09)' },
  INSTAGRAM: { name: 'Instagram', color: '#d62976', tint: 'rgba(214,41,118,0.09)' },
  THREADS: { name: 'Threads', color: '#161616', tint: 'rgba(22,22,22,0.08)' },
  TWITTER: { name: 'X (Twitter)', color: '#111111', tint: 'rgba(17,17,17,0.08)' },
  BLUESKY: { name: 'Bluesky', color: '#1185fe', tint: 'rgba(17,133,254,0.09)' },
  TELEGRAM: { name: 'Telegram', color: '#229ed9', tint: 'rgba(34,158,217,0.09)' },
  YOUTUBE: { name: 'YouTube', color: '#e53935', tint: 'rgba(229,57,53,0.09)' },
  TIKTOK: { name: 'TikTok', color: '#111111', tint: 'rgba(17,17,17,0.08)' },
  PINTEREST: { name: 'Pinterest', color: '#e60023', tint: 'rgba(230,0,35,0.08)' },
  TUMBLR: { name: 'Tumblr', color: '#36465d', tint: 'rgba(54,70,93,0.09)' },
  WORDPRESS: { name: 'WordPress', color: '#21759b', tint: 'rgba(33,117,155,0.09)' },
}

export const STATUS_META: Record<AccountStatus, { label: string; tone: 'good' | 'accent' | 'warn' | 'bad' | 'muted' | 'neutral' }> = {
  operational: { label: 'Operational', tone: 'good' },
  awaiting_live: { label: 'Awaiting live acceptance', tone: 'accent' },
  connected: { label: 'Connected', tone: 'neutral' },
  expired: { label: 'Expired · Reconnect', tone: 'warn' },
  externally_blocked: { label: 'Externally blocked', tone: 'bad' },
  setup_required: { label: 'Setup required', tone: 'muted' },
  owner_action: { label: 'Owner action', tone: 'warn' },
  inactive: { label: 'Inactive', tone: 'muted' },
  deferred: { label: 'Deferred · FREE_ONLY', tone: 'muted' },
}

export const CONNECTED_STATUSES: AccountStatus[] = ['operational', 'awaiting_live', 'connected', 'expired']
export const ATTENTION_STATUSES: AccountStatus[] = ['expired', 'externally_blocked', 'setup_required', 'owner_action']

export function isConnected(account: PreviewAccount): boolean {
  return CONNECTED_STATUSES.includes(account.status)
}

export const SEED_BRANDS: PreviewBrand[] = [
  {
    id: 'brand-9cv9', key: '9cv9', name: '9cv9', website: 'https://9cv9.com',
    blogSource: 'https://blog.9cv9.com/feed/', logo: '/preview/brands/9cv9.png',
    color: '#6c5ce7', voice: 'Professional, factual and practical. Career and technology insights without hype.',
    hashtags: ['#9cv9', '#Careers', '#Technology'], isActive: true, openclawLocked: true,
    pending: 60, healthLabel: 'Healthy · 18/18 operational', healthTone: 'good',
  },
  {
    id: 'brand-applabx', key: 'applabx', name: 'AppLabx', website: 'https://applabx.com',
    blogSource: 'https://blog.applabx.com/feed/', logo: '/preview/brands/applabx.png',
    color: '#7c6eff', voice: 'Professional, factual, informative and practical. Digital marketing, SEO, GEO and product development.',
    hashtags: ['#AppLabx', '#DigitalMarketing', '#SEO'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Attention · 3 external blockers', healthTone: 'warn',
  },
  {
    id: 'brand-invest-vietnam', key: 'invest-vietnam', name: 'Invest Vietnam', website: 'https://investvietnam.vn',
    logo: '/preview/brands/invest-vietnam.png', color: '#0f766e',
    voice: 'Informative and trustworthy. Practical investment and market entry guidance for Vietnam.',
    hashtags: ['#InvestVietnam', '#VietnamBusiness'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-urbancv', key: 'urbancv', name: 'UrbanCV', website: 'https://urbancv.com',
    logo: '/preview/brands/urbancv.png', color: '#2563eb',
    voice: 'Friendly, clear and career-focused. Help professionals present their best work.',
    hashtags: ['#UrbanCV', '#CVTips', '#CareerGrowth'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-jobsrefer', key: 'jobsrefer', name: 'Jobsrefer', website: 'https://jobsrefer.com',
    logo: '/preview/brands/jobsrefer.png', color: '#e67e22',
    voice: 'Helpful, direct and people-first. Referral-led hiring insights for employers and candidates.',
    hashtags: ['#Jobsrefer', '#Hiring', '#Referrals'], isActive: true, openclawLocked: true,
    pending: 3, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-gils-product-studio', key: 'gils-product-studio', name: "Gil's Product Studio", website: 'https://gilsproductstudio.com',
    color: '#334155', voice: 'Thoughtful, candid and product-led. Notes from building useful software.',
    hashtags: ['#ProductStudio', '#ProductDesign'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-sunnyanhanh', key: 'sunnyanhanh', name: 'Sunny & AnhAnh', website: '',
    color: '#db2777', voice: 'Warm, creative and personal. Behind-the-scenes stories and production updates.',
    hashtags: ['#SunnyAnhAnh', '#Production'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-nghe-dev', key: 'nghe-dev', name: 'Nghe Dev', website: 'https://nghe.dev',
    color: '#0d9488', voice: 'Technical, concise and community-minded. Practical notes for software developers.',
    hashtags: ['#NgheDev', '#DevCommunity', '#SoftwareEngineering'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-ao-dai-store', key: 'ao-dai-store', name: 'Ao Dai Store', website: 'https://aodaistore.com',
    color: '#be123c', voice: 'Elegant, warm and detail-oriented. Traditional Vietnamese craft with a modern voice.',
    hashtags: ['#AoDai', '#VietnameseCraft'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-postify', key: 'postify', name: 'Postify', website: 'https://postify.applabx.com',
    color: '#7c6eff', voice: 'Clear, efficient and product-focused. Practical multi-platform publishing updates.',
    hashtags: ['#Postify', '#SocialMediaManagement'], isActive: true, openclawLocked: true,
    pending: 1, healthLabel: 'Awaiting live acceptance', healthTone: 'warn',
  },
  {
    id: 'brand-softwarecompare', key: 'softwarecompare', name: 'SoftwareCompare', website: 'https://softwarecompare.applabx.com',
    color: '#64748b', voice: 'Neutral, evidence-based software comparisons.', hashtags: [],
    isActive: false, openclawLocked: false, pending: 0, healthLabel: 'Archived', healthTone: 'muted',
  },
  {
    id: 'brand-servercompare', key: 'servercompare', name: 'ServerCompare', website: 'https://servercompare.applabx.com',
    color: '#64748b', voice: 'Neutral, evidence-based server and hosting comparisons.', hashtags: [],
    isActive: false, openclawLocked: false, pending: 0, healthLabel: 'Archived', healthTone: 'muted',
  },
]

const linkedIn9cv9: Array<[string, string, string]> = [
  ['9cv9 | Vietnam Number One Career Platform', '9cv9', '13250249'],
  ['9cv9', '9cv9official', '66325207'],
  ['9cv9 Australia', '9cv9-australia', '69113263'],
  ['9cv9 Canada', '9cv9-canada', '69328348'],
  ['9cv9 Indonesia', '9cv9-indonesia', '65669853'],
  ['9cv9 Malaysia', '9cv9-malaysia', '66731203'],
  ['9cv9 Partners', '9cv9-partners', '74739084'],
  ['9cv9 Philippines', '9cv9-philippines', '67975915'],
  ['9cv9 Tech Hiring and Offshoring', '9cv9-tech-hiring', '13753548'],
  ['9cv9 Thailand', '9cv9-thailand', '67538281'],
  ['9cv9 UAE', '9cv9-uae', '72009964'],
  ['9cv9 UK', '9cv9-uk', '69076723'],
]

const accounts: PreviewAccount[] = [
  ...linkedIn9cv9.map(([name, handle, externalId], index) => ({
    id: `li-9cv9-${index}`, brandId: '9cv9', platform: 'LINKEDIN' as PlatformKey, name, handle,
    accountType: 'PAGE' as const, externalId, status: 'operational' as AccountStatus,
    avatarUrl: index === 0 ? '/preview/brands/9cv9.png' : undefined,
  })),
  { id: 'fb-9cv9-sg', brandId: '9cv9', platform: 'FACEBOOK', name: '9cv9 Singapore', handle: null, accountType: 'PAGE', externalId: '1782279662065630', status: 'operational', avatarUrl: '/preview/brands/9cv9.png' },
  { id: 'ig-9cv9', brandId: '9cv9', platform: 'INSTAGRAM', name: '9cv9', handle: '9cv9official', accountType: 'PERSONAL', externalId: '17841444379383183', status: 'operational' },
  { id: 'th-9cv9', brandId: '9cv9', platform: 'THREADS', name: '9cv9', handle: '9cv9official', accountType: 'PERSONAL', externalId: '29317874814577975', status: 'operational' },
  { id: 'bs-9cv9', brandId: '9cv9', platform: 'BLUESKY', name: '9cv9recruitment.bsky.social', handle: '9cv9recruitment.bsky.social', accountType: 'PERSONAL', externalId: 'did:plc:zpueuw2rkwmbzunwgvmkrt5u', status: 'operational' },
  { id: 'tu-9cv9', brandId: '9cv9', platform: 'TUMBLR', name: '9cv9recruitmentagency', handle: '9cv9recruitmentagency.tumblr.com', accountType: 'BLOG', externalId: '9cv9recruitmentagency', status: 'operational' },
  { id: 'tg-9cv9', brandId: '9cv9', platform: 'TELEGRAM', name: '9cv9 Official', handle: '@ninecvnineofficial', accountType: 'CHANNEL', externalId: '-1005740077743', status: 'operational' },

  // AppLabx — 1 connected destination + candidate/blocked platforms for readiness design
  { id: 'li-applabx', brandId: 'applabx', platform: 'LINKEDIN', name: 'AppLabx', handle: 'applabx', accountType: 'PAGE', externalId: '10526112', status: 'awaiting_live', liveAcceptance: true, avatarUrl: '/preview/brands/applabx.png', note: 'Verified destination · first live acceptance pending owner approval' },
  { id: 'fb-applabx', brandId: 'applabx', platform: 'FACEBOOK', name: 'AppLabx Page', handle: '1656709764567789', accountType: 'PAGE', externalId: '1656709764567789', status: 'externally_blocked', note: 'Meta business portfolio restriction — can’t add or share Pages' },
  { id: 'ig-applabx', brandId: 'applabx', platform: 'INSTAGRAM', name: 'AppLabx', handle: '@applabx.official', accountType: 'PERSONAL', externalId: '17841403111703345', status: 'externally_blocked', note: 'Linked to restricted Meta business portfolio' },
  { id: 'th-applabx', brandId: 'applabx', platform: 'THREADS', name: 'AppLabx', handle: '@applabx.official', accountType: 'PERSONAL', externalId: 'pending', status: 'owner_action', note: 'Threads Tester invitation pending acceptance' },
  { id: 'bs-applabx', brandId: 'applabx', platform: 'BLUESKY', name: 'AppLabx', handle: 'applabx.bsky.social', accountType: 'PERSONAL', externalId: 'did:plc:znkkjfonq4xmztm6zp3xuj7f', status: 'owner_action', note: 'Dedicated App Password required' },
  { id: 'pi-applabx', brandId: 'applabx', platform: 'PINTEREST', name: 'AppLabx', handle: 'applabx', accountType: 'PAGE', externalId: 'applabx', status: 'externally_blocked', note: 'Developer app 1660218 — Trial access pending' },
  { id: 'yt-applabx', brandId: 'applabx', platform: 'YOUTUBE', name: 'AppLabx Digital Marketing', handle: '@applabx.marketing', accountType: 'CHANNEL', externalId: 'UCZWVyqUebbau8vbJRfTxSUQ', status: 'setup_required', note: 'Connector deferred — no Google credentials configured' },
  { id: 'tt-applabx', brandId: 'applabx', platform: 'TIKTOK', name: 'AppLabx Digital AI Agency', handle: '@applabx', accountType: 'PERSONAL', externalId: 'applabx', status: 'setup_required', note: 'Connector deferred' },
  { id: 'tg-applabx', brandId: 'applabx', platform: 'TELEGRAM', name: 'Proposed channel', handle: '@applabx_official', accountType: 'CHANNEL', externalId: '', status: 'setup_required', note: 'Channel proposal awaiting owner approval' },
  { id: 'tu-applabx', brandId: 'applabx', platform: 'TUMBLR', name: 'Proposed blog', handle: 'applabx.tumblr.com', accountType: 'BLOG', externalId: '', status: 'setup_required', note: 'Blog proposal awaiting owner approval' },
  { id: 'tw-applabx', brandId: 'applabx', platform: 'TWITTER', name: 'AppLabx', handle: '@applabx_com', accountType: 'PERSONAL', externalId: 'applabx_com', status: 'deferred', note: 'Deferred under FREE_ONLY' },

  // Other active brands — connected, awaiting first live acceptance
  { id: 'li-invest', brandId: 'invest-vietnam', platform: 'LINKEDIN', name: 'Invest Vietnam', handle: 'invest-vietnam', accountType: 'PAGE', externalId: '89941260', status: 'awaiting_live' },
  { id: 'li-urbancv', brandId: 'urbancv', platform: 'LINKEDIN', name: 'Urban CV', handle: 'urban-cv', accountType: 'PAGE', externalId: '72584087', status: 'awaiting_live' },
  { id: 'li-jobsrefer', brandId: 'jobsrefer', platform: 'LINKEDIN', name: 'Jobsrefer', handle: 'jobsrefer', accountType: 'PAGE', externalId: '14725677', status: 'awaiting_live' },
  { id: 'li-jobsrefer-employer', brandId: 'jobsrefer', platform: 'LINKEDIN', name: 'Jobsrefer Employer', handle: 'jobsrefer-employer', accountType: 'PAGE', externalId: '74724776', status: 'awaiting_live' },
  { id: 'li-jobsrefer-id', brandId: 'jobsrefer', platform: 'LINKEDIN', name: 'Jobsrefer Indonesia', handle: 'jobsrefer-indonesia', accountType: 'PAGE', externalId: '54350022', status: 'awaiting_live' },
  { id: 'li-gilstudio', brandId: 'gils-product-studio', platform: 'LINKEDIN', name: "Gil's Product Studio", handle: 'gil-s-product-studio', accountType: 'PAGE', externalId: '109657520', status: 'awaiting_live' },
  { id: 'li-sunny', brandId: 'sunnyanhanh', platform: 'LINKEDIN', name: 'Sunny & AnhAnh Productions', handle: 'sunnyanhanh', accountType: 'PAGE', externalId: '91338066', status: 'awaiting_live' },
  { id: 'li-nghedev', brandId: 'nghe-dev', platform: 'LINKEDIN', name: 'Nghe Dev Tech Community', handle: 'nghe-dev', accountType: 'PAGE', externalId: '13396337', status: 'awaiting_live' },
  { id: 'li-aodai', brandId: 'ao-dai-store', platform: 'LINKEDIN', name: 'Ao Dai Store', handle: 'ao-dai-store', accountType: 'PAGE', externalId: '90396482', status: 'awaiting_live' },
  { id: 'li-postify', brandId: 'postify', platform: 'LINKEDIN', name: 'Postify App Official', handle: 'postify-app-official', accountType: 'PAGE', externalId: '113384280', status: 'awaiting_live' },

  // Unassigned accounts (no verified brand mapping)
  { id: 'unassigned-li-gilbert', brandId: null, platform: 'LINKEDIN', name: 'Gilbert Neo', handle: null, accountType: 'PERSONAL', externalId: 'oiqw1bwbFp', status: 'connected', note: 'Personal profile — not mapped to a brand' },
  { id: 'unassigned-li-gilbert-page', brandId: null, platform: 'LINKEDIN', name: 'Gilbert Neo', handle: 'gilbertneopage', accountType: 'PAGE', externalId: '31172683', status: 'connected', note: 'Unverified brand mapping' },
  { id: 'unassigned-fb-9cv9-vn', brandId: null, platform: 'FACEBOOK', name: '9cv9 Vietnam', handle: null, accountType: 'PAGE', externalId: '104705461830678', status: 'expired', note: 'Previously connected · inactive; reconnect and verify before assigning' },
]

export const SEED_ACCOUNTS: PreviewAccount[] = accounts
