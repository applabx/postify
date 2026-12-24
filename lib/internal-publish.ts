import { createHash, createHmac } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { constantTimeEquals, extractBearer } from './cron-auth'
import { prisma } from './prisma'
import { publishPost } from './publisher'
import { createPostIdempotent } from './post-idempotency'
import { isTargetUncertain } from './publishing-outcome'
import { externalPostUrl } from './external-link'
import { getOwnedInstagramPermalink } from './instagram-permalink'
import { validateMediaUrl, validateMediaUrlDns } from './media-url'
import { detectImageMime, MAX_IMAGE_UPLOAD_BYTES } from './image-upload'
import { MediaUploadError, storeMediaUpload } from './cloudinary-upload'
import { validateServerDestinationContent } from './platform-validation'
import { getManagedImageSize } from './managed-media'
import { mediaConfiguration, platformConfiguration } from './platform-config'
import { safeError } from './safe-error'
import { openClawSubmissionKey } from './openclaw-managed'

/**
 * Internal machine publishing API for OpenClaw-managed jobs.
 *
 * OpenClaw remains the approval authority. Every request must carry:
 * - a service bearer token (`POSTIFY_INTERNAL_SERVICE_SECRET`), and
 * - an HMAC-signed, time-limited approval envelope (`POSTIFY_INTERNAL_ENVELOPE_SECRET`)
 *   bound to the exact brand, article, platform, destination account, caption
 *   revision/hash, media hash, approval id and execution id.
 *
 * The endpoint never schedules through Bull and never retries. It creates the
 * Post directly in PUBLISHING, calls publishPost synchronously, and records a
 * durable row in InternalPublishExecution keyed by executionId and
 * (approvalId, platform, destinationAccountId) for replay protection.
 */

export const INTERNAL_PUBLISH_PLATFORMS = ['facebook', 'instagram', 'threads', 'telegram', 'linkedin', 'bluesky', 'tumblr', 'pinterest'] as const
export type InternalPublishPlatform = (typeof INTERNAL_PUBLISH_PLATFORMS)[number]

export const INTERNAL_ENVELOPE_VERSION = 1
export const INTERNAL_ENVELOPE_MAX_TTL_MS = 15 * 60 * 1000
export const INTERNAL_ENVELOPE_CLOCK_SKEW_MS = 60 * 1000

const HEX64 = /^[a-f0-9]{64}$/
const APPROVAL_ID = /^ap_[a-f0-9]{16,64}$/
const EXECUTION_ID = /^exec_[a-f0-9]{16,64}$/
const BRAND_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/

type Env = Record<string, string | undefined>

const IsoTimestamp = z.string().min(20).max(40).refine(value => Number.isFinite(Date.parse(value)), {
  message: 'invalid timestamp',
})

export const InternalEnvelopeSchema = z.object({
  v: z.literal(INTERNAL_ENVELOPE_VERSION),
  approvalId: z.string().regex(APPROVAL_ID),
  executionId: z.string().regex(EXECUTION_ID),
  brandId: z.string().regex(BRAND_ID),
  articleId: z.string().min(1).max(128),
  articleUrl: z.string().url().max(2048).nullable(),
  // Standalone campaign content does not require a blog article URL.
  contentType: z.enum(['article', 'campaign']).optional(),
  campaignId: z.string().regex(/^[a-z0-9][a-z0-9_-]{2,63}$/).optional(),
  platform: z.enum(INTERNAL_PUBLISH_PLATFORMS),
  // OpenClaw registry account id/url (supplementary binding).
  accountId: z.string().min(1).max(128),
  accountUrl: z.string().url().max(2048),
  // Postify destination: SocialAccount.id and the provider's own account id.
  destinationAccountId: z.string().min(1).max(128),
  providerAccountId: z.string().min(1).max(256),
  captionRevision: z.number().int().min(1).max(100000),
  captionHash: z.string().regex(HEX64),
  caption: z.string().min(1).max(10000),
  mediaUrl: z.string().url().max(2048).nullable(),
  mediaHash: z.string().regex(HEX64).nullable(),
  issuedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
}).strict().refine(value => (value.mediaUrl === null) === (value.mediaHash === null), {
  message: 'mediaUrl and mediaHash must both be present or both be null',
})

export type InternalEnvelope = z.infer<typeof InternalEnvelopeSchema>

