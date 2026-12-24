import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { loadBrandGroupsForOwner } from './brands'
import {
  Ga4Error,
  getGa4AuthStatus,
  type Ga4AuthStatus,
} from './ga4/auth'
import {
  checkGa4Compatibility,
  getGa4Property,
  listGa4DataStreams,
  listGa4KeyEvents,
} from './ga4/client'
import {
  GA4_REPORT_DEFINITIONS,
  GA4_METRIC_DEFINITIONS,
  Ga4SchemaError,
  normalizeDomain,
  normalizeGa4PropertyId,
  normalizeHostname,
  hostnameMatchesWebsite,
  extractHostnameFromStreamUri,
} from './ga4/schema'
import { UTM_OBJECTIVE_LABELS } from './utm'

type Env = Record<string, string | undefined>

export class WebsiteError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, code: string, status = 400) {
    super(message)
    this.name = 'WebsiteError'
    this.code = code
    this.status = status
  }
}

export const WEBSITE_CONNECTION_STATUSES = [
  'unconfigured',
  'needs_authorization',
  'needs_validation',
  'needs_hostname_confirmation',
  'connected',
  'error',
] as const
export type WebsiteConnectionStatus = typeof WEBSITE_CONNECTION_STATUSES[number]

export interface AvailableConversionEvent {
  eventName: string
  custom: boolean
  countingMethod: string | null
  defaultValue: unknown
}

export interface WebsiteConversionMapping {
  eventName: string
  objectiveLabel: string | null
  isEnabled: boolean
}

export interface Ga4PropertyValidation {
  propertyId: string
  propertyName: string
  accountName: string | null
  reportingTimezone: string
  reportingCurrency: string
  streams: Array<{
    name: string
    type: string
    measurementId: string | null
    defaultUri: string | null
    hostname: string | null
  }>
  keyEvents: AvailableConversionEvent[]
  compatibility: {
    checkedAt: string
    reports: Record<string, {
      compatible: boolean
      dimensions: Array<{ name: string; compatibility: string }>
      metrics: Array<{ name: string; compatibility: string }>
    }>
    incompatibleReports: string[]
  }
  propertyVerifiedHostnames: string[]
  hostnameMatches: boolean
  httpRequests: number
}

function normalizeBrandKeyInput(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function validateTimezone(value: unknown, fallback = 'UTC'): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') throw new WebsiteError('Reporting timezone must be an IANA timezone string.', 'invalid_timezone', 400)
  const zone = value.trim()
  if (!zone || zone.length > 80) throw new WebsiteError('Reporting timezone must be an IANA timezone string.', 'invalid_timezone', 400)
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date())
  } catch {
    throw new WebsiteError('Reporting timezone is not a valid IANA timezone.', 'invalid_timezone', 400)
  }
  return zone
}

function validateCurrency(value: unknown, fallback = 'USD'): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value.trim())) {
    throw new WebsiteError('Reporting currency must be a 3-letter ISO currency code.', 'invalid_currency', 400)
  }
  return value.trim().toUpperCase()
}

function validateName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name.length < 1 || name.length > 120) {
    throw new WebsiteError('Website name must be 1–120 characters.', 'invalid_website_name', 400)
  }
  return name
}

function parseOptionalPropertyId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  try {
    return normalizeGa4PropertyId(value)
  } catch (error) {
    if (error instanceof Ga4SchemaError) throw new WebsiteError(error.message, error.code, 400)
    throw error
  }
}

export function parseAvailableConversionEvents(value: unknown): AvailableConversionEvent[] {
  if (!Array.isArray(value)) return []
  const out: AvailableConversionEvent[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const eventName = typeof record.eventName === 'string' ? record.eventName.trim() : ''
    if (!eventName || seen.has(eventName)) continue
    seen.add(eventName)
    out.push({
      eventName,
      custom: record.custom === true,
      countingMethod: typeof record.countingMethod === 'string' ? record.countingMethod : null,
      defaultValue: record.defaultValue ?? null,
    })
  }
  return out.slice(0, 500)
}

