import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { encryptSecret } from '@/lib/secrets'
import { rateLimitAsync } from '@/lib/rate-limit'
import { inspectTelegramChannel, TelegramApiError } from '@/lib/oauth/telegram'
import { ensureTelegramWebhookForAccount } from '@/lib/telegram-tracking'
import { safeError } from '@/lib/safe-error'

/**
 * POST /api/oauth/telegram/connect
 *
 * Telegram uses bot tokens, not OAuth. The flow verifies the token, the channel
 * and the bot's posting rights before anything is stored, then upserts one
 * connection per channel so reconnecting updates the token in place.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = session.user.id

  const limit = await rateLimitAsync(`telegram-connect:${userId}`, { windowMs: 60_000, max: 10 })
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Too many Telegram connection attempts. Try again in a minute.' }, { status: 429 })
  }

  const body = await req.json().catch(() => null) as { botToken?: unknown; channel?: unknown } | null
  const botToken = typeof body?.botToken === 'string' ? body.botToken.trim() : ''
  const channel = typeof body?.channel === 'string' ? body.channel.trim() : ''
  if (!botToken || !channel) {
    return NextResponse.json({ error: 'A bot token and a channel are required.' }, { status: 400 })
  }
  if (botToken.length > 200 || channel.length > 200) {
    return NextResponse.json({ error: 'The bot token or channel value is too long.' }, { status: 400 })
  }

  try {
    const connection = await inspectTelegramChannel(botToken, channel)
    const handle = connection.chat.username ? `@${connection.chat.username}` : null

    const account = await prisma.socialAccount.upsert({
      where: {
        userId_platform_externalId: {
          userId,
          platform: 'TELEGRAM',
          externalId: connection.chat.id,
        },
      },
      update: {
        accountType: 'CHANNEL',
        name: connection.chat.title,
        handle,
        accessToken: encryptSecret(botToken),
        refreshToken: null,
        pageToken: null,
        pageId: connection.chat.id,
        tokenExpiry: null,
        isActive: true,
      },
      create: {
        userId,
        platform: 'TELEGRAM',
        accountType: 'CHANNEL',
        externalId: connection.chat.id,
        name: connection.chat.title,
        handle,
        accessToken: encryptSecret(botToken),
        pageId: connection.chat.id,
        isActive: true,
      },
      select: { id: true, name: true, handle: true, externalId: true },
    })

    // Register the official Bot API webhook so future channel posts made by
    // the owner, the human team or other authorised tools are captured in
    // prospective publication history. A webhook setup failure does not block
    // the connection; coverage stays unreliable/manual until it is verified.
    let trackingConfigured = false
    try {
      const tracking = await ensureTelegramWebhookForAccount(account.id, { botToken })
      trackingConfigured = tracking.trackingConfigured
    } catch (error) {
      console.error('Telegram webhook setup failed:', safeError(error))
    }

    return NextResponse.json({
      success: true,
      account,
      bot: connection.bot.username ? `@${connection.bot.username}` : null,
      privateChannel: !connection.chat.username,
      trackingConfigured,
    })
  } catch (error) {
    if (error instanceof TelegramApiError) {
      const status = error.retryAfter ? 429 : 400
      return NextResponse.json({ error: error.message }, { status })
    }
    console.error('Telegram connect failed:', safeError(error))
    return NextResponse.json({ error: 'Could not verify the Telegram channel. Try again.' }, { status: 502 })
  }
}
