// Local stand-in for the Telegram Bot API, used by the browser acceptance run
// when no real bot token/channel is available. Implements only the methods
// Postify calls and records every request for assertions.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

const PORT = Number(process.env.FAKE_TELEGRAM_PORT || 4320)
const LOG = process.env.FAKE_TELEGRAM_LOG || '/tmp/opencode/fake-telegram.log'
writeFileSync(LOG, '')
let nextMessageId = 100

const PUBLIC_CHANNEL = { id: -1001234567890, type: 'channel', title: 'Postify Channel', username: 'postify_channel' }
const LOCKED_CHANNEL = { id: -1009999999999, type: 'channel', title: 'Locked Channel', username: 'no_rights' }
const PRIVATE_CHANNEL = { id: -1005555555555, type: 'channel', title: 'Private Channel' }
const CHANNELS = {
  '@postify_channel': PUBLIC_CHANNEL,
  '-1001234567890': PUBLIC_CHANNEL,
  '@no_rights': LOCKED_CHANNEL,
  '-1009999999999': LOCKED_CHANNEL,
  '-1005555555555': PRIVATE_CHANNEL,
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') return reply(res, 405, { ok: false, error_code: 405, description: 'Method not allowed' })
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  let body = {}
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { /* keep {} */ }

  const match = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname.match(/^\/bot([^/]+)\/([A-Za-z]+)$/)
  if (!match) return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' })
  const method = match[2]
  appendFileSync(LOG, JSON.stringify({ method, at: new Date().toISOString(), body }) + '\n')

  // A token whose bot id starts with 999999 simulates a revoked token.
  if (match[1].startsWith('999999:')) return reply(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' })
  if (method === 'getMe') {
    return reply(res, 200, { ok: true, result: { id: 123456789, is_bot: true, username: 'postify_test_bot', first_name: 'Postify' } })
  }
  if (method === 'getChat') {
    const chat = CHANNELS[String(body.chat_id ?? '')]
    if (!chat) return reply(res, 400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' })
    return reply(res, 200, { ok: true, result: chat })
  }
  if (method === 'getChatMember') {
    if (String(body.chat_id) === String(CHANNELS['@no_rights'].id)) {
      return reply(res, 200, { ok: true, result: { status: 'member', user: { id: 123456789, is_bot: true } } })
    }
    return reply(res, 200, {
      ok: true,
      result: { status: 'administrator', can_post_messages: true, user: { id: 123456789, is_bot: true } },
    })
  }
  if (['sendMessage', 'sendPhoto', 'sendVideo', 'sendMediaGroup'].includes(method)) {
    const text = String(body.text ?? body.caption ?? '')
    if (text.includes('#forbidden')) {
      return reply(res, 403, { ok: false, error_code: 403, description: 'Forbidden: not enough rights to send text messages to the chat' })
    }
    if (text.includes('#ratelimit')) {
      return reply(res, 429, { ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 } })
    }
    if (method === 'sendMediaGroup') {
      const count = Array.isArray(body.media) ? body.media.length : 0
      return reply(res, 200, {
        ok: true,
        result: Array.from({ length: count }, () => ({ message_id: nextMessageId++ })),
      })
    }
    return reply(res, 200, { ok: true, result: { message_id: nextMessageId++ } })
  }
  return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake telegram listening on http://127.0.0.1:${PORT}`)
})
