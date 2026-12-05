// Telegram acceptance run through the real UI, publisher and scheduled worker.
// Local fixtures: fake Cloudinary on :4310, fake Telegram API on :4320 and the
// app on :3160 with PUBLISH_DRY_RUN=false (only Telegram is selected in the UI).
// Run: source scripts/pw-env.sh && node scripts/e2e-telegram.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_TELEGRAM_EMAIL || 'tg-e2e@example.test'
const TOKEN = '123456789:AAHtestTokenForUnitTestsOnly_123'
const REVOKED = '999999:AAHrevokedTokenForUnitTestsOnly_12'
const PUBLIC = '@postify_channel'
const PRIVATE = '-1005555555555'
const TELEGRAM_LOG = '/tmp/opencode/fake-telegram.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

function telegramCalls() {
  return readFileSync(TELEGRAM_LOG, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

const videoBytes = readFileSync('/tmp/opencode/sample.mp4')
const imageBytes = readFileSync('/tmp/opencode/sample.jpg')

async function login(page) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
  await page.fill('input[type=email]', EMAIL)
  await page.fill('input[type=password]', 'dev')
  await Promise.all([
    page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 30_000 }),
    page.click('button[type=submit]'),
  ])
}

async function stubCloudinaryDelivery(page) {
  await page.route('https://res.cloudinary.com/**', async route => {
    const isVideo = route.request().url().includes('/video/upload/')
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': isVideo ? 'video/mp4' : 'image/jpeg',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      },
      body: isVideo ? videoBytes : imageBytes,
    })
  })
}