function normalizeConversionInputs(
  raw: unknown,
  availableEvents: AvailableConversionEvent[],
): Array<{ eventName: string; objectiveLabel: string | null; isEnabled: boolean }> | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new WebsiteError('conversionEvents must be an array.', 'invalid_conversion_events', 400)
  }
  if (raw.length > 100) {
    throw new WebsiteError('At most 100 conversion event mappings are allowed per website.', 'too_many_conversion_events', 400)
  }
  const available = new Set(availableEvents.map(event => event.eventName))
  const out: Array<{ eventName: string; objectiveLabel: string | null; isEnabled: boolean }> = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WebsiteError('Each conversion event mapping must be an object.', 'invalid_conversion_events', 400)
    }
    const record = item as Record<string, unknown>
    const eventName = typeof record.eventName === 'string' ? record.eventName.trim() : ''
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(eventName)) {
      throw new WebsiteError('Conversion event name is invalid.', 'invalid_conversion_event_name', 400)
    }
    if (seen.has(eventName)) {
      throw new WebsiteError(`Duplicate conversion event mapping for ${eventName}.`, 'duplicate_conversion_event', 400)
    }
    seen.add(eventName)
    if (available.size === 0) {
      throw new WebsiteError(
        'No GA4 key events are available yet. Validate the GA4 property first so existing key events can be selected read-only.',
        'conversion_event_not_available',
        400,
      )
    }
    if (!available.has(eventName)) {
      throw new WebsiteError(
        `Event "${eventName}" is not an existing GA4 key event for this property; Postify never creates or modifies GA4 key events.`,
        'conversion_event_not_available',
        400,
      )
    }
    const objectiveRaw = record.objectiveLabel
    let objectiveLabel: string | null = null
    if (objectiveRaw !== undefined && objectiveRaw !== null && objectiveRaw !== '') {
      if (typeof objectiveRaw !== 'string') {
        throw new WebsiteError('Objective label must be a string.', 'invalid_objective_label', 400)
      }
      const label = objectiveRaw.trim().toLowerCase()
      if (!/^[a-z0-9][a-z0-9_/-]{0,63}$/.test(label)) {
        throw new WebsiteError('Objective label must be a short lowercase identifier.', 'invalid_objective_label', 400)
      }
      if (!(UTM_OBJECTIVE_LABELS as readonly string[]).includes(label) && !label.startsWith('other')) {
        // Custom objective labels are allowed; preset labels are suggestions only.
      }
      objectiveLabel = label
    }
    out.push({
      eventName,
      objectiveLabel,
      isEnabled: record.isEnabled === undefined ? true : record.isEnabled !== false,
    })
  }
  return out
}

async function resolveWebsiteBrand(input: {
  ownerId: string
  ownerEmail?: string | null
  brandId?: unknown
  brandKey?: unknown
}): Promise<{ brandId: string | null; brandKey: string; brandName: string }> {
  const brandId = typeof input.brandId === 'string' ? input.brandId.trim() : ''
  const brandKey = normalizeBrandKeyInput(input.brandKey)
  if (!brandId && !brandKey) {
    throw new WebsiteError('Select a brand for the website (Unclassified is not a brand).', 'brand_required', 400)
  }
  const { brands } = await loadBrandGroupsForOwner({
    id: input.ownerId,
    email: input.ownerEmail,
  })
  const group = brands.find(item =>
    (brandId && (item.id === brandId || item.key === brandId)) ||
    (brandKey && item.key === brandKey),
  )
  if (!group) throw new WebsiteError('Brand not found.', 'brand_not_found', 404)
  if (group.source === 'default' || group.key === 'default') {
    throw new WebsiteError('Assign the website to a verified brand; Unclassified is not a business brand.', 'brand_required', 400)
  }
  const persisted = await prisma.brand.findFirst({
    where: { ownerId: input.ownerId, key: group.key },
    select: { id: true, name: true },
  })
  return {
    brandId: persisted?.id ?? (group.source === 'explicit' ? group.id : null),
    brandKey: group.key,
    brandName: persisted?.name ?? group.name,
  }
}