const ConfigAccountSchema = z.object({
  postifyAccountId: z.string().min(1).max(128),
  providerAccountId: z.string().min(1).max(256),
  accountUrl: z.string().url().max(2048).optional(),
  openclawAccountId: z.string().min(1).max(128).optional(),
}).strict()

const BrandConfigSchema = z.object({
  ownerEmail: z.string().email().max(320),
  platforms: z.array(z.enum(INTERNAL_PUBLISH_PLATFORMS)).min(1).max(16),
  accounts: z.array(ConfigAccountSchema).max(100).default([]),
  articleHosts: z.array(z.string().min(1).max(253)).min(1).max(100),
  mediaHosts: z.array(z.string().min(1).max(253)).min(1).max(100),
}).strict()

export type InternalBrandConfig = {
  ownerEmail: string
  platforms: InternalPublishPlatform[]
  accounts: Array<{
    postifyAccountId: string
    providerAccountId: string
    accountUrl?: string
    openclawAccountId?: string
  }>
  articleHosts: string[]
  mediaHosts: string[]
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
}

function hostAllowed(hostname: string, hosts: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`))
}

export type LoadBrandsResult =
  | { ok: true; brands: Record<string, InternalBrandConfig> }
  | { ok: false; error: string }

export function loadInternalBrands(env: Env): LoadBrandsResult {
  const raw = env.POSTIFY_INTERNAL_BRANDS?.trim()
  if (!raw) return { ok: false, error: 'internal_brands_not_configured' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'internal_brands_invalid_json' }
  }
  const result = z.record(z.string().regex(BRAND_ID), BrandConfigSchema).safeParse(parsed)
  if (!result.success) return { ok: false, error: 'internal_brands_invalid' }

  const brands: Record<string, InternalBrandConfig> = {}
  for (const [brandId, cfg] of Object.entries(result.data)) {
    const articleHosts = [...new Set(cfg.articleHosts.map(normalizeHost))]
    const mediaHosts = [...new Set(cfg.mediaHosts.map(normalizeHost))]
    if (articleHosts.some(host => !HOST.test(host) || host.includes('*')) ||
      mediaHosts.some(host => !HOST.test(host) || host.includes('*'))) {
      return { ok: false, error: 'internal_brands_invalid_host' }
    }
    const seen = new Set<string>()
    for (const account of cfg.accounts) {
      const key = `${account.postifyAccountId}\u0000${account.providerAccountId}`
      if (seen.has(key)) return { ok: false, error: 'internal_brands_duplicate_account' }
      seen.add(key)
    }
    brands[brandId] = {
      ownerEmail: cfg.ownerEmail,
      platforms: [...new Set(cfg.platforms)],
      accounts: cfg.accounts,
      articleHosts,
      mediaHosts,
    }
  }
  return { ok: true, brands }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value)
    if (encoded === undefined) throw new Error('Value is not JSON-serializable')
    return encoded
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function captionHash(caption: string): string {
  return sha256Hex(caption)
}

/**
 * Mirrors OpenClaw's `_media_hash(image_url) = sha256("url:" + image_url)`.
 * The hash binds the approved source media URL before Postify copies it into
 * its own Cloudinary namespace.
 */
export function mediaUrlHash(mediaUrl: string): string {
  return sha256Hex(`url:${mediaUrl}`)
}

export function signInternalEnvelope(payload: InternalEnvelope, secret: string): string {
  const body = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${signature}`
}

export type VerifiedEnvelope =
  | { ok: true; payload: InternalEnvelope; requestHash: string }
  | { ok: false; status: number; error: string }

function isHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

