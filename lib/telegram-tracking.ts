import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { prisma } from './prisma'
import { decryptSecret } from './secrets'
import { constantTimeEquals, extractBearer } from './cron-auth'
import { loadInternalBrands, type InternalApiResponse } from './internal-publish'
import { safeError } from './safe-error'
import {
  getTelegramBot,
  getTelegramWebhookInfo,
  setTelegramWebhook,
  isTelegramBotToken,
  TelegramApiError,
  type TelegramBotApiMessage,
  type TelegramWebhookInfo,
} from './oauth/telegram'
import type { HistoryItem, ProviderHistoryResult } from './internal-history'

/**
 * Prospective Telegram channel publication tracking using official Bot API
 * channel_post / edited_channel_post webhook updates.
 *
 * Telegram's Bot API has no historical channel-post endpoint. Once a bot
 * webhook is registered, Telegram delivers every new channel post (and edit)
 * in channels where the bot is an administrator, including posts made by the
 * owner, human team and other authorised tools. Postify persists every update
 * receipt, materialises the latest post state, exposes the items through the
 * existing internal history contract and reports coverage reliability based
 * on webhook health, update-id continuity and an explicit pre-tracking
 * baseline confirmation.
 */

type Env = Record<string, string | undefined>

export const TELEGRAM_TRACKING_ALLOWED_UPDATES = ['channel_post', 'edited_channel_post'] as const
export const TELEGRAM_WEBHOOK_PATH = '/api/oauth/telegram/webhook'
export const TELEGRAM_HISTORY_PAGE_SIZE = 500
export const TELEGRAM_HISTORY_DEFAULT_MAX_PAGES = 20
export const TELEGRAM_HISTORY_MAX_ITEMS = 10_000
export const TELEGRAM_MISSING_UPDATE_GRACE_MS = 2 * 60 * 1000

export type NormalizedTelegramMessage = {
  providerChatId: string | null
  providerMessageId: string | null
  postedAt: Date | null
  editedAt: Date | null
  caption: string | null
  linkUrls: string[]
  mediaIds: string[]
  mediaType: string | null
  mediaGroupId: string | null
  authorSignature: string | null
  isServiceMessage: boolean
}

export type ParsedTelegramUpdate = {
  updateId: bigint
  updateType: 'channel_post' | 'edited_channel_post' | 'other'
  message: unknown | null
}

export type TelegramHealthEvaluation = {
  urlMatches: boolean
  allowedUpdatesComplete: boolean
  pendingUpdateCount: number
  lastErrorDate: Date | null
  lastErrorMessage: string | null
  lastSynchronizationErrorDate: Date | null
  maxConnections: number | null
  deliveryErrorSinceActivation: boolean
  synchronizationErrorSinceActivation: boolean
  missingReceiptCount: number
  missedUpdatesPendingGrace: boolean
  issues: string[]
  reliable: boolean
  healthStatus: 'ok' | 'degraded'
}

export type TelegramHistoryOptions = {
  maxPages?: number
  stopAtId?: string
  startOffset?: number
}

type TrackingAccountRow = {
  id: string
  userId?: string
  platform?: string
  accountType?: string
  externalId: string
  name: string
  handle: string | null
  isActive?: boolean
  tokenExpiry?: Date | null
  accessToken?: string
  refreshToken?: string | null
}

export type TelegramHistoryInput = {
  account: TrackingAccountRow
  botToken: string
  providerAccountId: string
  options?: TelegramHistoryOptions
  env?: Env
  now?: () => number
}

type BotTrackerState = {
  id: string
  providerBotId: string
  webhookUrl: string
  allowedUpdates: string[]
  firstUpdateId: bigint | null
  lastUpdateId: bigint | null
  lastUpdateReceivedAt: Date | null
}

type ChannelTrackingWithBot = {
  id: string
  botTrackerId: string
  socialAccountId: string
  providerChatId: string
  providerUsername: string | null
  trackingStartedAt: Date
  baselineComplete: boolean
  baselineConfirmedAt: Date | null
  baselineConfirmedBy: string | null
  baselineNote: string | null
  lastUpdateId: bigint | null
  lastPostAt: Date | null
  lastPostReceivedAt: Date | null
  botTracker: BotTrackerState
}

type TelegramBotApiOverrides = {
  getBot?: typeof getTelegramBot
  getWebhookInfo?: typeof getTelegramWebhookInfo
  setWebhook?: typeof setTelegramWebhook
}

type TrackingDeps = TelegramBotApiOverrides & {
  env?: Env
  now?: () => number
  findOwnerByEmail?: (email: string) => Promise<{ id: string } | null>
  findAccountById?: (id: string) => Promise<TrackingAccountRow | null>
}

export function telegramWebhookSecretHash(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

export function generateTelegramWebhookSecret(): string {
  return randomBytes(24).toString('hex')
}

/**
 * Public HTTPS URL Telegram should deliver this bot's updates to. Uses
 * TELEGRAM_WEBHOOK_URL when explicitly set, otherwise the application's
 * public origin (same origin used for OAuth redirects).
 */
export function resolveTelegramWebhookUrl(env: Env = process.env): string {
  const explicit = env.TELEGRAM_WEBHOOK_URL?.trim()
  const base = explicit || env.APP_REDIRECT_BASE?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || env.NEXTAUTH_URL?.trim()
  if (!base) throw new Error('public_app_url_not_configured')
  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    throw new Error('public_app_url_invalid')
  }
  if (parsed.protocol !== 'https:') throw new Error('public_app_url_not_https')
  if (explicit) return `${explicit.replace(/\/+$/, '')}`
  return `${parsed.origin}${TELEGRAM_WEBHOOK_PATH}`
}

export function unixSecondsToDate(value: unknown): Date | null {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  const date = new Date(seconds * 1000)
  return Number.isNaN(date.getTime()) ? null : date
}

export function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function pushHttpUrl(target: Set<string>, value: unknown): void {
  if (typeof value !== 'string') return
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 2048) return
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
    if (parsed.username || parsed.password) return
    if (target.size < 50) target.add(trimmed)
  } catch {
    // ignore malformed URL
  }
}

export function extractHttpUrlsFromText(text: string | null | undefined): string[] {
  if (!text) return []
  const found = new Set<string>()
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const candidate = match[0].replace(/[.,;:!?]+$/g, '')
    pushHttpUrl(found, candidate)
  }
  return [...found]
}