function deriveConnectionStatus(
  website: {
    ga4PropertyId: string | null
    propertyVerifiedAt: Date | null
    permissionBlockers: string[]
    lastErrorAt: Date | null
    lastSuccessfulSyncAt: Date | null
    connectionStatus: string
  },
  auth: Ga4AuthStatus,
): { connectionStatus: WebsiteConnectionStatus; blockers: Array<{ code: string; message: string }> } {
  const blockers: Array<{ code: string; message: string }> = []
  if (!website.ga4PropertyId) {
    blockers.push({ code: 'ga4_property_not_mapped', message: 'No GA4 property is mapped to this website yet.' })
    return { connectionStatus: 'unconfigured', blockers }
  }
  if (!auth.configured) {
    for (const blocker of auth.blockers) blockers.push(blocker)
    return { connectionStatus: 'needs_authorization', blockers }
  }
  if (auth.connectionStatus === 'needs_reconnect') {
    blockers.push({ code: 'ga4_reconnect_required', message: 'Reconnect the GA4 read-only authorization.' })
    return { connectionStatus: 'needs_authorization', blockers }
  }
  if (!website.propertyVerifiedAt) {
    if (website.permissionBlockers.includes('property_hostname_mismatch')) {
      blockers.push({
        code: 'property_hostname_mismatch',
        message: 'The GA4 property web stream hostname does not match this website canonical hostname. Fix the website hostname or select the correct property.',
      })
    }
    blockers.push({ code: 'ga4_property_not_validated', message: 'Validate the GA4 property identity before syncing.' })
    return { connectionStatus: 'needs_validation', blockers }
  }
  if (website.permissionBlockers.includes('property_hostname_mismatch')) {
    blockers.push({
      code: 'property_hostname_mismatch',
      message: 'The GA4 property web stream hostname does not match this website canonical hostname. Fix the website hostname or select the correct property.',
    })
    return { connectionStatus: 'needs_hostname_confirmation', blockers }
  }
  if (website.permissionBlockers.includes('property_no_web_stream_hostname')) {
    blockers.push({
      code: 'property_no_web_stream_hostname',
      message: 'The GA4 property has no web data stream with a hostname to verify identity.',
    })
    return { connectionStatus: 'needs_hostname_confirmation', blockers }
  }
  if (website.permissionBlockers.some(code => code.startsWith('incompatible_report:'))) {
    for (const code of website.permissionBlockers) {
      if (code.startsWith('incompatible_report:')) {
        blockers.push({
          code,
          message: `GA4 reports a metric/dimension compatibility failure for ${code.slice('incompatible_report:'.length)}.`,
        })
      }
    }
    return { connectionStatus: 'needs_validation', blockers }
  }
  if (website.lastErrorAt && (!website.lastSuccessfulSyncAt || website.lastErrorAt > website.lastSuccessfulSyncAt)) {
    blockers.push({
      code: website.connectionStatus === 'error' ? 'ga4_sync_error' : 'ga4_sync_error',
      message: 'The latest GA4 synchronization attempt failed; review diagnostics and retry.',
    })
    return { connectionStatus: 'error', blockers }
  }
  for (const code of website.permissionBlockers) {
    if (code === 'property_hostname_mismatch') continue
    blockers.push({ code, message: `GA4 configuration blocker: ${code}` })
  }
  return { connectionStatus: 'connected', blockers }
}

export interface WebsitePublicRecord {
  id: string
  ownerId: string
  brandId: string | null
  brandKey: string
  brandName: string
  name: string
  domain: string
  canonicalHostname: string
  ga4PropertyId: string | null
  ga4PropertyName: string | null
  ga4AccountName: string | null
  ga4DataStreams: unknown
  reportingTimezone: string
  reportingCurrency: string
  connectionStatus: WebsiteConnectionStatus
  availableConversionEvents: AvailableConversionEvent[]
  availableConversionEventsSyncedAt: string | null
  conversionEvents: WebsiteConversionMapping[]
  permissionBlockers: Array<{ code: string; message: string }>
  propertyVerifiedAt: string | null
  propertyVerifiedHostnames: string[]
  lastAttemptAt: string | null
  lastSuccessfulSyncAt: string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  lastErrorAt: string | null
  isActive: boolean
  createdAt: string
  updatedAt: string
  syncState: {
    enabled: boolean
    syncFrequencyMinutes: number
    lastAttemptAt: string | null
    lastSuccessAt: string | null
    lastErrorCode: string | null
    lastErrorMessage: string | null
    backfillStatus: string
    backfillWindowStart: string | null
    backfillWindowEnd: string | null
    backfillCompletedAt: string | null
  } | null
  ga4Compatibility: unknown
}

function iso(value: Date | null | undefined): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null
}

