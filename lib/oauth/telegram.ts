import { http } from './http'
import { detectMediaType } from '@/lib/platforms'

/**
 * Telegram Bot API integration.
 *
 * Postify publishes through a bot the operator owns: the bot token is the
 * credential and the target is a channel the bot administers. There is no OAuth
 * flow, no refresh token and no expiring access token.
 *
 * Limits verified against https://core.telegram.org/bots/api (2026-12):
 * - URLs: Telegram fetches the file itself — 5 MB max for photos, 20 MB for
 *   other content. Uploads (not used here) allow 10 MB / 50 MB.
 * - sendMessage text: 1–4096 characters.
 * - Media captions: 0–1024 characters.
 * - sendMediaGroup: 2–10 items per album.
 */

export const TELEGRAM_PHOTO_URL_MAX_BYTES = 5_000_000
export const TELEGRAM_VIDEO_URL_MAX_BYTES = 20_000_000
export const TELEGRAM_TEXT_LIMIT = 4096
export const TELEGRAM_CAPTION_LIMIT = 1024
export const TELEGRAM_ALBUM_MAX_ITEMS = 10

export type TelegramBot = { id: number; username?: string; first_name?: string; is_bot: boolean }
export type TelegramChat = { id: number; type: string; title?: string; username?: string }
export type TelegramChatMember = {
  status: string
  can_post_messages?: boolean
  user?: { id: number; username?: string }
}
export type TelegramWebhookInfo = {
  url?: string
  has_custom_certificate?: boolean
  pending_update_count?: number
  ip_address?: string
  last_error_date?: number
  last_error_message?: string
  last_synchronization_error_date?: number
  max_connections?: number
  allowed_updates?: string[]
}
export type TelegramUpdateResult = { ok: true }
export type TelegramMessageEntity = {
  type?: string
  offset?: number
  length?: number
  url?: string
}
export type TelegramBotApiMessage = {
  message_id?: number
  date?: number
  edit_date?: number
  chat?: { id?: number | string; type?: string; title?: string; username?: string }
  text?: string
  caption?: string
  entities?: TelegramMessageEntity[]
  caption_entities?: TelegramMessageEntity[]
  link_preview_options?: { url?: string; is_disabled?: boolean }
  media_group_id?: string
  author_signature?: string
  photo?: Array<{ file_id?: string; width?: number; height?: number }>
  video?: { file_id?: string }
  animation?: { file_id?: string }
  document?: { file_id?: string }
  audio?: { file_id?: string }
  voice?: { file_id?: string }
  video_note?: { file_id?: string }
  sticker?: { file_id?: string }
  live_photo?: { photo?: Array<{ file_id?: string }>; video?: { file_id?: string } }
  paid_media?: { star_count?: number; paid_media?: Array<{ type?: string; photo?: Array<{ file_id?: string }>; video?: { file_id?: string } }> }
}

const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{20,}$/
const CHAT_ID = /^-?\d{5,20}$/
const CHANNEL_USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/

/** A provider failure with an operator-actionable message. */
export class TelegramApiError extends Error {
  /** Present only for definitive 4xx rejections; a missing status means the
   * outcome is ambiguous and must not be retried blindly. */
  readonly response?: { status: number }
  readonly retryAfter?: number

  constructor(message: string, status?: number, retryAfter?: number) {
    super(message)
    if (typeof status === 'number' && status >= 400 && status < 500) this.response = { status }
    this.retryAfter = retryAfter
  }
}

export function isTelegramBotToken(token: string): boolean {
  return BOT_TOKEN.test(token.trim())
}

/**
 * Accepts `@name`, `name`, `https://t.me/name` and numeric `-100…` channel ids.
 * Returns the value to send as `chat_id`, or null when it cannot be a channel.
 */