async function gotoCompose(page) {
  await page.goto(`${BASE}/compose`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=Media', { timeout: 30_000 })
  await page.waitForSelector('text=Telegram', { timeout: 30_000 })
}

async function publishButton(page) {
  return page.getByRole('button', { name: /Publish Now/ })
}

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const pageErrors = []
page.on('pageerror', error => pageErrors.push(String(error)))
await stubCloudinaryDelivery(page)
await login(page)

// ── A. Connect flow ─────────────────────────────────────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Telegram', { timeout: 30_000 })
// The platform card is the nearest ancestor that contains a connect button.
const telegramCard = page.getByText('Telegram', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
assert.match(await telegramCard.innerText(), /Telegram/)
await telegramCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=Connect Telegram', { timeout: 20_000 })

const instructions = await page.locator('body').innerText()
assert.match(instructions, /BotFather/)
assert.match(instructions, /Post Messages/)
log('connect page explains BotFather + Post Messages setup')

async function attemptConnect(botToken, channel) {
  await page.goto(`${BASE}/accounts/connect/telegram`, { waitUntil: 'domcontentloaded' })
  await page.locator('input[type=password]').fill(botToken)
  await page.locator('input[type=text]').fill(channel)
  await page.getByRole('button', { name: /Connect channel/ }).click()
  await page.waitForFunction(() => {
    const body = document.body.innerText
    return body.includes('Verifying…') === false && (body.includes('failed') || body.includes('rejected') || body.includes('could not') || body.includes('not a channel') || body.includes('does not look') || body.includes('not allowed') || body.includes('Only Telegram channels') || body.includes('Enter the channel'))
  }, null, { timeout: 20_000 })
  return page.locator('body').innerText()
}

assert.match(await attemptConnect('not-a-token', PUBLIC), /does not look like a Telegram bot token/)
log('invalid bot token is rejected with an actionable message')

assert.match(await attemptConnect(REVOKED, PUBLIC), /rejected the bot token/)
log('revoked bot token is rejected by the provider')

assert.match(await attemptConnect(TOKEN, '@no_rights'), /not a channel administrator/)
log('missing channel administrator rights are explained')

assert.match(await attemptConnect(TOKEN, 'not a channel!'), /Enter the channel @username/)
log('invalid channel identifier is rejected before any call')

const connectStarted = Date.now()
await page.goto(`${BASE}/accounts/connect/telegram`, { waitUntil: 'domcontentloaded' })
await page.locator('input[type=password]').fill(TOKEN)
await page.locator('input[type=text]').fill(PUBLIC)
await Promise.all([
  page.waitForURL(url => url.pathname === '/accounts', { timeout: 30_000 }),
  page.getByRole('button', { name: /Connect channel/ }).click(),
])
timings.connectMs = Date.now() - connectStarted
await page.waitForSelector('text=Postify Channel', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /@postify_channel/)
log('public channel connected and listed', `${timings.connectMs}ms`)

await page.goto(`${BASE}/accounts/connect/telegram`, { waitUntil: 'domcontentloaded' })
await page.locator('input[type=password]').fill(TOKEN)
await page.locator('input[type=text]').fill(PRIVATE)
await Promise.all([
  page.waitForURL(url => url.pathname === '/accounts', { timeout: 30_000 }),
  page.getByRole('button', { name: /Connect channel/ }).click(),
])
await page.waitForSelector('text=Private Channel', { timeout: 20_000 })
log('second (private) channel connected — multiple destinations supported')

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => document.body.innerText.includes('Healthy'), null, { timeout: 30_000 })
assert.match(await page.locator('body').innerText(), /Postify Channel[\s\S]{0,80}Healthy/)
log('connection health reports the channel healthy')

// ── B. Publishing from the composer ─────────────────────────────────────────
async function selectChannel(page, name, expected = '1/2 selected') {
  await gotoCompose(page)
  await page.getByText(name, { exact: true }).first().click()
  await page.getByText(expected, { exact: true }).first().waitFor({ timeout: 15_000 })
}

await selectChannel(page, 'Postify Channel')
await page.locator('textarea').first().fill('Telegram text e2e')
const publishStarted = Date.now()
await (await publishButton(page)).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
timings.publishMs = Date.now() - publishStarted
let sent = telegramCalls().filter(c => c.method === 'sendMessage').at(-1)
assert.equal(sent.body.chat_id, '-1001234567890')
assert.equal(sent.body.text, 'Telegram text e2e')
log('text publish → sendMessage', `${timings.publishMs}ms`)

await selectChannel(page, 'Postify Channel')
const uploadStarted = Date.now()
await page.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
timings.imageUploadMs = Date.now() - uploadStarted
await page.locator('textarea').first().fill('Telegram photo e2e')
await (await publishButton(page)).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
sent = telegramCalls().filter(c => c.method === 'sendPhoto').at(-1)
assert.equal(sent.body.caption, 'Telegram photo e2e')
assert.match(sent.body.photo, /^https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/v\d+\/postify\/[^/]+\/[0-9a-f-]+-\d+\.jpg$/)
log('single photo → sendPhoto with caption')

await selectChannel(page, 'Postify Channel')
await page.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
await page.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForFunction(() => document.querySelectorAll('img[src^="https://res.cloudinary.com/demo/image/upload/"]').length === 2, null, { timeout: 60_000 })
await page.locator('textarea').first().fill('Telegram album e2e')
await (await publishButton(page)).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
sent = telegramCalls().filter(c => c.method === 'sendMediaGroup').at(-1)
assert.equal(sent.body.media.length, 2)
assert.equal(sent.body.media[0].caption, 'Telegram album e2e')
assert.ok(sent.body.media.every(item => item.type === 'photo'))
log('two photos → sendMediaGroup (caption on the first item)')

await selectChannel(page, 'Postify Channel')
await page.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.mp4')
await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
const preview = page.locator('video[src^="https://res.cloudinary.com/demo/video/upload/"]').first()
const readyState = await preview.evaluate(v => new Promise(resolve => {
  if (v.readyState >= 1) return resolve(v.readyState)
  v.addEventListener('loadedmetadata', () => resolve(v.readyState), { once: true })
}))
assert.ok(readyState >= 1)
await page.locator('textarea').first().fill('Telegram video e2e')
await (await publishButton(page)).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
sent = telegramCalls().filter(c => c.method === 'sendVideo').at(-1)
assert.equal(sent.body.caption, 'Telegram video e2e')
assert.match(sent.body.video, /\.mp4$/)
log('video → sendVideo with a playable preview')

// Caption and text limits are surfaced before submission.
await selectChannel(page, 'Postify Channel')
await page.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
await page.locator('textarea').first().fill('a'.repeat(1100))
await page.waitForSelector('text=/1024 caption characters/', { timeout: 15_000 })
assert.match(await page.locator('body').innerText(), /Fix issues above first/)
log('media caption limit blocks submission with a clear message')

await page.locator('button[aria-label="Remove image"]').first().click()
await page.locator('textarea').first().fill('a'.repeat(4100))
await page.waitForSelector('text=/4096 characters/', { timeout: 15_000 })
assert.match(await page.locator('body').innerText(), /Fix issues above first/)
log('text limit blocks submission with a clear message')

// ── C. Links: public channel only ───────────────────────────────────────────
await gotoCompose(page)
await page.getByText('Postify Channel', { exact: true }).first().click()
await page.getByText('Private Channel', { exact: true }).first().click()
await page.getByText('2/2 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
await page.locator('textarea').first().fill('Telegram links e2e')
await (await publishButton(page)).click()
await page.waitForSelector('text=/Published to all 2 destinations/', { timeout: 60_000 })
const publicMessage = telegramCalls().filter(c => c.method === 'sendMessage' && c.body.chat_id === '-1001234567890').at(-1)
const privateMessage = telegramCalls().filter(c => c.method === 'sendMessage' && c.body.chat_id === PRIVATE).at(-1)
assert.ok(publicMessage && privateMessage)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await page.getByText('Telegram links e2e', { exact: true }).first().waitFor({ timeout: 30_000 })
await page.getByText('Telegram links e2e', { exact: true }).first().click()
await page.waitForSelector('text=Postify Channel', { timeout: 15_000 })
const historyText = await page.locator('body').innerText()
const link = await page.locator('a', { hasText: 'View publication' }).first().getAttribute('href')
assert.match(String(link), /^https:\/\/t\.me\/postify_channel\/\d+$/)
assert.match(historyText, /Private Channel[\s\S]{0,160}Publication ID/)
log('public channel gets a t.me link, the private channel shows the message id only')

// ── D. Provider failure surfaces in History ─────────────────────────────────
await selectChannel(page, 'Postify Channel')
await page.locator('textarea').first().fill('Telegram failure e2e #forbidden')
await (await publishButton(page)).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 60_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await page.getByText('Telegram failure e2e #forbidden', { exact: true }).first().waitFor({ timeout: 30_000 })
await page.getByText('Telegram failure e2e #forbidden', { exact: true }).first().click()
await page.waitForFunction(() => document.body.innerText.includes('administrator with the "Post Messages" permission'), null, { timeout: 15_000 })
log('provider permission failure is stored and shown in History')

// ── E. Scheduled publish executes through the worker ────────────────────────
await selectChannel(page, 'Postify Channel')
await page.locator('textarea').first().fill('Telegram scheduled e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Telegram scheduled e2e', { timeout: 30_000 })
log('scheduled Telegram post is queued')

const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Telegram scheduled e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled Telegram post should leave the queue')
assert.ok(telegramCalls().some(c => c.method === 'sendMessage' && c.body.text === 'Telegram scheduled e2e'))
log('scheduled post executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await page.getByText('Telegram scheduled e2e', { exact: true }).first().waitFor({ timeout: 30_000 })
log('scheduled publish appears in History')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── F. Mobile ───────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await mobile.getByText('Postify Channel', { exact: true }).first().click()
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.locator('input[type=file]').setInputFiles('/tmp/opencode/sample.mp4')
await mobile.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
await mobile.locator('textarea').first().fill('Telegram mobile e2e')
const mobilePublish = await publishButton(mobile)
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
log('mobile: channel selection, video preview, publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