export function mapWebsitePublicRecord(
  website: Awaited<ReturnType<typeof loadWebsiteRowsForOwner>>[number],
  brandName: string,
  auth: Ga4AuthStatus,
): WebsitePublicRecord {
  const status = deriveConnectionStatus(website, auth)
  return {
    id: website.id,
    ownerId: website.ownerId,
    brandId: website.brandId,
    brandKey: website.brandKey,
    brandName,
    name: website.name,
    domain: website.domain,
    canonicalHostname: website.canonicalHostname,
    ga4PropertyId: website.ga4PropertyId,
    ga4PropertyName: website.ga4PropertyName,
    ga4AccountName: website.ga4AccountName,
    ga4DataStreams: website.ga4DataStreams,
    reportingTimezone: website.reportingTimezone,
    reportingCurrency: website.reportingCurrency,
    connectionStatus: status.connectionStatus,
    availableConversionEvents: parseAvailableConversionEvents(website.availableConversionEvents),
    availableConversionEventsSyncedAt: iso(website.availableConversionEventsSyncedAt),
    conversionEvents: website.conversionEvents.map(event => ({
      eventName: event.eventName,
      objectiveLabel: event.objectiveLabel,
      isEnabled: event.isEnabled,
    })),
    permissionBlockers: status.blockers,
    propertyVerifiedAt: iso(website.propertyVerifiedAt),
    propertyVerifiedHostnames: website.propertyVerifiedHostnames,
    lastAttemptAt: iso(website.lastAttemptAt),
    lastSuccessfulSyncAt: iso(website.lastSuccessfulSyncAt),
    lastErrorCode: website.lastErrorCode,
    lastErrorMessage: website.lastErrorMessage,
    lastErrorAt: iso(website.lastErrorAt),
    isActive: website.isActive,
    createdAt: website.createdAt.toISOString(),
    updatedAt: website.updatedAt.toISOString(),
    syncState: website.ga4SyncState ? {
      enabled: website.ga4SyncState.enabled,
      syncFrequencyMinutes: website.ga4SyncState.syncFrequencyMinutes,
      lastAttemptAt: iso(website.ga4SyncState.lastAttemptAt),
      lastSuccessAt: iso(website.ga4SyncState.lastSuccessAt),
      lastErrorCode: website.ga4SyncState.lastErrorCode,
      lastErrorMessage: website.ga4SyncState.lastErrorMessage,
      backfillStatus: website.ga4SyncState.backfillStatus,
      backfillWindowStart: iso(website.ga4SyncState.backfillWindowStart),
      backfillWindowEnd: iso(website.ga4SyncState.backfillWindowEnd),
      backfillCompletedAt: iso(website.ga4SyncState.backfillCompletedAt),
    } : null,
    ga4Compatibility: website.ga4Compatibility,
  }
}