export function verifyInternalEnvelope(token: string, secret: string, nowMs: number): VerifiedEnvelope {
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, status: 400, error: 'envelope_malformed' }
  }
  const [body, signature] = parts
  if (!/^[A-Za-z0-9_-]{1,16384}$/.test(body) || !/^[A-Za-z0-9_-]{1,128}$/.test(signature)) {
    return { ok: false, status: 400, error: 'envelope_malformed' }
  }
  const expected = createHmac('sha256', secret).update(body).digest('base64url')
  if (!constantTimeEquals(expected, signature)) {
    return { ok: false, status: 401, error: 'envelope_signature_invalid' }
  }

  let decoded: string
  try {
    decoded = Buffer.from(body, 'base64url').toString('utf8')
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== body) {
      return { ok: false, status: 400, error: 'envelope_malformed' }
    }
  } catch {
    return { ok: false, status: 400, error: 'envelope_malformed' }
  }

  let raw: unknown
  try {
    raw = JSON.parse(decoded)
  } catch {
    return { ok: false, status: 400, error: 'envelope_malformed' }
  }
  const parsed = InternalEnvelopeSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, status: 400, error: 'envelope_invalid' }
  const payload = parsed.data

  if (payload.captionHash !== captionHash(payload.caption)) {
    return { ok: false, status: 400, error: 'caption_hash_mismatch' }
  }
  const isCampaign = payload.contentType === 'campaign'
  if (isCampaign) {
    if (!payload.campaignId || payload.articleUrl !== null) {
      return { ok: false, status: 400, error: 'envelope_campaign_invalid' }
    }
  } else {
    if (!payload.articleUrl || !isHttpsUrl(payload.articleUrl)) {
      return { ok: false, status: 400, error: 'envelope_url_invalid' }
    }
    if (payload.campaignId) return { ok: false, status: 400, error: 'envelope_campaign_invalid' }
    if (!payload.caption.includes(payload.articleUrl)) {
      return { ok: false, status: 422, error: 'article_url_not_in_caption' }
    }
  }
  if (!isHttpsUrl(payload.accountUrl)) {
    return { ok: false, status: 400, error: 'envelope_url_invalid' }
  }
  if (payload.mediaUrl !== null) {
    if (mediaUrlHash(payload.mediaUrl) !== payload.mediaHash) {
      return { ok: false, status: 400, error: 'media_hash_mismatch' }
    }
    const mediaError = validateMediaUrl(payload.mediaUrl)
    if (mediaError) return { ok: false, status: 400, error: 'media_url_invalid' }
  }

  const issued = Date.parse(payload.issuedAt)
  const expires = Date.parse(payload.expiresAt)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued ||
    expires - issued > INTERNAL_ENVELOPE_MAX_TTL_MS) {
    return { ok: false, status: 400, error: 'envelope_ttl_invalid' }
  }
  if (issued > nowMs + INTERNAL_ENVELOPE_CLOCK_SKEW_MS) {
    return { ok: false, status: 400, error: 'envelope_issued_in_future' }
  }
  if (nowMs >= expires) {
    return { ok: false, status: 410, error: 'envelope_expired' }
  }
  return { ok: true, payload, requestHash: sha256Hex(canonicalJson(payload)) }
}

// ---------------------------------------------------------------------------
// Storage and dependency boundaries
// ---------------------------------------------------------------------------

export type InternalExecutionRow = {
  id: string
  executionId: string
  approvalId: string
  brandId: string
  articleId: string
  articleUrl: string
  platform: string
  destinationAccountId: string
  providerAccountId: string
  ownerId: string
  captionRevision: number
  captionHash: string
  mediaHash: string | null
  mediaUrl: string | null
  requestHash: string
  status: string
  postId: string | null
  providerPostId: string | null
  providerUrl: string | null
  providerStatus: string | null
  errorMessage: string | null
}

export interface InternalExecutionStore {
  findByExecutionId(executionId: string): Promise<InternalExecutionRow | null>
  findByApproval(approvalId: string, platform: string, destinationAccountId: string): Promise<InternalExecutionRow | null>
  create(data: {
    executionId: string
    approvalId: string
    brandId: string
    articleId: string
    articleUrl: string
    platform: string
    destinationAccountId: string
    providerAccountId: string
    ownerId: string
    captionRevision: number
    captionHash: string
    mediaHash: string | null
    mediaUrl: string | null
    requestHash: string
    status: string
  }): Promise<InternalExecutionRow>
  update(id: string, data: Partial<Pick<InternalExecutionRow,
    'status' | 'postId' | 'providerPostId' | 'providerUrl' | 'providerStatus' | 'errorMessage'>>): Promise<InternalExecutionRow>
}

export type InternalAccountRow = {
  id: string
  userId?: string
  platform: string
  accountType: string
  externalId: string
  name: string
  handle: string | null
  isActive: boolean
  tokenExpiry: Date | null
}

export type InternalSanitizedAccountRow = InternalAccountRow & { userId: string }

export type InternalTargetRow = {
  id: string
  status: string
  externalPostId: string | null
  externalUrl: string | null
  externalStatus: string | null
  errorMessage: string | null
  dispatchAttemptId: string | null
  attemptStartedAt: Date | string | null
  publishedAt: Date | string | null
  socialAccount?: { handle: string | null } | null
}