function collectMessageLinks(message: TelegramBotApiMessage, caption: string | null): string[] {
  const urls = new Set<string>()
  for (const entity of [...(Array.isArray(message.entities) ? message.entities : []), ...(Array.isArray(message.caption_entities) ? message.caption_entities : [])]) {
    if (entity && typeof entity === 'object') pushHttpUrl(urls, (entity as { url?: unknown }).url)
  }
  pushHttpUrl(urls, message.link_preview_options?.url)
  for (const url of extractHttpUrlsFromText(caption)) pushHttpUrl(urls, url)
  return [...urls]
}

function mediaFromMessage(message: TelegramBotApiMessage): { mediaIds: string[]; mediaType: string | null } {
  const fileId = (value: unknown): string | null => {
    if (!value || typeof value !== 'object') return null
    const id = (value as { file_id?: unknown }).file_id
    return typeof id === 'string' && id.trim() ? id.trim() : null
  }
  const photos = Array.isArray(message.photo) ? message.photo : []
  for (let i = photos.length - 1; i >= 0; i--) {
    const id = fileId(photos[i])
    if (id) return { mediaIds: [id], mediaType: 'photo' }
  }
  const livePhotos = Array.isArray(message.live_photo?.photo) ? message.live_photo!.photo! : []
  for (let i = livePhotos.length - 1; i >= 0; i--) {
    const id = fileId(livePhotos[i])
    if (id) return { mediaIds: [id], mediaType: 'live_photo' }
  }
  const paidItems = Array.isArray(message.paid_media?.paid_media) ? message.paid_media!.paid_media! : []
  for (const item of paidItems) {
    const id = fileId(item?.video) || fileId(item?.photo)
    if (id) return { mediaIds: [id], mediaType: 'paid_media' }
  }
  const single: Array<[string, unknown]> = [
    ['video', message.video],
    ['animation', message.animation],
    ['document', message.document],
    ['audio', message.audio],
    ['voice', message.voice],
    ['video_note', message.video_note],
    ['sticker', message.sticker],
  ]
  for (const [kind, value] of single) {
    const id = fileId(value)
    if (id) return { mediaIds: [id], mediaType: kind }
  }
  return { mediaIds: [], mediaType: null }
}

export function normalizeTelegramMessage(raw: unknown): NormalizedTelegramMessage {
  const message = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as TelegramBotApiMessage : {}
  const chatIdRaw = message.chat?.id
  const providerChatId = typeof chatIdRaw === 'number' || typeof chatIdRaw === 'string' ? String(chatIdRaw) : null
  const msgIdRaw = message.message_id
  const msgIdNum = typeof msgIdRaw === 'number' ? msgIdRaw : typeof msgIdRaw === 'string' && /^\d+$/.test(msgIdRaw) ? Number(msgIdRaw) : NaN
  const providerMessageId = Number.isFinite(msgIdNum) && msgIdNum > 0 ? String(Math.trunc(msgIdNum)) : null
  const text = typeof message.text === 'string' && message.text.length > 0 ? message.text : null
  const caption = text ?? (typeof message.caption === 'string' && message.caption.length > 0 ? message.caption : null)
  const { mediaIds, mediaType } = mediaFromMessage(message)
  const linkUrls = collectMessageLinks(message, caption)
  const mediaGroupId = typeof message.media_group_id === 'string' && message.media_group_id ? message.media_group_id : null
  const authorSignature = typeof message.author_signature === 'string' && message.author_signature ? message.author_signature : null
  return {
    providerChatId,
    providerMessageId,
    postedAt: unixSecondsToDate(message.date),
    editedAt: unixSecondsToDate(message.edit_date),
    caption,
    linkUrls,
    mediaIds,
    mediaType,
    mediaGroupId,
    authorSignature,
    isServiceMessage: !caption && mediaIds.length === 0,
  }
}

export function parseTelegramUpdate(raw: unknown): ParsedTelegramUpdate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const updateIdRaw = record.update_id
  if (typeof updateIdRaw !== 'number' || !Number.isInteger(updateIdRaw) || updateIdRaw < 0) return null
  if (record.channel_post && typeof record.channel_post === 'object' && !Array.isArray(record.channel_post)) {
    return { updateId: BigInt(updateIdRaw), updateType: 'channel_post', message: record.channel_post }
  }
  if (record.edited_channel_post && typeof record.edited_channel_post === 'object' && !Array.isArray(record.edited_channel_post)) {
    return { updateId: BigInt(updateIdRaw), updateType: 'edited_channel_post', message: record.edited_channel_post }
  }
  return { updateId: BigInt(updateIdRaw), updateType: 'other', message: null }
}

export function evaluateTelegramTrackingHealth(params: {
  trackingStartedAt: Date | null
  baselineComplete: boolean
  expectedWebhookUrl: string | null
  allowedUpdates: readonly string[]
  info: TelegramWebhookInfo
  firstUpdateId: bigint | null
  lastUpdateId: bigint | null
  receiptRangeCount: number
  lastUpdateReceivedAt: Date | null
  nowMs: number
  graceMs?: number
}): TelegramHealthEvaluation {
  const graceMs = params.graceMs ?? TELEGRAM_MISSING_UPDATE_GRACE_MS
  const infoUrl = typeof params.info.url === 'string' ? params.info.url : ''
  const urlMatches = Boolean(params.expectedWebhookUrl && infoUrl === params.expectedWebhookUrl)
  const infoAllowed = Array.isArray(params.info.allowed_updates) ? params.info.allowed_updates : null
  // Telegram returns no allowed_updates when the webhook uses the default set,
  // which includes channel_post and edited_channel_post.
  const allowedUpdatesComplete = infoAllowed === null
    ? true
    : params.allowedUpdates.every(update => infoAllowed.includes(update))
  const pendingUpdateCount = Number.isInteger(params.info.pending_update_count) && (params.info.pending_update_count ?? 0) > 0
    ? Number(params.info.pending_update_count)
    : 0
  const lastErrorDate = unixSecondsToDate(params.info.last_error_date)
  const lastErrorMessage = typeof params.info.last_error_message === 'string' ? params.info.last_error_message.slice(0, 500) : null
  const lastSynchronizationErrorDate = unixSecondsToDate(params.info.last_synchronization_error_date)
  const maxConnections = Number.isInteger(params.info.max_connections) ? Number(params.info.max_connections) : null
  const activationMs = params.trackingStartedAt?.getTime() ?? null
  const deliveryErrorSinceActivation = Boolean(lastErrorDate && activationMs !== null && lastErrorDate.getTime() >= activationMs)
  const synchronizationErrorSinceActivation = Boolean(
    lastSynchronizationErrorDate && activationMs !== null && lastSynchronizationErrorDate.getTime() >= activationMs,
  )

  let missingReceiptCount = 0
  if (params.firstUpdateId !== null && params.lastUpdateId !== null && params.lastUpdateId >= params.firstUpdateId) {
    const expected = Number(params.lastUpdateId - params.firstUpdateId + BigInt(1))
    if (Number.isFinite(expected) && expected > 0 && expected <= 10_000_000) {
      missingReceiptCount = Math.max(0, expected - Math.max(0, params.receiptRangeCount))
    }
  }
  const lastReceivedMs = params.lastUpdateReceivedAt?.getTime() ?? null
  const missedUpdatesPendingGrace = missingReceiptCount > 0 && lastReceivedMs !== null && params.nowMs - lastReceivedMs <= graceMs
  const missedUpdatesConfirmed = missingReceiptCount > 0 && !missedUpdatesPendingGrace

  const issues: string[] = []
  if (!params.expectedWebhookUrl) issues.push('webhook_url_configuration_invalid')
  else if (!urlMatches) issues.push('webhook_url_mismatch')
  if (!allowedUpdatesComplete) issues.push('webhook_allowed_updates_incomplete')
  if (pendingUpdateCount > 0) issues.push(`webhook_pending_updates:${pendingUpdateCount}`)
  if (deliveryErrorSinceActivation && pendingUpdateCount > 0) issues.push('webhook_delivery_failing')
  if (synchronizationErrorSinceActivation) issues.push('webhook_synchronization_error')
  if (!params.trackingStartedAt) issues.push('prospective_tracking_not_configured')
  if (!params.baselineComplete) issues.push('pre_tracking_baseline_not_confirmed')
  if (missingReceiptCount > 0 && missedUpdatesConfirmed) issues.push(`missed_updates_suspected:${missingReceiptCount}`)

  const reliable = Boolean(
    params.trackingStartedAt && params.baselineComplete && issues.length === 0,
  )
  return {
    urlMatches,
    allowedUpdatesComplete,
    pendingUpdateCount,
    lastErrorDate,
    lastErrorMessage,
    lastSynchronizationErrorDate,
    maxConnections,
    deliveryErrorSinceActivation,
    synchronizationErrorSinceActivation,
    missingReceiptCount,
    missedUpdatesPendingGrace,
    issues,
    reliable,
    healthStatus: reliable ? 'ok' : 'degraded',
  }
}

