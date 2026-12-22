import { decryptSecret } from '../../secrets'
import { todayUtc } from '../dates'
import { analyticsFetchJson } from '../http'
import { mapProviderMetric } from '../metrics'
import { AnalyticsProviderError } from '../types'
import type { CollectorCollectionResult } from '../types'
import type { AnalyticsCollector, CollectorContext } from './shared'
import { envOf } from './shared'

interface TelegramResponse {
  ok?: boolean
  result?: unknown
  error_code?: number
  description?: string
  parameters?: { retry_after?: number }
}

async function fetchTelegram(context: CollectorContext): Promise<CollectorCollectionResult> {
  const env = envOf(context)
  const token = decryptSecret(context.account.accessToken)
  if (!token) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_bot_token', message: 'Telegram bot token is missing.' }],
    }
  }
  const chatId = context.account.externalId || context.account.pageId
  if (!chatId) {
    return {
      accountSnapshots: [],
      dailyMetrics: [],
      content: [],
      contentMetrics: [],
      httpRequests: 0,
      warnings: [{ code: 'missing_chat_id', message: 'Telegram channel id is missing.' }],
    }
  }
  const origin = (env.TELEGRAM_API_ORIGIN || 'https://api.telegram.org').replace(/\/+$/, '')
  // The URL contains the bot token; errors from analyticsFetchJson never echo it.
  const response = await analyticsFetchJson<TelegramResponse>(
    `${origin}/bot${token}/getChatMemberCount`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId }),
      provider: 'Telegram',
      fetchImpl: context.fetchImpl,
    },
  )
  const payload = response.data
  if (!payload || payload.ok !== true || typeof payload.result !== 'number' || !Number.isFinite(payload.result)) {
    const code = payload?.error_code
    const retryAfter = payload?.parameters?.retry_after
    throw new AnalyticsProviderError(
      `Telegram getChatMemberCount failed${code ? ` (HTTP ${code})` : ''}${payload?.description ? `: ${String(payload.description).slice(0, 160)}` : ''}`,
      {
        status: typeof code === 'number' ? code : response.status,
        code: code === 429 ? 'rate_limited' : 'telegram_api_error',
        retryAfterMs: typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter * 1000 : undefined,
        definitive: typeof code === 'number' && code >= 400 && code < 500 && code !== 429,
      },
    )
  }
  const now = context.now ?? new Date()
  const snapshotDate = todayUtc(now)
  const mapped = mapProviderMetric('TELEGRAM', 'getChatMemberCount', payload.result)
  return {
    accountSnapshots: mapped ? [{ ...mapped, snapshotDate, capturedAt: now.toISOString() }] : [],
    dailyMetrics: [],
    content: [],
    contentMetrics: [],
    httpRequests: 1,
    metadata: { chatId, collectedAt: snapshotDate },
  }
}

export const telegramCollector: AnalyticsCollector = {
  id: 'telegram',
  providerKey: 'TELEGRAM',
  async collect(context) {
    return fetchTelegram(context)
  },
}