export type InternalPostSubmission = {
  userId: string
  submissionKey: string
  text: string
  mediaUrls: string[]
  mediaTypes: string[]
  status: 'PUBLISHING'
  scheduledAt: null
  targets: Array<{ socialAccountId: string; content: null }>
}

export type InternalPublishDeps = {
  env?: Env
  now?: () => number
  db?: InternalExecutionStore
  findOwnerByEmail?: (email: string) => Promise<{ id: string } | null>
  findAccountById?: (id: string) => Promise<InternalAccountRow | null>
  ingestMedia?: (input: { mediaUrl: string; ownerId: string; env: Env }) => Promise<{ mediaUrls: string[]; mediaTypes: string[] }>
  createPost?: (input: InternalPostSubmission) => Promise<{ post: { id: string } }>
  publishPost?: (postId: string) => Promise<{ status: string }>
  findTarget?: (postId: string, socialAccountId: string) => Promise<InternalTargetRow | null>
  getInstagramPermalink?: (ownerId: string, postId: string, targetId: string) => Promise<string | null>
  platformConfigured?: (platform: string) => boolean
  mediaConfigured?: () => boolean
  logError?: (message: string, error: unknown) => void
}

export type InternalAccountsDeps = {
  env?: Env
  now?: () => number
  findOwnerByEmail?: (email: string) => Promise<{ id: string } | null>
  listAccountsForOwner?: (userId: string) => Promise<InternalAccountRow[]>
  platformConfigured?: (platform: string) => boolean
  mediaConfigured?: () => boolean
}

export type InternalApiResponse = { status: number; body: Record<string, unknown> }

class InternalPublishError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string) {
    super(message ?? code)
  }
}

function defaultExecutionStore(): InternalExecutionStore {
  return {
    findByExecutionId: (executionId) =>
      prisma.internalPublishExecution.findUnique({ where: { executionId } }),
    findByApproval: (approvalId, platform, destinationAccountId) =>
      prisma.internalPublishExecution.findUnique({
        where: {
          approvalId_platform_destinationAccountId: {
            approvalId,
            platform: platform as never,
            destinationAccountId,
          },
        },
      }),
    create: (data) =>
      prisma.internalPublishExecution.create({ data: { ...data, platform: data.platform as never } }),
    update: (id, data) =>
      prisma.internalPublishExecution.update({ where: { id }, data }),
  }
}

function defaultFindOwnerByEmail(email: string): Promise<{ id: string } | null> {
  return prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  })
}

function defaultFindAccountById(id: string): Promise<InternalAccountRow | null> {
  return prisma.socialAccount.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      platform: true,
      accountType: true,
      externalId: true,
      name: true,
      handle: true,
      isActive: true,
      tokenExpiry: true,
    },
  })
}