function sanitizeErrorText(error: unknown, max = 500): string {
  const message = error instanceof Error ? error.message : String(error ?? 'unknown')
  return message.replace(/\s+/g, ' ').trim().slice(0, max)
}

function isPrismaUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002')
}

function telegramMessagePermalink(account: Pick<TrackingAccountRow, 'handle' | 'externalId'>, messageId: string): string | null {
  const handle = (account.handle || '').trim().replace(/^@/, '')
  if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(handle)) return `https://t.me/${handle}/${messageId}`
  if (/^-100\d+$/.test(account.externalId)) return `https://t.me/c/${account.externalId.slice(4)}/${messageId}`
  return null
}

function publicWebhookHealth(
  evaluation: TelegramHealthEvaluation,
  info: TelegramWebhookInfo,
  tracker: {
    firstUpdateId: bigint | null
    lastUpdateId: bigint | null
    lastUpdateReceivedAt: Date | null
  },
  receiptRangeCount: number,
  checkedAt: Date,
): Record<string, unknown> {
  return {
    checkedAt: checkedAt.toISOString(),
    url: typeof info.url === 'string' ? info.url : '',
    urlMatches: evaluation.urlMatches,
    allowedUpdates: Array.isArray(info.allowed_updates) ? info.allowed_updates : null,
    allowedUpdatesComplete: evaluation.allowedUpdatesComplete,
    pendingUpdateCount: evaluation.pendingUpdateCount,
    lastErrorDate: isoOrNull(evaluation.lastErrorDate),
    lastErrorMessage: evaluation.lastErrorMessage,
    lastSynchronizationErrorDate: isoOrNull(evaluation.lastSynchronizationErrorDate),
    maxConnections: evaluation.maxConnections,
    deliveryErrorSinceActivation: evaluation.deliveryErrorSinceActivation,
    synchronizationErrorSinceActivation: evaluation.synchronizationErrorSinceActivation,
    firstUpdateId: tracker.firstUpdateId === null ? null : tracker.firstUpdateId.toString(),
    lastUpdateId: tracker.lastUpdateId === null ? null : tracker.lastUpdateId.toString(),
    lastUpdateReceivedAt: isoOrNull(tracker.lastUpdateReceivedAt),
    receiptRangeCount,
    missingReceiptCount: evaluation.missingReceiptCount,
    missedUpdatesPendingGrace: evaluation.missedUpdatesPendingGrace,
  }
}

async function refreshTelegramHealth(params: {
  subscription: ChannelTrackingWithBot
  botToken: string
  env: Env
  nowMs: number
  getWebhookInfoFn: typeof getTelegramWebhookInfo
}): Promise<{
  evaluation: TelegramHealthEvaluation
  info: TelegramWebhookInfo
  receiptRangeCount: number
  checkedAt: Date
}> {
  const { subscription, botToken, env, nowMs, getWebhookInfoFn } = params
  const checkedAt = new Date(nowMs)
  const tracker = subscription.botTracker
  let expectedUrl: string | null = null
  try {
    expectedUrl = resolveTelegramWebhookUrl(env)
  } catch {
    expectedUrl = null
  }
  let info: TelegramWebhookInfo
  try {
    info = await getWebhookInfoFn(botToken)
  } catch (error) {
    const message = `telegram_webhook_health_failed:${sanitizeErrorText(error)}`.slice(0, 1000)
    await prisma.telegramBotTracker.update({
      where: { id: tracker.id },
      data: { lastHealthCheckAt: checkedAt, healthStatus: 'error', healthError: message },
    }).catch(() => null)
    throw error
  }
  let receiptRangeCount = 0
  if (tracker.firstUpdateId !== null && tracker.lastUpdateId !== null && tracker.lastUpdateId >= tracker.firstUpdateId) {
    receiptRangeCount = await prisma.telegramUpdateReceipt.count({
      where: {
        botTrackerId: tracker.id,
        updateId: { gte: tracker.firstUpdateId, lte: tracker.lastUpdateId },
      },
    })
  }
  const evaluation = evaluateTelegramTrackingHealth({
    trackingStartedAt: subscription.trackingStartedAt,
    baselineComplete: subscription.baselineComplete,
    expectedWebhookUrl: expectedUrl,
    allowedUpdates: TELEGRAM_TRACKING_ALLOWED_UPDATES,
    info,
    firstUpdateId: tracker.firstUpdateId,
    lastUpdateId: tracker.lastUpdateId,
    receiptRangeCount,
    lastUpdateReceivedAt: tracker.lastUpdateReceivedAt,
    nowMs,
  })
  await prisma.telegramBotTracker.update({
    where: { id: tracker.id },
    data: {
      webhookUrlMatches: evaluation.urlMatches,
      allowedUpdatesComplete: evaluation.allowedUpdatesComplete,
      pendingUpdateCount: evaluation.pendingUpdateCount,
      lastErrorDate: evaluation.lastErrorDate,
      lastErrorMessage: evaluation.lastErrorMessage,
      lastSynchronizationErrorDate: evaluation.lastSynchronizationErrorDate,
      maxConnections: evaluation.maxConnections,
      lastHealthCheckAt: checkedAt,
      healthStatus: evaluation.healthStatus,
      healthError: evaluation.issues.length ? evaluation.issues.join(', ').slice(0, 1000) : null,
    },
  })
  return { evaluation, info, receiptRangeCount, checkedAt }
}