async function loadWebsiteRowsForOwner(ownerId: string) {
  return prisma.website.findMany({
    where: { ownerId },
    include: {
      conversionEvents: { orderBy: [{ eventName: 'asc' }] },
      ga4SyncState: true,
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  })
}

export async function listWebsitesForOwner(
  owner: { id: string; email?: string | null },
  env: Env = process.env,
): Promise<{
  websites: WebsitePublicRecord[]
  auth: Ga4AuthStatus
  summary: {
    total: number
    connected: number
    needsAuthorization: number
    needsValidation: number
    unconfigured: number
    error: number
    propertyMapped: number
  }
}> {
  const [rows, auth, groups] = await Promise.all([
    loadWebsiteRowsForOwner(owner.id),
    getGa4AuthStatus(owner.id, env),
    loadBrandGroupsForOwner({ id: owner.id, email: owner.email }, env),
  ])
  const brandNameByKey = new Map<string, string>()
  for (const group of groups.brands) brandNameByKey.set(group.key, group.name)
  for (const brand of await prisma.brand.findMany({
    where: { ownerId: owner.id },
    select: { key: true, name: true },
  })) {
    brandNameByKey.set(brand.key, brand.name)
  }
  const websites = rows.map(row => mapWebsitePublicRecord(
    row,
    brandNameByKey.get(row.brandKey) ?? row.brandKey,
    auth,
  ))
  return {
    websites,
    auth,
    summary: {
      total: websites.length,
      connected: websites.filter(site => site.connectionStatus === 'connected').length,
      needsAuthorization: websites.filter(site => site.connectionStatus === 'needs_authorization').length,
      needsValidation: websites.filter(site => site.connectionStatus === 'needs_validation' || site.connectionStatus === 'needs_hostname_confirmation').length,
      unconfigured: websites.filter(site => site.connectionStatus === 'unconfigured').length,
      error: websites.filter(site => site.connectionStatus === 'error').length,
      propertyMapped: websites.filter(site => Boolean(site.ga4PropertyId)).length,
    },
  }
}

export async function getWebsiteForOwner(
  owner: { id: string; email?: string | null },
  websiteId: string,
  env: Env = process.env,
): Promise<WebsitePublicRecord | null> {
  const website = await prisma.website.findFirst({
    where: { id: websiteId, ownerId: owner.id },
    include: { conversionEvents: true, ga4SyncState: true },
  })
  if (!website) return null
  const [auth, groups] = await Promise.all([
    getGa4AuthStatus(owner.id, env),
    loadBrandGroupsForOwner({ id: owner.id, email: owner.email }, env),
  ])
  const brandName = groups.brands.find(group => group.key === website.brandKey)?.name ?? website.brandKey
  return mapWebsitePublicRecord(website, brandName, auth)
}

export async function createWebsiteForOwner(input: {
  owner: { id: string; email?: string | null }
  brandId?: unknown
  brandKey?: unknown
  name?: unknown
  domain?: unknown
  canonicalHostname?: unknown
  ga4PropertyId?: unknown
  reportingTimezone?: unknown
  reportingCurrency?: unknown
  conversionEvents?: unknown
  env?: Env
}): Promise<WebsitePublicRecord> {
  const name = validateName(input.name)
  let canonicalHostname: string
  let domain: string
  try {
    if (input.canonicalHostname !== undefined && input.canonicalHostname !== null && input.canonicalHostname !== '') {
      canonicalHostname = normalizeHostname(input.canonicalHostname)
    } else {
      canonicalHostname = normalizeHostname(input.domain)
    }
    domain = input.domain !== undefined && input.domain !== null && input.domain !== ''
      ? normalizeDomain(input.domain)
      : normalizeDomain(canonicalHostname)
  } catch (error) {
    if (error instanceof Ga4SchemaError) throw new WebsiteError(error.message, error.code, 400)
    throw error
  }
  const hostMatchesDomain = canonicalHostname === domain || canonicalHostname.endsWith(`.${domain}`)
  if (!hostMatchesDomain) {
    throw new WebsiteError('Canonical hostname must belong to the configured domain.', 'hostname_domain_mismatch', 400)
  }
  const brand = await resolveWebsiteBrand({
    ownerId: input.owner.id,
    ownerEmail: input.owner.email,
    brandId: input.brandId,
    brandKey: input.brandKey,
  })
  const propertyId = parseOptionalPropertyId(input.ga4PropertyId)
  const reportingTimezone = validateTimezone(input.reportingTimezone)
  const reportingCurrency = validateCurrency(input.reportingCurrency)

  if (propertyId) {
    const duplicate = await prisma.website.findFirst({
      where: { ownerId: input.owner.id, ga4PropertyId: propertyId },
      select: { id: true, name: true },
    })
    if (duplicate) {
      throw new WebsiteError(
        `GA4 property ${propertyId} is already mapped to website "${duplicate.name}". Each property may be mapped once to prevent double counting.`,
        'duplicate_ga4_property',
        409,
      )
    }
  }
  const duplicateHost = await prisma.website.findFirst({
    where: { ownerId: input.owner.id, canonicalHostname },
    select: { id: true, name: true },
  })
  if (duplicateHost) {
    throw new WebsiteError(
      `A website with canonical hostname ${canonicalHostname} already exists ("${duplicateHost.name}").`,
      'duplicate_canonical_hostname',
      409,
    )
  }

  // Conversion mappings can only be configured after validation discovers real
  // GA4 key events; a brand-new record therefore rejects mappings unless the
  // caller performs validation first.
  const conversionInputs = normalizeConversionInputs(input.conversionEvents, [])
  if (conversionInputs !== undefined && conversionInputs.length > 0) {
    throw new WebsiteError(
      'Validate the GA4 property and save it before selecting conversion events.',
      'conversion_event_not_available',
      400,
    )
  }

  let created
  try {
    created = await prisma.website.create({
      data: {
        ownerId: input.owner.id,
        brandId: brand.brandId,
        brandKey: brand.brandKey,
        name,
        domain,
        canonicalHostname,
        ga4PropertyId: propertyId,
        reportingTimezone,
        reportingCurrency,
        connectionStatus: propertyId ? 'needs_validation' : 'unconfigured',
      },
      include: { conversionEvents: true, ga4SyncState: true },
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new WebsiteError('A website with this hostname or GA4 property already exists.', 'duplicate_website', 409)
    }
    throw error
  }
  const auth = await getGa4AuthStatus(input.owner.id, input.env ?? process.env)
  return mapWebsitePublicRecord(created, brand.brandName, auth)
}

export async function updateWebsiteForOwner(input: {
  owner: { id: string; email?: string | null }
  websiteId: string
  brandId?: unknown
  brandKey?: unknown
  name?: unknown
  domain?: unknown
  canonicalHostname?: unknown
  ga4PropertyId?: unknown
  reportingTimezone?: unknown
  reportingCurrency?: unknown
  conversionEvents?: unknown
  isActive?: unknown
  env?: Env
}): Promise<WebsitePublicRecord> {
  const existing = await prisma.website.findFirst({
    where: { id: input.websiteId, ownerId: input.owner.id },
    include: { conversionEvents: true, ga4SyncState: true },
  })
  if (!existing) throw new WebsiteError('Website not found.', 'website_not_found', 404)
  const data: Record<string, unknown> = {}

  let brandName = existing.brandKey
  if (input.brandId !== undefined || input.brandKey !== undefined) {
    const brand = await resolveWebsiteBrand({
      ownerId: input.owner.id,
      ownerEmail: input.owner.email,
      brandId: input.brandId,
      brandKey: input.brandKey,
    })
    data.brandId = brand.brandId
    data.brandKey = brand.brandKey
    brandName = brand.brandName
  } else {
    const groups = await loadBrandGroupsForOwner({ id: input.owner.id, email: input.owner.email })
    brandName = groups.brands.find(group => group.key === existing.brandKey)?.name ?? existing.brandKey
  }
  if (input.name !== undefined) data.name = validateName(input.name)
  let canonicalHostname = existing.canonicalHostname
  let domain = existing.domain
  if (input.domain !== undefined || input.canonicalHostname !== undefined) {
    try {
      if (input.canonicalHostname !== undefined && input.canonicalHostname !== null && input.canonicalHostname !== '') {
        canonicalHostname = normalizeHostname(input.canonicalHostname)
      } else if (input.domain !== undefined) {
        canonicalHostname = normalizeHostname(input.domain)
      }
      domain = input.domain !== undefined && input.domain !== null && input.domain !== ''
        ? normalizeDomain(input.domain)
        : normalizeDomain(canonicalHostname)
    } catch (error) {
      if (error instanceof Ga4SchemaError) throw new WebsiteError(error.message, error.code, 400)
      throw error
    }
    if (!(canonicalHostname === domain || canonicalHostname.endsWith(`.${domain}`))) {
      throw new WebsiteError('Canonical hostname must belong to the configured domain.', 'hostname_domain_mismatch', 400)
    }
    if (canonicalHostname !== existing.canonicalHostname) {
      const duplicate = await prisma.website.findFirst({
        where: { ownerId: input.owner.id, canonicalHostname, id: { not: existing.id } },
        select: { id: true },
      })
      if (duplicate) throw new WebsiteError('Another website already uses this canonical hostname.', 'duplicate_canonical_hostname', 409)
      data.canonicalHostname = canonicalHostname
    }
    if (domain !== existing.domain) data.domain = domain
    // Hostname changed: property identity must be re-validated unless it matches verified streams.
    const stillMatches = existing.propertyVerifiedHostnames.some(host => hostnameMatchesWebsite(host, canonicalHostname, domain))
    if (!stillMatches) {
      data.propertyVerifiedAt = null
      data.connectionStatus = existing.ga4PropertyId ? 'needs_validation' : 'unconfigured'
      const blockers = existing.permissionBlockers.filter(code => code !== 'property_hostname_mismatch')
      if (existing.ga4PropertyId) blockers.push('property_hostname_mismatch')
      data.permissionBlockers = blockers
    } else if (existing.permissionBlockers.includes('property_hostname_mismatch')) {
      data.permissionBlockers = existing.permissionBlockers.filter(code => code !== 'property_hostname_mismatch')
    }
  }
  if (input.ga4PropertyId !== undefined) {
    const propertyId = parseOptionalPropertyId(input.ga4PropertyId)
    if (propertyId !== existing.ga4PropertyId) {
      if (propertyId) {
        const duplicate = await prisma.website.findFirst({
          where: { ownerId: input.owner.id, ga4PropertyId: propertyId, id: { not: existing.id } },
          select: { id: true, name: true },
        })
        if (duplicate) {
          throw new WebsiteError(
            `GA4 property ${propertyId} is already mapped to website "${duplicate.name}". Each property may be mapped once to prevent double counting.`,
            'duplicate_ga4_property',
            409,
          )
        }
      }
      data.ga4PropertyId = propertyId
      data.ga4PropertyName = null
      data.ga4AccountName = null
      data.ga4DataStreams = null
      data.availableConversionEvents = Prisma.DbNull
      data.availableConversionEventsSyncedAt = null
      data.ga4Compatibility = Prisma.DbNull
      data.ga4CompatibilityCheckedAt = null
      data.propertyVerifiedAt = null
      data.propertyVerifiedHostnames = []
      data.permissionBlockers = []
      data.connectionStatus = propertyId ? 'needs_validation' : 'unconfigured'
    }
  }
  if (input.reportingTimezone !== undefined) data.reportingTimezone = validateTimezone(input.reportingTimezone, existing.reportingTimezone)
  if (input.reportingCurrency !== undefined) data.reportingCurrency = validateCurrency(input.reportingCurrency, existing.reportingCurrency)
  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') throw new WebsiteError('isActive must be a boolean.', 'invalid_is_active', 400)
    data.isActive = input.isActive
  }

  const availableEvents = parseAvailableConversionEvents(existing.availableConversionEvents)
  const conversionInputs = normalizeConversionInputs(input.conversionEvents, availableEvents)
  if (conversionInputs !== undefined && (data.ga4PropertyId !== undefined ? data.ga4PropertyId : existing.ga4PropertyId) === null) {
    throw new WebsiteError('Map and validate a GA4 property before selecting conversion events.', 'conversion_event_not_available', 400)
  }

  const updated = await prisma.$transaction(async tx => {
    if (conversionInputs !== undefined) {
      await tx.websiteConversionEvent.deleteMany({ where: { websiteId: existing.id } })
      if (conversionInputs.length > 0) {
        await tx.websiteConversionEvent.createMany({
          data: conversionInputs.map(item => ({
            websiteId: existing.id,
            eventName: item.eventName,
            objectiveLabel: item.objectiveLabel,
            isEnabled: item.isEnabled,
          })),
        })
      }
    }
    return tx.website.update({
      where: { id: existing.id },
      data: data as Prisma.WebsiteUpdateInput,
      include: { conversionEvents: { orderBy: [{ eventName: 'asc' }] }, ga4SyncState: true },
    })
  })
  const auth = await getGa4AuthStatus(input.owner.id, input.env ?? process.env)
  return mapWebsitePublicRecord(updated, brandName, auth)
}

export async function deleteWebsiteForOwner(input: {
  owner: { id: string; email?: string | null }
  websiteId: string
}): Promise<void> {
  const existing = await prisma.website.findFirst({
    where: { id: input.websiteId, ownerId: input.owner.id },
    select: { id: true },
  })
  if (!existing) throw new WebsiteError('Website not found.', 'website_not_found', 404)
  await prisma.website.delete({ where: { id: existing.id } })
}

export async function validateGa4PropertyAccess(
  ownerId: string,
  propertyIdInput: unknown,
  env: Env = process.env,
  options: Parameters<typeof getGa4Property>[3] = {},
): Promise<Ga4PropertyValidation> {
  let propertyId: string
  try {
    propertyId = normalizeGa4PropertyId(propertyIdInput)
  } catch (error) {
    if (error instanceof Ga4SchemaError) throw new WebsiteError(error.message, error.code, 400)
    throw error
  }
  try {
    const propertyResult = await getGa4Property(ownerId, propertyId, env, options)
    const [streamsResult, keyEventsResult] = await Promise.all([
      listGa4DataStreams(ownerId, propertyId, env, options),
      listGa4KeyEvents(ownerId, propertyId, env, options),
    ])
    const reportCompatibilities: Ga4PropertyValidation['compatibility']['reports'] = {}
    const incompatibleReports: string[] = []
    let compatibilityHttpRequests = 0
    for (const def of Object.values(GA4_REPORT_DEFINITIONS)) {
      const dimensions = def.dimensions as string[]
      const metrics = def.metrics.map(key => GA4_METRIC_DEFINITIONS[key].apiMetric)
      try {
        const compatibility = await checkGa4Compatibility(ownerId, propertyId, dimensions, metrics, env, options)
        compatibilityHttpRequests += compatibility.httpRequests
        reportCompatibilities[def.reportType] = {
          compatible: compatibility.compatible,
          dimensions: compatibility.dimensions,
          metrics: compatibility.metrics,
        }
        if (!compatibility.compatible) incompatibleReports.push(def.reportType)
      } catch (error) {
        if (error instanceof Ga4Error && (error.code === 'ga4_rate_limited' || error.code === 'ga4_unavailable' || error.code === 'ga4_network_error')) {
          throw error
        }
        // Compatibility check failure for a single report type is recorded as
        // a diagnostic; required property identity calls already succeeded.
        reportCompatibilities[def.reportType] = {
          compatible: false,
          dimensions: [],
          metrics: [],
        }
        incompatibleReports.push(def.reportType)
      }
    }
    const hostnames = streamsResult.streams
      .map(stream => stream.hostname ?? extractHostnameFromStreamUri(stream.defaultUri))
      .filter((host): host is string => Boolean(host))
    return {
      propertyId,
      propertyName: propertyResult.property.displayName,
      accountName: propertyResult.property.accountName,
      reportingTimezone: propertyResult.property.timeZone,
      reportingCurrency: propertyResult.property.currencyCode,
      streams: streamsResult.streams,
      keyEvents: keyEventsResult.keyEvents.map(event => ({
        eventName: event.eventName,
        custom: event.custom,
        countingMethod: event.countingMethod,
        defaultValue: event.defaultValue,
      })),
      compatibility: {
        checkedAt: new Date().toISOString(),
        reports: reportCompatibilities,
        incompatibleReports,
      },
      propertyVerifiedHostnames: hostnames,
      hostnameMatches: false,
      httpRequests: propertyResult.httpRequests + streamsResult.httpRequests + keyEventsResult.httpRequests + compatibilityHttpRequests,
    }
  } catch (error) {
    if (error instanceof Ga4Error) {
      throw new WebsiteError(error.message, error.code, error.status >= 400 && error.status < 500 ? 400 : 502)
    }
    throw error
  }
}

export async function applyGa4PropertyValidationToWebsite(input: {
  ownerId: string
  websiteId: string
  validation: Ga4PropertyValidation
  env?: Env
}): Promise<WebsitePublicRecord> {
  const website = await prisma.website.findFirst({
    where: { id: input.websiteId, ownerId: input.ownerId },
    select: { id: true, canonicalHostname: true, domain: true, brandKey: true },
  })
  if (!website) throw new WebsiteError('Website not found.', 'website_not_found', 404)
  const validation = input.validation
  const hostnameMatches = validation.propertyVerifiedHostnames.some(host =>
    hostnameMatchesWebsite(host, website.canonicalHostname, website.domain),
  )
  const blockers: string[] = []
  if (validation.propertyVerifiedHostnames.length === 0) blockers.push('property_no_web_stream_hostname')
  if (!hostnameMatches) blockers.push('property_hostname_mismatch')
  for (const report of validation.compatibility.incompatibleReports) blockers.push(`incompatible_report:${report}`)
  const updated = await prisma.website.update({
    where: { id: website.id },
    data: {
      ga4PropertyId: validation.propertyId,
      ga4PropertyName: validation.propertyName,
      ga4AccountName: validation.accountName,
      ga4DataStreams: validation.streams as unknown as Prisma.InputJsonValue,
      reportingTimezone: validation.reportingTimezone,
      reportingCurrency: validation.reportingCurrency,
      availableConversionEvents: validation.keyEvents as unknown as Prisma.InputJsonValue,
      availableConversionEventsSyncedAt: new Date(),
      ga4Compatibility: validation.compatibility as unknown as Prisma.InputJsonValue,
      ga4CompatibilityCheckedAt: new Date(validation.compatibility.checkedAt),
      propertyVerifiedAt: new Date(),
      propertyVerifiedHostnames: validation.propertyVerifiedHostnames,
      permissionBlockers: blockers,
      connectionStatus: hostnameMatches && validation.compatibility.incompatibleReports.length === 0
        ? 'connected'
        : hostnameMatches ? 'needs_validation' : 'needs_hostname_confirmation',
      lastErrorCode: null,
      lastErrorMessage: null,
      lastErrorAt: null,
    },
    include: { conversionEvents: { orderBy: [{ eventName: 'asc' }] }, ga4SyncState: true },
  })
  const auth = await getGa4AuthStatus(input.ownerId, input.env ?? process.env)
  const groups = await loadBrandGroupsForOwner({ id: input.ownerId })
  const brandName = groups.brands.find(group => group.key === updated.brandKey)?.name ?? updated.brandKey
  return mapWebsitePublicRecord(updated, brandName, auth)
}

export function websiteBrandMatch(
  website: { brandId: string | null; brandKey: string },
  selectedBrand: { id: string; key: string; source: string } | null,
): boolean {
  if (!selectedBrand) return true
  if (website.brandId && website.brandId === selectedBrand.id) return true
  return website.brandKey === selectedBrand.key
}