function defaultListAccountsForOwner(userId: string): Promise<InternalAccountRow[]> {
  return prisma.socialAccount.findMany({
    where: { userId },
    orderBy: [{ platform: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      platform: true,
      accountType: true,
      externalId: true,
      name: true,
      handle: true,
      isActive: true,
      tokenExpiry: true,
    },
  })
}

function defaultFindTarget(postId: string, socialAccountId: string): Promise<InternalTargetRow | null> {
  return prisma.postTarget.findFirst({
    where: { postId, socialAccountId },
    select: {
      id: true,
      status: true,
      externalPostId: true,
      externalUrl: true,
      externalStatus: true,
      errorMessage: true,
      dispatchAttemptId: true,
      attemptStartedAt: true,
      publishedAt: true,
      socialAccount: { select: { handle: true } },
    },
  })
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

function response(status: number, body: Record<string, unknown>): InternalApiResponse {
  return { status, body }
}

function failure(status: number, error: string, extra: Record<string, unknown> = {}): InternalApiResponse {
  return response(status, { ok: false, error, ...extra })
}

function preDispatchFailure(status: number, error: string, extra: Record<string, unknown> = {}): InternalApiResponse {
  return response(status, { ok: false, error, definitive: true, ...extra })
}

function authorizeService(authorization: string | null | undefined, env: Env): InternalApiResponse | null {
  const expected = env.POSTIFY_INTERNAL_SERVICE_SECRET?.trim()
  if (!expected) return failure(503, 'internal_publish_not_configured', { definitive: true })
  const bearer = extractBearer(authorization)
  if (!bearer || !constantTimeEquals(bearer, expected)) return failure(401, 'unauthorized')
  return null
}

function platformIsConfigured(platform: string): boolean {
  return platformConfiguration()[platform.toUpperCase()]?.configured === true
}

/**
 * Downloads the source image, verifies its magic bytes and stores it in the
 * Postify owner's managed Cloudinary namespace. Only images are accepted here;
 * video production remains deferred.
 */
async function defaultIngestMedia(input: { mediaUrl: string; ownerId: string; env: Env }): Promise<{ mediaUrls: string[]; mediaTypes: string[] }> {
  const dnsError = await validateMediaUrlDns(input.mediaUrl)
  if (dnsError) throw new InternalPublishError(422, 'media_url_rejected')

  let res: Response
  try {
    res = await fetch(input.mediaUrl, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'image/jpeg,image/png,image/webp,image/gif' },
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new InternalPublishError(422, 'media_download_failed')
  }
  if (!res.ok) throw new InternalPublishError(422, 'media_download_failed')

  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_IMAGE_UPLOAD_BYTES) {
    throw new InternalPublishError(413, 'media_too_large')
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await res.arrayBuffer())
  } catch {
    throw new InternalPublishError(422, 'media_download_failed')
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new InternalPublishError(413, 'media_too_large')
  }
  const mimeType = detectImageMime(bytes)
  if (!mimeType) throw new InternalPublishError(422, 'media_unsupported')
  // Guarantee the body is an image (JPEG/PNG/GIF/WebP) and nothing else.
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
    throw new InternalPublishError(422, 'media_unsupported')
  }

  const cloudName = input.env.CLOUDINARY_CLOUD_NAME?.trim()
  const apiKey = input.env.CLOUDINARY_API_KEY?.trim()
  const apiSecret = input.env.CLOUDINARY_API_SECRET?.trim()
  if (!cloudName || !apiKey || !apiSecret) {
    throw new InternalPublishError(503, 'media_not_configured')
  }
  try {
    const imageBytes = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(imageBytes).set(bytes)
    const file = new File([imageBytes], 'openclaw-media', { type: mimeType })
    const stored = await storeMediaUpload({
      file,
      ownerId: input.ownerId,
      cloudName,
      apiKey,
      apiSecret,
    })
    return { mediaUrls: [stored.url], mediaTypes: ['image'] }
  } catch (error) {
    if (error instanceof MediaUploadError) {
      throw new InternalPublishError(error.status >= 500 ? 503 : error.status, 'media_upload_failed')
    }
    throw new InternalPublishError(503, 'media_upload_failed')
  }
}

function responseFromExisting(row: InternalExecutionRow, requestHash: string): InternalApiResponse {
  if (row.requestHash !== requestHash) {
    return preDispatchFailure(409, 'execution_id_conflict')
  }
  const base = {
    executionId: row.executionId,
    postId: row.postId,
    platform: row.platform.toLowerCase(),
    destinationAccountId: row.destinationAccountId,
    providerAccountId: row.providerAccountId,
    duplicate: true,
  }
  if (row.status === 'PUBLISHED') {
    return response(200, {
      ok: true,
      status: 'published',
      definitive: true,
      ...base,
      providerPostId: row.providerPostId,
      providerUrl: row.providerUrl,
      providerStatus: row.providerStatus,
    })
  }
  if (row.status === 'FAILED') {
    return preDispatchFailure(422, 'provider_rejected', {
      status: 'failed',
      ...base,
      detail: row.errorMessage,
    })
  }
  // DISPATCHING or UNCERTAIN: never dispatch again from a replay.
  return response(202, {
    ok: true,
    status: 'uncertain',
    definitive: false,
    ...base,
    error: 'provider_outcome_uncertain',
  })
}