/**
 * Fetches the current Telegram publication history for one bound destination:
 * prospective webhook-captured channel posts plus Postify's own successful
 * Telegram publications (covers posts made before webhook activation and
 * protects against provider updates not delivered for a bot's own messages).
 */
export async function fetchTelegramChannelHistory(input: TelegramHistoryInput): Promise<ProviderHistoryResult> {
  const { account, botToken, options = {} } = input
  const env = input.env ?? process.env
  const nowMs = (input.now ?? Date.now)()
  const subscription = await prisma.telegramChannelTracking.findUnique({
    where: { socialAccountId: account.id },
    include: { botTracker: true },
  })

  let evaluation: TelegramHealthEvaluation | null = null
  let info: TelegramWebhookInfo | null = null
  let receiptRangeCount = 0
  let checkedAt = new Date(nowMs)
  if (subscription) {
    const refreshed = await refreshTelegramHealth({
      subscription,
      botToken,
      env,
      nowMs,
      getWebhookInfoFn: getTelegramWebhookInfo,
    })
    evaluation = refreshed.evaluation
    info = refreshed.info
    receiptRangeCount = refreshed.receiptRangeCount
    checkedAt = refreshed.checkedAt
  }

  type Entry = { item: HistoryItem; sortAt: number; msgNum: number; source: 'webhook' | 'postify' }
  const entries = new Map<string, Entry>()
  let prospectivePostCount = 0
  if (subscription) {
    const posts = await prisma.telegramChannelPost.findMany({
      where: { channelTrackingId: subscription.id, isServiceMessage: false },
      orderBy: [{ postedAt: 'desc' }, { latestUpdateId: 'desc' }],
      take: TELEGRAM_HISTORY_MAX_ITEMS,
    })
    prospectivePostCount = posts.length
    for (const post of posts) {
      const msgNum = /^\d+$/.test(post.providerMessageId) ? Number(post.providerMessageId) : 0
      const postedIso = isoOrNull(post.postedAt)
      entries.set(post.providerMessageId, {
        sortAt: postedIso ? Date.parse(postedIso) : 0,
        msgNum,
        source: 'webhook',
        item: {
          providerPublicationId: post.providerMessageId,
          caption: post.caption,
          publishedAt: postedIso,
          url: telegramMessagePermalink(account, post.providerMessageId),
          mediaIds: Array.isArray(post.mediaIds) ? post.mediaIds : [],
          mediaType: post.mediaType ?? ((post.mediaIds?.length ?? 0) > 0 ? 'media' : 'text'),
          ...(post.linkUrls?.length ? { links: post.linkUrls } : {}),
        },
      })
    }
  }

  // Postify's own successful Telegram destinations are authoritative records
  // of publications made through Postify (internal API, scheduler or UI).
  const targets = await prisma.postTarget.findMany({
    where: {
      socialAccountId: account.id,
      status: 'SUCCESS',
      externalPostId: { not: null },
    },
    include: {
      post: {
        select: { text: true, mediaTypes: true, mediaUrls: true, publishedAt: true, createdAt: true },
      },
    },
    take: TELEGRAM_HISTORY_MAX_ITEMS,
  })
  let seededPostifyPublications = 0
  for (const target of targets) {
    const rawId = target.externalPostId === null ? '' : String(target.externalPostId)
    if (!/^\d+$/.test(rawId)) continue
    const existing = entries.get(rawId)
    const caption = (target.content && target.content.trim()) || target.post.text || null
    const publishedIso = isoOrNull(target.publishedAt ?? target.post.publishedAt ?? target.post.createdAt)
    const url = target.externalUrl || telegramMessagePermalink(account, rawId)
    if (existing) {
      // Keep the webhook-captured caption (which reflects later edits) but fill
      // any gaps in metadata from Postify's own record.
      if (!existing.item.caption && caption) existing.item.caption = caption
      if (!existing.item.publishedAt && publishedIso) {
        existing.item.publishedAt = publishedIso
        existing.sortAt = Date.parse(publishedIso)
      }
      if (!existing.item.url && url) existing.item.url = url
      if (!existing.item.mediaType) existing.item.mediaType = target.post.mediaTypes?.[0] ?? 'text'
      continue
    }
    seededPostifyPublications += 1
    const msgNum = Number(rawId)
    entries.set(rawId, {
      sortAt: publishedIso ? Date.parse(publishedIso) : 0,
      msgNum,
      source: 'postify',
      item: {
        providerPublicationId: rawId,
        caption,
        publishedAt: publishedIso,
        url,
        mediaIds: [],
        mediaType: target.post.mediaTypes?.[0] ?? 'text',
      },
    })
  }

  const sorted = [...entries.values()].sort((a, b) => {
    if (b.sortAt !== a.sortAt) return b.sortAt - a.sortAt
    if (b.msgNum !== a.msgNum) return b.msgNum - a.msgNum
    return b.item.providerPublicationId.localeCompare(a.item.providerPublicationId)
  })

  const total = sorted.length
  const startOffset = Math.max(0, Number.isInteger(options.startOffset) ? Number(options.startOffset) : 0)
  const maxPages = Math.max(1, Math.min(200, Number.isInteger(options.maxPages) ? Number(options.maxPages) : TELEGRAM_HISTORY_DEFAULT_MAX_PAGES))
  const maxItems = Math.min(TELEGRAM_HISTORY_MAX_ITEMS, TELEGRAM_HISTORY_PAGE_SIZE * maxPages)
  const page = sorted.slice(startOffset, startOffset + maxItems)
  const items = page.map(entry => entry.item)
  const truncated = startOffset + items.length < total
  const nextStart = truncated ? startOffset + items.length : null
  const incremental = Boolean(options.stopAtId)
  const stopAtIdFound = incremental ? entries.has(String(options.stopAtId)) : null
  const incrementalComplete = incremental ? Boolean(stopAtIdFound) : null

  const missing = { caption: 0, publishedAt: 0, url: 0, media: 0 }
  for (const item of items) {
    if (!item.caption) missing.caption += 1
    if (!item.publishedAt) missing.publishedAt += 1
    if (!item.url) missing.url += 1
    if (!item.mediaIds || item.mediaIds.length === 0) missing.media += 1
  }
  const dates = items.map(item => item.publishedAt).filter((value): value is string => Boolean(value)).sort()

  const baselineComplete = Boolean(subscription?.baselineComplete)
  const trackingStartedAt = subscription ? subscription.trackingStartedAt.toISOString() : null
  const baselineConfirmedAt = isoOrNull(subscription?.baselineConfirmedAt)
  const trackingReliable = Boolean(evaluation?.reliable)
  const reliabilityIssues = subscription
    ? (evaluation ? [...evaluation.issues] : ['tracking_health_not_evaluated'])
    : ['prospective_tracking_not_configured']
  const webhookHealth = subscription && evaluation && info
    ? publicWebhookHealth(evaluation, info, {
        firstUpdateId: subscription.botTracker.firstUpdateId,
        lastUpdateId: subscription.botTracker.lastUpdateId,
        lastUpdateReceivedAt: subscription.botTracker.lastUpdateReceivedAt,
      }, receiptRangeCount, checkedAt)
    : null
  const notes: string[] = ['prospective_webhook_tracking', 'pre_tracking_bot_api_history_unavailable']
  if (subscription) notes.push(baselineComplete ? 'pre_tracking_baseline_owner_confirmed' : 'pre_tracking_baseline_not_confirmed')
  else notes.push('prospective_tracking_not_configured')
  for (const issue of reliabilityIssues) notes.push(`reliability_issue:${issue}`)

  return {
    items,
    coverage: {
      platform: 'telegram',
      pages: 1,
      retrieved: items.length,
      pageSize: TELEGRAM_HISTORY_PAGE_SIZE,
      truncated,
      paginationComplete: !truncated,
      incremental,
      stopAtIdFound,
      incrementalComplete,
      startOffset,
      nextStart,
      missingFields: missing,
      oldestPublishedAt: dates[0] ?? null,
      newestPublishedAt: dates[dates.length - 1] ?? null,
      notes,
      prospectiveTracking: true,
      historyMode: 'prospective_webhook',
      trackingStartedAt,
      baselineComplete,
      baselineConfirmedAt,
      trackingReliable,
      reliabilityIssues,
      webhookHealth,
      prospectivePostCount,
      seededPostifyPublications,
    },
  }
}