export function normalizeTelegramChatRef(raw: string): string | null {
  const value = (raw || '').trim()
    .replace(/^https?:\/\/(?:www\.)?t\.me\//i, '')
    .replace(/^t\.me\//i, '')
    .replace(/\/+$/, '')
  if (!value) return null
  if (CHAT_ID.test(value)) return value
  const username = value.replace(/^@/, '')
  return CHANNEL_USERNAME.test(username) ? `@${username}` : null
}

function providerDescription(error: unknown): string {
  const data = (error as { response?: { data?: { description?: unknown; parameters?: { retry_after?: unknown } } } })?.response?.data
  return typeof data?.description === 'string' ? data.description : ''
}

function retryAfterOf(error: unknown): number | undefined {
  const value = (error as { response?: { data?: { parameters?: { retry_after?: unknown } } } })?.response?.data?.parameters?.retry_after
  return typeof value === 'number' && value > 0 ? value : undefined
}

/** Maps Telegram's error text to something the operator can fix. */
export function telegramErrorMessage(description: string, status: number, retryAfter?: number): string {
  const text = (description || '').toLowerCase()
  if (status === 401) return 'Telegram rejected the bot token. Copy the current token from @BotFather and reconnect the channel.'
  if (status === 429) {
    return `Telegram rate-limited this bot. ${retryAfter ? `Try again in ${retryAfter} seconds.` : 'Wait a few minutes before retrying.'}`
  }
  if (status === 403 || /not enough rights|have no rights|chat_write_forbidden|bot is not a member|kicked/.test(text)) {
    return 'The bot is not allowed to post in this channel. Add it as a channel administrator with the "Post Messages" permission, then reconnect.'
  }
  if (/chat not found|peer_id_invalid|channel_invalid|username not occupied/.test(text)) {
    return 'Telegram could not find that channel. Use the @username of a public channel or the -100… channel ID, and make sure the bot was added to the channel.'
  }
  if (/message is too long|text is too long/.test(text)) {
    return 'Telegram rejected the text length. Shorten this destination and retry.'
  }
  if (/failed to get http url content|wrong file identifier|webpage_curl_failed|web content/.test(text)) {
    return 'Telegram could not download the attachment. Retry once; if it keeps failing, remove the media and repost.'
  }
  if (/photo|image/.test(text) && /(size|dimensions|aspect|width|height)/.test(text)) {
    return 'Telegram rejected the photo size or dimensions. Use a JPG or PNG under 5 MB with a normal aspect ratio.'
  }
  if (/video/.test(text) && /(size|format|duration)/.test(text)) {
    return 'Telegram rejected the video. Use an MP4 under 20 MB.'
  }
  if (status >= 500) return 'Telegram is unavailable right now. Try again shortly.'
  return `Telegram rejected the request${description ? `: ${description.slice(0, 160)}` : '.'}`
}

const origin = () => process.env.TELEGRAM_API_ORIGIN || 'https://api.telegram.org'

async function telegramRequest<T>(
  token: string,
  method: string,
  payload: Record<string, unknown> = {},
  timeout = 20_000,
): Promise<T> {
  let res
  try {
    res = await http.post(`${origin()}/bot${token}/${method}`, payload, { timeout })
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    const description = providerDescription(error)
    const retryAfter = retryAfterOf(error)
    // 4xx (other than 408/429) are definitive rejections; anything else may
    // have reached Telegram, so the error stays ambiguous for the publisher.
    const statusKnown = typeof status === 'number' && status >= 400 && status < 500 && status !== 408
    throw new TelegramApiError(
      telegramErrorMessage(description, status ?? 0, retryAfter),
      statusKnown ? status : undefined,
      retryAfter,
    )
  }

  const body = res.data as { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }
  if (!body || body.ok !== true) {
    const status = typeof body?.error_code === 'number' ? body.error_code : 0
    const statusKnown = status >= 400 && status < 500 && status !== 408
    throw new TelegramApiError(
      telegramErrorMessage(body?.description ?? '', status, body?.parameters?.retry_after),
      statusKnown ? status : undefined,
      body?.parameters?.retry_after,
    )
  }
  return body.result as T
}

export type TelegramConnection = {
  bot: { id: number; username: string }
  chat: { id: string; title: string; username: string | null }
}

/**
 * Verifies the whole connection without sending anything: the bot token works,
 * the channel exists, and the bot is an administrator allowed to post.
 */
export async function inspectTelegramChannel(
  botToken: string,
  channel: string,
  timeoutMs = 20_000,
): Promise<TelegramConnection> {
  const token = (botToken || '').trim()
  if (!isTelegramBotToken(token)) {
    throw new TelegramApiError('That does not look like a Telegram bot token. It looks like 123456789:AA… — copy the whole token from @BotFather.', 400)
  }
  const chatRef = normalizeTelegramChatRef(channel)
  if (!chatRef) {
    throw new TelegramApiError('Enter the channel @username (for example @mychannel) or its -100… channel ID.', 400)
  }

  const bot = await telegramRequest<TelegramBot>(token, 'getMe', {}, timeoutMs)
  if (!bot?.is_bot || !bot.id) {
    throw new TelegramApiError('Telegram did not return a bot identity for that token. Copy the token again from @BotFather.', 400)
  }

  const chat = await telegramRequest<TelegramChat>(token, 'getChat', { chat_id: chatRef }, timeoutMs)
  if (chat?.type !== 'channel') {
    throw new TelegramApiError('Only Telegram channels are supported. Add the bot to a channel (not a group or private chat) and connect that channel.', 400)
  }

  const member = await telegramRequest<TelegramChatMember>(
    token, 'getChatMember', { chat_id: chat.id, user_id: bot.id }, timeoutMs,
  )
  const isAdmin = member?.status === 'administrator' || member?.status === 'creator'
  const canPost = isAdmin && (member.status === 'creator' || member.can_post_messages === true)
  if (!canPost) {
    throw new TelegramApiError(
      member?.status === 'administrator'
        ? 'The bot is an administrator but cannot post messages. In Telegram → channel → Administrators, enable "Post Messages" for the bot, then reconnect.'
        : 'The bot is not a channel administrator. Add it under channel → Administrators with the "Post Messages" permission, then reconnect.',
      403,
    )
  }

  return {
    bot: { id: bot.id, username: bot.username ?? '' },
    chat: { id: String(chat.id), title: chat.title || chat.username || String(chat.id), username: chat.username ?? null },
  }
}

type TelegramMessage = { message_id?: number }

/**
 * Publishes to the bot's channel and returns the Telegram message id.
 * Text → sendMessage, one photo → sendPhoto, one video → sendVideo,
 * 2–10 photos → sendMediaGroup (caption on the first item).
 */
export async function postToTelegram(params: {
  botToken: string
  chatId: string
  text: string
  mediaUrls?: readonly string[]
  mediaTypes?: readonly string[]
}): Promise<string> {
  const chatRef = normalizeTelegramChatRef(params.chatId)
  if (!chatRef) throw new TelegramApiError('The stored Telegram channel identifier is invalid — reconnect the channel.', 400)

  const urls = params.mediaUrls ?? []
  const text = params.text ?? ''
  const kinds = urls.map((url, index) => params.mediaTypes?.[index] ?? detectMediaType(url))

  if (urls.length === 0) {
    if (!text.trim()) throw new TelegramApiError('Telegram needs text or media.', 400)
    if (text.length > TELEGRAM_TEXT_LIMIT) throw new TelegramApiError(`Telegram allows ${TELEGRAM_TEXT_LIMIT} characters of text.`, 400)
    const message = await telegramRequest<TelegramMessage>(params.botToken, 'sendMessage', { chat_id: chatRef, text })
    return String(message.message_id)
  }

  if (text.length > TELEGRAM_CAPTION_LIMIT) {
    throw new TelegramApiError(`Telegram allows ${TELEGRAM_CAPTION_LIMIT} caption characters with media.`, 400)
  }

  if (urls.length === 1 && kinds[0] === 'video') {
    const message = await telegramRequest<TelegramMessage>(params.botToken, 'sendVideo', {
      chat_id: chatRef,
      video: urls[0],
      ...(text.trim() && { caption: text }),
    })
    return String(message.message_id)
  }

  if (kinds.some(kind => kind === 'video')) {
    throw new TelegramApiError('Telegram posts use either one video or up to 10 photos. Remove the extra attachments.', 400)
  }

  if (urls.length > TELEGRAM_ALBUM_MAX_ITEMS) {
    throw new TelegramApiError(`Telegram albums support up to ${TELEGRAM_ALBUM_MAX_ITEMS} items.`, 400)
  }

  if (urls.length === 1) {
    const message = await telegramRequest<TelegramMessage>(params.botToken, 'sendPhoto', {
      chat_id: chatRef,
      photo: urls[0],
      ...(text.trim() && { caption: text }),
    })
    return String(message.message_id)
  }

  const messages = await telegramRequest<TelegramMessage[]>(params.botToken, 'sendMediaGroup', {
    chat_id: chatRef,
    // Telegram shows the album caption from the first item only.
    media: urls.map((url, index) => ({
      type: 'photo',
      media: url,
      ...(index === 0 && text.trim() ? { caption: text } : {}),
    })),
  })
  const first = Array.isArray(messages) ? messages[0] : undefined
  if (!first?.message_id) throw new TelegramApiError('Telegram accepted the album but returned no message id.', 502)
  return String(first.message_id)
}

/** Returns the bot identity for a stored token (used for webhook tracking identity). */
export async function getTelegramBot(botToken: string, timeoutMs = 20_000): Promise<TelegramBot> {
  const token = (botToken || '').trim()
  if (!isTelegramBotToken(token)) {
    throw new TelegramApiError('That does not look like a Telegram bot token.', 400)
  }
  const bot = await telegramRequest<TelegramBot>(token, 'getMe', {}, timeoutMs)
  if (!bot?.is_bot || !bot.id) throw new TelegramApiError('Telegram did not return a bot identity.', 400)
  return bot
}

export type TelegramSetWebhookParams = {
  url: string
  secretToken: string
  allowedUpdates: string[]
  dropPendingUpdates?: boolean
  timeoutMs?: number
}

/**
 * Registers an HTTPS webhook for a bot. `secret_token` is echoed by Telegram
 * in X-Telegram-Bot-Api-Secret-Token so Postify can authenticate updates.
 */
export async function setTelegramWebhook(botToken: string, params: TelegramSetWebhookParams): Promise<true> {
  const token = (botToken || '').trim()
  if (!isTelegramBotToken(token)) {
    throw new TelegramApiError('That does not look like a Telegram bot token.', 400)
  }
  if (!/^https:\/\//i.test(params.url)) {
    throw new TelegramApiError('Telegram webhooks require an HTTPS URL.', 400)
  }
  const result = await telegramRequest<boolean>(token, 'setWebhook', {
    url: params.url,
    secret_token: params.secretToken,
    allowed_updates: params.allowedUpdates,
    drop_pending_updates: Boolean(params.dropPendingUpdates),
  }, params.timeoutMs ?? 20_000)
  if (result !== true) throw new TelegramApiError('Telegram did not confirm the webhook update.', 502)
  return true
}

export async function getTelegramWebhookInfo(botToken: string, timeoutMs = 20_000): Promise<TelegramWebhookInfo> {
  const token = (botToken || '').trim()
  if (!isTelegramBotToken(token)) {
    throw new TelegramApiError('That does not look like a Telegram bot token.', 400)
  }
  return telegramRequest<TelegramWebhookInfo>(token, 'getWebhookInfo', {}, timeoutMs)
}