function sanitizeMessage(error: unknown, maxLen = 400): string {
  const text = error instanceof Error ? error.message : String(error ?? 'unknown')
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

// ---------------------------------------------------------------------------
// Publish handler
// ---------------------------------------------------------------------------

export async function handleInternalPublish(
  rawBody: unknown,
  authorization: string | null | undefined,
  overrides: InternalPublishDeps = {},
): Promise<InternalApiResponse> {
  const env = overrides.env ?? process.env
  const nowMs = (overrides.now ?? Date.now)()
  const logError = overrides.logError ?? ((message: string, error: unknown) => {
    console.error(`${message}: ${safeError(error)}`)
  })

  const authFailure = authorizeService(authorization, env)
  if (authFailure) return authFailure

  const envelopeSecret = env.POSTIFY_INTERNAL_ENVELOPE_SECRET?.trim()
  if (!envelopeSecret) return preDispatchFailure(503, 'internal_envelope_not_configured')

  const bodySchema = z.object({ envelope: z.string().min(32).max(16384) }).strict()
  const bodyResult = bodySchema.safeParse(rawBody)
  if (!bodyResult.success) return preDispatchFailure(400, 'invalid_request')

  const verified = verifyInternalEnvelope(bodyResult.data.envelope, envelopeSecret, nowMs)
  if (!verified.ok) {
    return verified.status === 401 || verified.status === 410
      ? failure(verified.status, verified.error)
      : preDispatchFailure(verified.status, verified.error)
  }
  const payload = verified.payload
  const platform = payload.platform.toUpperCase()

  const brandsResult = loadInternalBrands(env)
  if (!brandsResult.ok) return preDispatchFailure(503, brandsResult.error)
  const brand = brandsResult.brands[payload.brandId]
  if (!brand) return preDispatchFailure(403, 'brand_not_authorized')

  if (!brand.platforms.includes(payload.platform)) {
    return preDispatchFailure(403, 'platform_not_authorized')
  }
  const allowedAccount = brand.accounts.find(account =>
    account.postifyAccountId === payload.destinationAccountId &&
    account.providerAccountId === payload.providerAccountId,
  )
  if (!allowedAccount) return preDispatchFailure(403, 'destination_not_authorized')
  if (allowedAccount.openclawAccountId && allowedAccount.openclawAccountId !== payload.accountId) {
    return preDispatchFailure(403, 'destination_mismatch')
  }
  if (allowedAccount.accountUrl && allowedAccount.accountUrl !== payload.accountUrl) {
    return preDispatchFailure(403, 'destination_mismatch')
  }

  const isCampaign = payload.contentType === 'campaign'
  if (isCampaign) {
    if (!payload.campaignId || payload.articleUrl !== null) return preDispatchFailure(400, 'envelope_campaign_invalid')
  } else {
    const articleUrl = payload.articleUrl ? isHttpsUrl(payload.articleUrl) : null
    if (!articleUrl || !hostAllowed(articleUrl.hostname, brand.articleHosts)) {
      return preDispatchFailure(403, 'article_url_not_authorized')
    }
  }
  if (payload.mediaUrl) {
    const mediaUrl = isHttpsUrl(payload.mediaUrl)
    if (!mediaUrl || !hostAllowed(mediaUrl.hostname, brand.mediaHosts)) {
      return preDispatchFailure(403, 'media_url_not_authorized')
    }
  }

  const deps: Required<Pick<InternalPublishDeps,
    'findOwnerByEmail' | 'findAccountById' | 'ingestMedia' | 'createPost' | 'publishPost' |
    'findTarget' | 'getInstagramPermalink' | 'platformConfigured' | 'mediaConfigured'>> & {
      db: InternalExecutionStore
    } = {
    db: overrides.db ?? defaultExecutionStore(),
    findOwnerByEmail: overrides.findOwnerByEmail ?? defaultFindOwnerByEmail,
    findAccountById: overrides.findAccountById ?? defaultFindAccountById,
    ingestMedia: overrides.ingestMedia ?? defaultIngestMedia,
    createPost: overrides.createPost ?? (input => createPostIdempotent(input)),
    publishPost: overrides.publishPost ?? (postId => publishPost(postId)),
    findTarget: overrides.findTarget ?? defaultFindTarget,
    getInstagramPermalink: overrides.getInstagramPermalink ?? getOwnedInstagramPermalink,
    platformConfigured: overrides.platformConfigured ?? platformIsConfigured,
    mediaConfigured: overrides.mediaConfigured ?? (() => mediaConfiguration().cloudinaryConfigured),
  }

  try {
    const owner = await deps.findOwnerByEmail(brand.ownerEmail)
    if (!owner) return preDispatchFailure(403, 'owner_not_found')

    const account = await deps.findAccountById(payload.destinationAccountId)
    if (!account || account.userId !== owner.id || !account.isActive ||
      account.platform.toUpperCase() !== platform || account.externalId !== payload.providerAccountId) {
      return preDispatchFailure(403, 'destination_mismatch')
    }

    // Replay checks happen before any media work or provider dispatch.
    const requestHash = verified.requestHash
    const existing = await deps.db.findByExecutionId(payload.executionId)
    if (existing) return responseFromExisting(existing, requestHash)
    const existingApproval = await deps.db.findByApproval(payload.approvalId, platform, payload.destinationAccountId)
    if (existingApproval) return preDispatchFailure(409, 'approval_already_used')

    if (!deps.platformConfigured(platform)) return preDispatchFailure(503, 'platform_not_configured')
    if (payload.mediaUrl && !deps.mediaConfigured()) return preDispatchFailure(503, 'media_not_configured')

    let media: { mediaUrls: string[]; mediaTypes: string[] }
    if (payload.mediaUrl) {
      try {
        media = await deps.ingestMedia({ mediaUrl: payload.mediaUrl, ownerId: owner.id, env })
      } catch (error) {
        if (error instanceof InternalPublishError) {
          const status = error.status >= 500 ? 503 : error.status
          return preDispatchFailure(status, error.code)
        }
        logError('internal_publish_media_failed', error)
        return preDispatchFailure(503, 'media_preparation_failed')
      }
    } else {
      media = { mediaUrls: [], mediaTypes: [] }
    }

    const contentError = validateServerDestinationContent({
      platform,
      accountType: account.accountType,
      text: payload.caption,
      mediaUrls: media.mediaUrls,
      mediaTypes: media.mediaTypes,
      mediaSizesBytes: media.mediaUrls.map(getManagedImageSize),
    })
    if (contentError) {
      return preDispatchFailure(422, 'content_rejected', { detail: contentError })
    }

    let execution: InternalExecutionRow
    try {
      execution = await deps.db.create({
        executionId: payload.executionId,
        approvalId: payload.approvalId,
        brandId: payload.brandId,
        articleId: payload.articleId,
        articleUrl: payload.articleUrl ?? `campaign:${payload.campaignId}`,
        platform,
        destinationAccountId: payload.destinationAccountId,
        providerAccountId: payload.providerAccountId,
        ownerId: owner.id,
        captionRevision: payload.captionRevision,
        captionHash: payload.captionHash,
        mediaHash: payload.mediaHash,
        mediaUrl: payload.mediaUrl,
        requestHash,
        status: 'DISPATCHING',
      })
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await deps.db.findByExecutionId(payload.executionId)
        if (raced) return responseFromExisting(raced, requestHash)
        return preDispatchFailure(409, 'approval_already_used')
      }
      logError('internal_publish_execution_create_failed', error)
      return preDispatchFailure(503, 'execution_store_unavailable')
    }

    let postId: string
    try {
      const created = await deps.createPost({
        userId: owner.id,
        submissionKey: openClawSubmissionKey(payload.executionId),
        text: payload.caption,
        mediaUrls: media.mediaUrls,
        mediaTypes: media.mediaTypes,
        status: 'PUBLISHING',
        scheduledAt: null,
        targets: [{ socialAccountId: payload.destinationAccountId, content: null }],
      })
      postId = created.post.id
    } catch (error) {
      logError('internal_publish_post_create_failed', error)
      await deps.db.update(execution.id, { status: 'FAILED', errorMessage: 'post_create_failed' }).catch(() => null)
      return preDispatchFailure(422, 'post_create_failed', { executionId: payload.executionId })
    }
    await deps.db.update(execution.id, { postId })

    let target: InternalTargetRow | null = null
    let dispatchError: unknown = null
    try {
      await deps.publishPost(postId)
      target = await deps.findTarget(postId, payload.destinationAccountId)
    } catch (error) {
      dispatchError = error
    }

    const base = {
      executionId: payload.executionId,
      postId,
      platform: payload.platform,
      destinationAccountId: payload.destinationAccountId,
      providerAccountId: payload.providerAccountId,
    }

    if (dispatchError || !target) {
      const message = sanitizeMessage(dispatchError ?? 'target_missing')
      logError('internal_publish_dispatch_failed', dispatchError ?? new Error(message))
      await deps.db.update(execution.id, {
        status: 'UNCERTAIN',
        errorMessage: `publication outcome unknown: ${message}`.slice(0, 500),
      }).catch(() => null)
      return response(202, {
        ok: true,
        status: 'uncertain',
        definitive: false,
        ...base,
        error: 'provider_outcome_uncertain',
      })
    }

    if (target.status === 'SUCCESS' && target.externalPostId) {
      let providerUrl = target.externalUrl ||
        externalPostUrl(platform, target.externalPostId, target.socialAccount?.handle ?? account.handle) ||
        null
      if (!providerUrl && platform === 'INSTAGRAM') {
        try {
          providerUrl = await deps.getInstagramPermalink(owner.id, postId, target.id)
        } catch {
          providerUrl = null
        }
      }
      const providerStatus = target.externalStatus || 'published'
      const publishedAt = target.publishedAt
        ? new Date(target.publishedAt).toISOString()
        : new Date(nowMs).toISOString()
      await deps.db.update(execution.id, {
        status: 'PUBLISHED',
        postId,
        providerPostId: target.externalPostId,
        providerUrl,
        providerStatus,
        errorMessage: null,
      })
      return response(201, {
        ok: true,
        status: 'published',
        definitive: true,
        ...base,
        providerPostId: target.externalPostId,
        providerUrl,
        providerStatus,
        publishedAt,
      })
    }

    if (target.status === 'FAILED') {
      const uncertain = isTargetUncertain({
        status: target.status,
        errorMessage: target.errorMessage,
        dispatchAttemptId: target.dispatchAttemptId,
        attemptStartedAt: target.attemptStartedAt,
        externalPostId: target.externalPostId,
      })
      if (uncertain) {
        const message = sanitizeMessage(target.errorMessage || 'provider outcome unknown', 500)
        await deps.db.update(execution.id, { status: 'UNCERTAIN', postId, errorMessage: message })
        return response(202, {
          ok: true,
          status: 'uncertain',
          definitive: false,
          ...base,
          error: 'provider_outcome_uncertain',
        })
      }
      const message = sanitizeMessage(target.errorMessage || 'provider rejected the publication', 500)
      await deps.db.update(execution.id, { status: 'FAILED', postId, errorMessage: message })
      return preDispatchFailure(422, 'provider_rejected', {
        status: 'failed',
        ...base,
        detail: message,
      })
    }

    await deps.db.update(execution.id, {
      status: 'UNCERTAIN',
      postId,
      errorMessage: `unexpected_target_status:${target.status}`,
    })
    return response(202, {
      ok: true,
      status: 'uncertain',
      definitive: false,
      ...base,
      error: 'provider_outcome_uncertain',
    })
  } catch (error) {
    logError('internal_publish_unexpected_error', error)
    return response(500, { ok: false, error: 'internal_error', definitive: false })
  }
}