export async function handleTelegramWebhook(
  rawBody: unknown,
  secretHeader: string | null | undefined,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!secretHeader || typeof secretHeader !== 'string' || secretHeader.length > 256) {
    return { status: 401, body: { ok: false, error: 'unauthorized' } }
  }
  const secretHash = telegramWebhookSecretHash(secretHeader)
  const tracker = await prisma.telegramBotTracker.findUnique({ where: { webhookSecretHash: secretHash } })
  if (!tracker || !constantTimeEquals(secretHash, tracker.webhookSecretHash)) {
    return { status: 401, body: { ok: false, error: 'unauthorized' } }
  }
  const parsed = parseTelegramUpdate(rawBody)
  if (!parsed) return { status: 400, body: { ok: false, error: 'invalid_update' } }
  const nowDate = new Date()

  try {
    const result = await prisma.$transaction(async tx => {
      const existingReceipt = await tx.telegramUpdateReceipt.findUnique({
        where: { botTrackerId_updateId: { botTrackerId: tracker.id, updateId: parsed.updateId } },
      })
      if (existingReceipt) return { duplicate: true, outcome: existingReceipt.outcome }
      const current = await tx.telegramBotTracker.findUnique({ where: { id: tracker.id } })
      if (!current) throw new Error('telegram_tracker_missing')

      let outcome = 'ignored_unsupported_update'
      let channelTrackingId: string | null = null
      let providerChatId: string | null = null
      let providerMessageId: string | null = null

      if (parsed.updateType !== 'other') {
        const normalized = normalizeTelegramMessage(parsed.message)
        providerChatId = normalized.providerChatId
        providerMessageId = normalized.providerMessageId
        if (!normalized.providerChatId || !normalized.providerMessageId) {
          outcome = 'ignored_malformed_message'
        } else {
          const channelTracking = await tx.telegramChannelTracking.findUnique({
            where: {
              botTrackerId_providerChatId: {
                botTrackerId: tracker.id,
                providerChatId: normalized.providerChatId,
              },
            },
            include: { socialAccount: { select: { platform: true, externalId: true } } },
          })
          if (!channelTracking || channelTracking.socialAccount.platform !== 'TELEGRAM' ||
              channelTracking.socialAccount.externalId !== normalized.providerChatId) {
            outcome = 'ignored_unmatched_chat'
          } else {
            channelTrackingId = channelTracking.id
            const existingPost = await tx.telegramChannelPost.findUnique({
              where: {
                channelTrackingId_providerMessageId: {
                  channelTrackingId: channelTracking.id,
                  providerMessageId: normalized.providerMessageId,
                },
              },
            })
            if (existingPost && parsed.updateId <= existingPost.latestUpdateId) {
              outcome = 'ignored_stale_post_update'
            } else if (existingPost) {
              await tx.telegramChannelPost.update({
                where: { id: existingPost.id },
                data: {
                  latestUpdateId: parsed.updateId,
                  postedAt: normalized.postedAt ?? existingPost.postedAt,
                  editedAt: normalized.editedAt ?? existingPost.editedAt,
                  caption: normalized.caption,
                  linkUrls: normalized.linkUrls,
                  mediaIds: normalized.mediaIds,
                  mediaType: normalized.mediaType,
                  mediaGroupId: normalized.mediaGroupId,
                  authorSignature: normalized.authorSignature,
                  isServiceMessage: normalized.isServiceMessage,
                  lastReceivedAt: nowDate,
                  updateCount: { increment: 1 },
                },
              })
              outcome = parsed.updateType === 'edited_channel_post' ? 'edited_post_ingested' : 'post_revised_ingested'
            } else {
              await tx.telegramChannelPost.create({
                data: {
                  channelTrackingId: channelTracking.id,
                  providerMessageId: normalized.providerMessageId,
                  latestUpdateId: parsed.updateId,
                  postedAt: normalized.postedAt,
                  editedAt: normalized.editedAt,
                  caption: normalized.caption,
                  linkUrls: normalized.linkUrls,
                  mediaIds: normalized.mediaIds,
                  mediaType: normalized.mediaType,
                  mediaGroupId: normalized.mediaGroupId,
                  authorSignature: normalized.authorSignature,
                  isServiceMessage: normalized.isServiceMessage,
                  firstReceivedAt: nowDate,
                  lastReceivedAt: nowDate,
                },
              })
              outcome = parsed.updateType === 'edited_channel_post'
                ? 'edited_post_ingested_without_original'
                : 'post_ingested'
            }
            const nextChannelLast = channelTracking.lastUpdateId !== null && channelTracking.lastUpdateId > parsed.updateId
              ? channelTracking.lastUpdateId
              : parsed.updateId
            const nextLastPostAt = !normalized.isServiceMessage && normalized.postedAt &&
              (!channelTracking.lastPostAt || normalized.postedAt > channelTracking.lastPostAt)
              ? normalized.postedAt
              : channelTracking.lastPostAt
            await tx.telegramChannelTracking.update({
              where: { id: channelTracking.id },
              data: {
                lastUpdateId: nextChannelLast,
                lastPostReceivedAt: nowDate,
                lastPostAt: nextLastPostAt,
              },
            })
          }
        }
      }

      await tx.telegramUpdateReceipt.create({
        data: {
          botTrackerId: tracker.id,
          updateId: parsed.updateId,
          updateType: parsed.updateType,
          providerChatId,
          providerMessageId,
          channelTrackingId,
          outcome,
          receivedAt: nowDate,
        },
      })
      const nextFirst = current.firstUpdateId === null || parsed.updateId < current.firstUpdateId
        ? parsed.updateId
        : current.firstUpdateId
      const nextLast = current.lastUpdateId === null || parsed.updateId > current.lastUpdateId
        ? parsed.updateId
        : current.lastUpdateId
      await tx.telegramBotTracker.update({
        where: { id: tracker.id },
        data: {
          firstUpdateId: nextFirst,
          lastUpdateId: nextLast,
          lastUpdateReceivedAt: nowDate,
        },
      })
      return { duplicate: false, outcome }
    }, { timeout: 10_000 })

    return { status: 200, body: { ok: true, duplicate: result.duplicate, outcome: result.outcome } }
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      const existing = await prisma.telegramUpdateReceipt.findUnique({
        where: { botTrackerId_updateId: { botTrackerId: tracker.id, updateId: parsed.updateId } },
      }).catch(() => null)
      if (existing) return { status: 200, body: { ok: true, duplicate: true, outcome: existing.outcome } }
    }
    console.error(`telegram webhook ingest failed: ${safeError(error)}`)
    return { status: 500, body: { ok: false, error: 'webhook_ingest_failed' } }
  }
}

async function buildTrackingStatus(params: {
  action: string
  brandId: string
  postifyAccountId: string
  providerAccountId: string
  account: TrackingAccountRow
  subscription: ChannelTrackingWithBot | null
  evaluation?: TelegramHealthEvaluation | null
  info?: TelegramWebhookInfo | null
  receiptRangeCount?: number
  checkedAt?: Date | null
  environmentIssues?: string[]
}): Promise<Record<string, unknown>> {
  const { subscription, evaluation, info, account } = params
  if (!subscription) {
    return {
      ok: true,
      action: params.action,
      brandId: params.brandId,
      platform: 'telegram',
      postifyAccountId: params.postifyAccountId,
      providerAccountId: params.providerAccountId,
      accountName: account.name,
      accountHandle: account.handle,
      trackingConfigured: false,
      coverage: {
        prospectiveTracking: true,
        trackingStartedAt: null,
        baselineComplete: false,
        baselineConfirmedAt: null,
        trackingReliable: false,
        reliabilityIssues: params.environmentIssues ?? ['prospective_tracking_not_configured'],
        webhookHealth: null,
      },
    }
  }
  const prospectivePostCount = await prisma.telegramChannelPost.count({
    where: { channelTrackingId: subscription.id, isServiceMessage: false },
  })
  const baselineComplete = Boolean(subscription.baselineComplete)
  const reliabilityIssues = params.environmentIssues
    ? [...params.environmentIssues, ...(evaluation?.issues ?? [])]
    : (evaluation ? [...evaluation.issues] : ['tracking_health_not_evaluated'])
  const trackingReliable = Boolean(evaluation?.reliable) && reliabilityIssues.length === 0
  const checkedAt = params.checkedAt ?? new Date()
  const webhookHealth = evaluation && info
    ? publicWebhookHealth(evaluation, info, {
        firstUpdateId: subscription.botTracker.firstUpdateId,
        lastUpdateId: subscription.botTracker.lastUpdateId,
        lastUpdateReceivedAt: subscription.botTracker.lastUpdateReceivedAt,
      }, params.receiptRangeCount ?? 0, checkedAt)
    : null
  return {
    ok: true,
    action: params.action,
    brandId: params.brandId,
    platform: 'telegram',
    postifyAccountId: params.postifyAccountId,
    providerAccountId: params.providerAccountId,
    accountName: account.name,
    accountHandle: account.handle,
    trackingConfigured: true,
    coverage: {
      prospectiveTracking: true,
      historyMode: 'prospective_webhook',
      trackingStartedAt: subscription.trackingStartedAt.toISOString(),
      baselineComplete,
      baselineConfirmedAt: isoOrNull(subscription.baselineConfirmedAt),
      baselineConfirmedBy: subscription.baselineConfirmedBy,
      baselineNote: subscription.baselineNote,
      trackingReliable,
      reliabilityIssues,
      webhookHealth,
      prospectivePostCount,
      lastUpdateId: subscription.lastUpdateId === null ? null : subscription.lastUpdateId.toString(),
      lastPostAt: isoOrNull(subscription.lastPostAt),
      lastPostReceivedAt: isoOrNull(subscription.lastPostReceivedAt),
      webhookUrlConfigured: subscription.botTracker.webhookUrl,
      allowedUpdates: subscription.botTracker.allowedUpdates,
    },
  }
}

function authorizeInternal(authorization: string | null | undefined, env: Env): InternalApiResponse | null {
  const expected = env.POSTIFY_INTERNAL_SERVICE_SECRET?.trim()
  if (!expected) return { status: 503, body: { ok: false, error: 'internal_service_not_configured', definitive: true } }
  const bearer = extractBearer(authorization)
  if (!bearer || !constantTimeEquals(bearer, expected)) return { status: 401, body: { ok: false, error: 'unauthorized' } }
  return null
}

const TrackingRequestSchema = z.object({
  action: z.enum(['enable', 'status', 'confirm-baseline']),
  brandId: z.string().min(1).max(64),
  postifyAccountId: z.string().min(1).max(128),
  providerAccountId: z.string().min(1).max(256),
  baselineConfirmed: z.boolean().optional(),
  baselineNote: z.string().max(500).optional(),
}).strict()