// ---------------------------------------------------------------------------
// Read-only account discovery / readiness handler
// ---------------------------------------------------------------------------

export async function handleInternalAccounts(
  authorization: string | null | undefined,
  overrides: InternalAccountsDeps = {},
): Promise<InternalApiResponse> {
  const env = overrides.env ?? process.env
  const nowMs = (overrides.now ?? Date.now)()
  const authFailure = authorizeService(authorization, env)
  if (authFailure) return authFailure

  const brandsResult = loadInternalBrands(env)
  if (!brandsResult.ok) return failure(503, brandsResult.error, { definitive: true })

  const findOwnerByEmail = overrides.findOwnerByEmail ?? defaultFindOwnerByEmail
  const listAccountsForOwner = overrides.listAccountsForOwner ?? defaultListAccountsForOwner
  const platformConfigured = overrides.platformConfigured ?? platformIsConfigured
  const mediaConfigured = overrides.mediaConfigured ?? (() => mediaConfiguration().cloudinaryConfigured)

  const brands = []
  for (const [brandId, cfg] of Object.entries(brandsResult.brands)) {
    const owner = await findOwnerByEmail(cfg.ownerEmail)
    const accounts = owner ? await listAccountsForOwner(owner.id) : []
    brands.push({
      brandId,
      ownerEmail: cfg.ownerEmail,
      ownerFound: Boolean(owner),
      platforms: cfg.platforms,
      articleHosts: cfg.articleHosts,
      accounts: accounts.map(account => ({
        postifyAccountId: account.id,
        platform: account.platform.toLowerCase(),
        accountType: account.accountType,
        name: account.name,
        handle: account.handle,
        externalId: account.externalId,
        isActive: account.isActive,
        tokenExpired: account.tokenExpiry ? new Date(account.tokenExpiry).getTime() <= nowMs : false,
        allowlisted: cfg.accounts.some(entry =>
          entry.postifyAccountId === account.id && entry.providerAccountId === account.externalId,
        ),
        providerConfigured: platformConfigured(account.platform),
      })),
    })
  }

  return response(200, {
    ok: true,
    mediaConfigured: mediaConfigured(),
    supportedPlatforms: [...INTERNAL_PUBLISH_PLATFORMS],
    brands,
  })
}