/**
 * Internal machine endpoint that registers/verifies the Telegram webhook and
 * records owner-confirmed pre-tracking baseline state. Uses the existing
 * POSTIFY_INTERNAL_SERVICE_SECRET + brand allowlist; never returns tokens or
 * webhook secrets.
 */
export async function handleInternalTelegramTracking(
  rawBody: unknown,
  authorization: string | null | undefined,
  overrides: TrackingDeps = {},
): Promise<InternalApiResponse> {
  const env = overrides.env ?? process.env
  const nowMs = (overrides.now ?? Date.now)()
  const nowDate = new Date(nowMs)
  const authFailure = authorizeInternal(authorization, env)
  if (authFailure) return authFailure
  const parsed = TrackingRequestSchema.safeParse(rawBody)
  if (!parsed.success) return { status: 400, body: { ok: false, error: 'invalid_request', definitive: true } }
  const { action, brandId, postifyAccountId, providerAccountId, baselineConfirmed, baselineNote } = parsed.data

  const brandsResult = loadInternalBrands(env)
  if (!brandsResult.ok) return { status: 503, body: { ok: false, error: brandsResult.error, definitive: true } }
  const brand = brandsResult.brands[brandId]
  if (!brand) return { status: 403, body: { ok: false, error: 'brand_not_authorized', definitive: true } }
  if (!brand.platforms.includes('telegram')) return { status: 403, body: { ok: false, error: 'platform_not_authorized', definitive: true } }
  const allowedAccount = brand.accounts.find(account =>
    account.postifyAccountId === postifyAccountId && account.providerAccountId === providerAccountId,
  )
  if (!allowedAccount) return { status: 403, body: { ok: false, error: 'destination_not_authorized', definitive: true } }

  const findOwnerByEmail = overrides.findOwnerByEmail ?? ((email: string) =>
    prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } }))
  const findAccountById = overrides.findAccountById ?? ((id: string) =>
    prisma.socialAccount.findUnique({
      where: { id },
      select: {
        id: true, userId: true, platform: true, accountType: true, externalId: true,
        name: true, handle: true, isActive: true, tokenExpiry: true, accessToken: true, refreshToken: true,
      },
    }))
  const getBot = overrides.getBot ?? getTelegramBot
  const getWebhookInfo = overrides.getWebhookInfo ?? getTelegramWebhookInfo
  const setWebhook = overrides.setWebhook ?? setTelegramWebhook

  const owner = await findOwnerByEmail(brand.ownerEmail)
  if (!owner) return { status: 403, body: { ok: false, error: 'owner_not_found', definitive: true } }
  const account = await findAccountById(postifyAccountId)
  if (!account || account.userId !== owner.id || !account.isActive ||
      account.platform?.toUpperCase() !== 'TELEGRAM' || account.externalId !== providerAccountId) {
    return { status: 403, body: { ok: false, error: 'destination_mismatch', definitive: true } }
  }
  if (account.tokenExpiry && new Date(account.tokenExpiry).getTime() <= nowMs) {
    return { status: 401, body: { ok: false, error: 'provider_token_expired', definitive: true } }
  }
  if (!account.accessToken) return { status: 503, body: { ok: false, error: 'provider_credentials_unreadable', definitive: true } }
  let botToken: string
  try {
    botToken = decryptSecret(account.accessToken)
  } catch {
    return { status: 503, body: { ok: false, error: 'provider_credentials_unreadable', definitive: true } }
  }
  if (!isTelegramBotToken(botToken)) {
    return { status: 503, body: { ok: false, error: 'provider_credentials_unreadable', definitive: true } }
  }

  if (action === 'enable' && baselineConfirmed === true && !(baselineNote ?? '').trim()) {
    return { status: 400, body: { ok: false, error: 'baseline_note_required', definitive: true } }
  }
  if (action === 'confirm-baseline' && (baselineConfirmed !== true || !(baselineNote ?? '').trim())) {
    return { status: 400, body: { ok: false, error: 'baseline_confirmation_and_note_required', definitive: true } }
  }

  if (action === 'status') {
    const subscription = await prisma.telegramChannelTracking.findUnique({
      where: { socialAccountId: account.id },
      include: { botTracker: true },
    })
    if (!subscription) {
      return {
        status: 200,
        body: await buildTrackingStatus({
          action, brandId, postifyAccountId, providerAccountId, account, subscription: null,
          environmentIssues: ['prospective_tracking_not_configured'],
        }),
      }
    }
    try {
      const refreshed = await refreshTelegramHealth({ subscription, botToken, env, nowMs, getWebhookInfoFn: getWebhookInfo })
      return {
        status: 200,
        body: await buildTrackingStatus({
          action, brandId, postifyAccountId, providerAccountId, account, subscription,
          evaluation: refreshed.evaluation, info: refreshed.info, receiptRangeCount: refreshed.receiptRangeCount,
          checkedAt: refreshed.checkedAt,
        }),
      }
    } catch (error) {
      return {
        status: 502,
        body: {
          ok: false,
          error: 'telegram_webhook_health_failed',
          definitive: true,
          detail: sanitizeErrorText(error),
          trackingConfigured: true,
          trackingReliable: false,
        },
      }
    }
  }

  if (action === 'confirm-baseline') {
    const existing = await prisma.telegramChannelTracking.findUnique({
      where: { socialAccountId: account.id },
      include: { botTracker: true },
    })
    if (!existing) return { status: 409, body: { ok: false, error: 'prospective_tracking_not_configured', definitive: true } }
    await prisma.telegramChannelTracking.update({
      where: { id: existing.id },
      data: {
        baselineComplete: true,
        baselineConfirmedAt: nowDate,
        baselineConfirmedBy: 'owner',
        baselineNote: (baselineNote ?? '').trim().slice(0, 500),
      },
    })
    const refreshedSub = await prisma.telegramChannelTracking.findUnique({
      where: { id: existing.id },
      include: { botTracker: true },
    })
    if (!refreshedSub) return { status: 500, body: { ok: false, error: 'tracking_state_lost' } }
    try {
      const refreshed = await refreshTelegramHealth({ subscription: refreshedSub, botToken, env, nowMs, getWebhookInfoFn: getWebhookInfo })
      return {
        status: 200,
        body: await buildTrackingStatus({
          action, brandId, postifyAccountId, providerAccountId, account, subscription: refreshedSub,
          evaluation: refreshed.evaluation, info: refreshed.info, receiptRangeCount: refreshed.receiptRangeCount,
          checkedAt: refreshed.checkedAt,
        }),
      }
    } catch (error) {
      return {
        status: 502,
        body: {
          ok: false,
          error: 'telegram_webhook_health_failed',
          definitive: true,
          detail: sanitizeErrorText(error),
          trackingConfigured: true,
          trackingReliable: false,
          baselineComplete: true,
        },
      }
    }
  }

  // action === 'enable'
  let expectedUrl: string
  try {
    expectedUrl = resolveTelegramWebhookUrl(env)
  } catch (error) {
    return { status: 503, body: { ok: false, error: sanitizeErrorText(error), definitive: true } }
  }
  let providerBotId: string
  try {
    const bot = await getBot(botToken)
    providerBotId = String(bot.id)
  } catch (error) {
    const status = error instanceof TelegramApiError && error.response ? 400 : 502
    return { status, body: { ok: false, error: 'telegram_bot_verification_failed', detail: sanitizeErrorText(error), definitive: true } }
  }
  const secret = generateTelegramWebhookSecret()
  const secretHash = telegramWebhookSecretHash(secret)
  try {
    await setWebhook(botToken, {
      url: expectedUrl,
      secretToken: secret,
      allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
      dropPendingUpdates: false,
    })
  } catch (error) {
    const status = error instanceof TelegramApiError && error.response ? 400 : 502
    return { status, body: { ok: false, error: 'telegram_webhook_setup_failed', detail: sanitizeErrorText(error), definitive: true } }
  }

  const tracker = await prisma.telegramBotTracker.upsert({
    where: { providerBotId },
    create: {
      providerBotId,
      webhookSecretHash: secretHash,
      webhookUrl: expectedUrl,
      allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
    },
    update: {
      webhookSecretHash: secretHash,
      webhookUrl: expectedUrl,
      allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
    },
  })
  const existingSub = await prisma.telegramChannelTracking.findUnique({ where: { socialAccountId: account.id } })
  const providerUsername = (account.handle || '').replace(/^@/, '') || null
  const baselineData = baselineConfirmed === true
    ? {
        baselineComplete: true,
        baselineConfirmedAt: nowDate,
        baselineConfirmedBy: 'owner',
        baselineNote: (baselineNote ?? '').trim().slice(0, 500),
      }
    : {}
  const subscription = existingSub
    ? await prisma.telegramChannelTracking.update({
        where: { id: existingSub.id },
        data: {
          botTrackerId: tracker.id,
          providerChatId: account.externalId,
          providerUsername,
          // A different bot starts a new update-id sequence; old baseline
          // confirmation cannot vouch for the switchover gap.
          ...(existingSub.botTrackerId !== tracker.id
            ? { baselineComplete: false, baselineConfirmedAt: null, baselineConfirmedBy: null, baselineNote: null }
            : {}),
          ...baselineData,
        },
        include: { botTracker: true },
      })
    : await prisma.telegramChannelTracking.create({
        data: {
          botTrackerId: tracker.id,
          socialAccountId: account.id,
          providerChatId: account.externalId,
          providerUsername,
          trackingStartedAt: nowDate,
          ...baselineData,
        },
        include: { botTracker: true },
      })

  try {
    const refreshed = await refreshTelegramHealth({ subscription, botToken, env, nowMs, getWebhookInfoFn: getWebhookInfo })
    return {
      status: 200,
      body: await buildTrackingStatus({
        action, brandId, postifyAccountId, providerAccountId, account, subscription,
        evaluation: refreshed.evaluation, info: refreshed.info, receiptRangeCount: refreshed.receiptRangeCount,
        checkedAt: refreshed.checkedAt,
      }),
    }
  } catch (error) {
    return {
      status: 200,
      body: {
        ...(await buildTrackingStatus({
          action, brandId, postifyAccountId, providerAccountId, account, subscription,
          environmentIssues: [`telegram_webhook_health_failed:${sanitizeErrorText(error, 200)}`],
        })),
        webhookSetupSucceeded: true,
      },
    }
  }
}

/**
 * Called when an operator connects a Telegram channel so future posts are
 * tracked automatically. Keeps the connection successful even when webhook
 * set-up fails; coverage will remain unreliable/manual until verified.
 */
export async function ensureTelegramWebhookForAccount(
  accountId: string,
  options: { env?: Env; now?: () => number; botToken?: string } = {},
): Promise<{ trackingConfigured: boolean; baselineComplete: boolean; trackingStartedAt: string }> {
  const env = options.env ?? process.env
  const nowDate = new Date((options.now ?? Date.now)())
  const account = await prisma.socialAccount.findUnique({
    where: { id: accountId },
    select: {
      id: true, platform: true, externalId: true, name: true, handle: true, isActive: true, accessToken: true,
    },
  })
  if (!account || account.platform !== 'TELEGRAM' || !account.isActive) throw new Error('telegram_account_not_active')
  const botToken = options.botToken ?? decryptSecret(account.accessToken)
  if (!isTelegramBotToken(botToken)) throw new Error('telegram_invalid_bot_token')
  const expectedUrl = resolveTelegramWebhookUrl(env)
  const bot = await getTelegramBot(botToken)
  const providerBotId = String(bot.id)
  const secret = generateTelegramWebhookSecret()
  const secretHash = telegramWebhookSecretHash(secret)
  await setTelegramWebhook(botToken, {
    url: expectedUrl,
    secretToken: secret,
    allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
    dropPendingUpdates: false,
  })
  const tracker = await prisma.telegramBotTracker.upsert({
    where: { providerBotId },
    create: {
      providerBotId,
      webhookSecretHash: secretHash,
      webhookUrl: expectedUrl,
      allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
    },
    update: {
      webhookSecretHash: secretHash,
      webhookUrl: expectedUrl,
      allowedUpdates: [...TELEGRAM_TRACKING_ALLOWED_UPDATES],
    },
  })
  const existing = await prisma.telegramChannelTracking.findUnique({ where: { socialAccountId: account.id } })
  const providerUsername = (account.handle || '').replace(/^@/, '') || null
  const subscription = existing
    ? await prisma.telegramChannelTracking.update({
        where: { id: existing.id },
        data: {
          botTrackerId: tracker.id,
          providerChatId: account.externalId,
          providerUsername,
          ...(existing.botTrackerId !== tracker.id
            ? { baselineComplete: false, baselineConfirmedAt: null, baselineConfirmedBy: null, baselineNote: null }
            : {}),
        },
      })
    : await prisma.telegramChannelTracking.create({
        data: {
          botTrackerId: tracker.id,
          socialAccountId: account.id,
          providerChatId: account.externalId,
          providerUsername,
          trackingStartedAt: nowDate,
        },
      })
  return {
    trackingConfigured: true,
    baselineComplete: subscription.baselineComplete,
    trackingStartedAt: subscription.trackingStartedAt.toISOString(),
  }
}
