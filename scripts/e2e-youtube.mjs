// YouTube acceptance run through the real UI, OAuth callback, publisher and
// scheduled worker. Local fixtures: fake Cloudinary :4310, fake Telegram :4320,
// fake Google OAuth + YouTube API :4340, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-youtube.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_YOUTUBE_EMAIL || 'yt-e2e@example.test'
const YOUTUBE_LOG = '/tmp/opencode/fake-youtube.log'
const TELEGRAM_LOG = '/tmp/opencode/fake-telegram.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = path => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const ytEntries = kind => readLog(YOUTUBE_LOG).filter(entry => entry.kind === kind)
const ytInits = () => ytEntries('upload-init')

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
      headers: { 'content-type': isVideo ? 'video/mp4' : 'image/jpeg', 'cache-control': 'no-store' },
      body: isVideo ? videoBytes : imageBytes,
    })
  })
}

async function gotoCompose(page) {
  await page.goto(`${BASE}/compose`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=Media', { timeout: 30_000 })
  await page.waitForSelector('text=YouTube', { timeout: 30_000 })
}

async function attachVideo(page) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.mp4')
  await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
}

async function selectYouTube(page, accountName, expected) {
  await page.getByText(accountName, { exact: true }).first().click()
  await page.getByText(expected, { exact: true }).first().waitFor({ timeout: 15_000 })
}

async function fillYouTube(page, index, { title, category = '22', visibility = 'private', playlist = '' }) {
  await page.getByLabel('YouTube title').nth(index).fill(title)
  await page.getByLabel('YouTube category').nth(index).selectOption(category)
  await page.getByLabel('YouTube visibility').nth(index).selectOption(visibility)
  if (playlist) {
    await page.getByLabel('YouTube playlist').nth(index).selectOption(playlist)
  }
}

async function expandHistory(page, label) {
  await page.getByText(label, { exact: true }).first().waitFor({ timeout: 30_000 })
  await page.getByText(label, { exact: true }).first().click()
}

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const pageErrors = []
page.on('pageerror', error => pageErrors.push(String(error)))
await stubCloudinaryDelivery(page)
await login(page)

// ── A. OAuth consent, denial and channel retrieval ─────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=YouTube', { timeout: 30_000 })
const youtubeCard = page.getByText('YouTube', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
await youtubeCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=fixture consent', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /youtube\.upload/)
await page.getByRole('link', { name: 'Deny' }).click()
await page.waitForSelector('text=/YouTube connection was cancelled/', { timeout: 20_000 })
log('Google consent denial returns a clear error')

const connectStarted = Date.now()
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.getByText('YouTube', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
  .getByRole('button', { name: /\+ Connect/ }).click()
await page.getByRole('link', { name: 'Allow', exact: true }).click()
await page.waitForSelector('text=Postify YouTube', { timeout: 30_000 })
timings.connectMs = Date.now() - connectStarted
assert.match(await page.locator('body').innerText(), /Second YouTube/)
log('OAuth connects one Google account to multiple YouTube channels', `${timings.connectMs}ms`)

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => {
  const text = document.body.innerText
  return text.includes('Postify YouTube') && text.includes('Healthy')
}, null, { timeout: 40_000 })
log('connection health verifies the YouTube channels')

// ── B. Composer only shows YouTube fields for YouTube ─────────────────────
await gotoCompose(page)
assert.doesNotMatch(await page.locator('body').innerText(), /youtube videos/i)
log('ordinary social composition is unchanged without a YouTube channel')

await page.getByText('YouTube', { exact: true }).first().click()
await page.getByText('2/2 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
assert.match(await page.locator('body').innerText(), /youtube videos/i)
await attachVideo(page)
await page.waitForSelector('text=/Add a video title for this YouTube channel/', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /Fix issues above first/)
log('video metadata is required before publishing')

// ── C. Two channels, private + unlisted, description fallback ─────────────
await page.locator('textarea').first().fill('Shared caption description')
await fillYouTube(page, 0, { title: 'Private video e2e' })
await fillYouTube(page, 1, { title: 'Shorts e2e', visibility: 'unlisted' })
await page.getByRole('button', { name: /Add #Shorts to the title/ }).nth(1).click()
assert.match(await page.getByLabel('YouTube title').nth(1).inputValue(), /#Shorts/)
const publishStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 2 destinations/', { timeout: 120_000 })
timings.publishMs = Date.now() - publishStarted
let inits = ytInits().slice(-2)
assert.deepEqual(inits.map(entry => entry.snippet.title).sort(), ['Private video e2e', 'Shorts e2e #Shorts'])
assert.equal(inits.find(entry => entry.snippet.title === 'Private video e2e').status.privacyStatus, 'private')
assert.equal(inits.find(entry => entry.snippet.title === 'Shorts e2e #Shorts').status.privacyStatus, 'unlisted')
assert.equal(inits.find(entry => entry.snippet.title === 'Private video e2e').snippet.description, 'Shared caption description')
assert.ok(ytEntries('upload-put').some(entry => /^bytes [1-9]/.test(String(entry.range))), 'upload resumed after a 308')
log('two channels uploaded (private + unlisted) and the interrupted upload resumed', `${timings.publishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Shared caption description')
const historyText = await page.locator('body').innerText()
assert.match(historyText, /Uploaded to YouTube/)
assert.match(historyText, /Private/)
assert.match(historyText, /Unlisted/)
const videoLinks = page.locator('a', { hasText: 'View video' })
assert.equal(await videoLinks.count(), 2)
assert.match(String(await videoLinks.first().getAttribute('href')), /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/)
log('history distinguishes private/unlisted videos and links to them')

// ── D. Public video, description fallback and playlist ─────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await attachVideo(page)
await page.locator('textarea').first().fill('Public caption description')
await fillYouTube(page, 0, { title: 'Public video e2e', visibility: 'public', playlist: 'PLfixture123456' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
const publicInit = ytInits().at(-1)
assert.equal(publicInit.snippet.title, 'Public video e2e')
assert.equal(publicInit.snippet.description, 'Public caption description')
assert.equal(publicInit.status.privacyStatus, 'public')
assert.ok(ytEntries('playlist-item').some(entry => entry.playlistId === 'PLfixture123456'))
log('public visibility and playlist assignment applied')

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Public caption description')
assert.match(await page.locator('body').innerText(), /✓ Public/)
log('history reports the actual public visibility')

// ── E. Processing state is not reported as published ─────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await attachVideo(page)
await fillYouTube(page, 0, { title: 'Processing video #processing' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Processing video #processing')
assert.match(await page.locator('body').innerText(), /Uploaded to YouTube \(processing\)/)
assert.match(await page.locator('body').innerText(), /Processing/)
log('an accepted-but-processing upload is reported as processing, not public')

// ── F. Quota exhaustion surfaces in History ────────────────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await attachVideo(page)
await fillYouTube(page, 0, { title: 'Quota video #quota' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Quota video #quota')
await page.waitForFunction(() => document.body.innerText.includes('quota is exhausted'), null, { timeout: 15_000 })
log('quota exhaustion is stored with an actionable message')

// ── G. Thumbnail upload UI ─────────────────────────────────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await attachVideo(page)
const thumbnailInput = page.getByLabel('Upload thumbnail')
await thumbnailInput.setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
assert.match(await page.locator('body').innerText(), /Remove thumbnail/)
await page.getByRole('button', { name: 'Remove thumbnail' }).click()
await page.waitForFunction(() => !document.body.innerText.includes('Remove thumbnail'), null, { timeout: 10_000 })
log('custom thumbnail uploads with a preview and can be removed')

// ── H. Mixing YouTube with a social destination ────────────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await page.getByText('Postify Channel', { exact: true }).first().click()
await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
await attachVideo(page)
await page.locator('textarea').first().fill('Mixed caption')
await fillYouTube(page, 0, { title: 'Mixed video e2e' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 2 destinations/', { timeout: 120_000 })
assert.equal(ytInits().at(-1).snippet.title, 'Mixed video e2e')
assert.ok(readLog(TELEGRAM_LOG).some(entry => entry.method === 'sendVideo' && entry.body.caption === 'Mixed caption'))
log('one video publishes to YouTube and Telegram together')

// ── I. Scheduled YouTube publication ───────────────────────────────────────
await gotoCompose(page)
await selectYouTube(page, 'Postify YouTube', '1/2 selected')
await attachVideo(page)
await fillYouTube(page, 0, { title: 'Scheduled video e2e' })
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled video e2e', { timeout: 30_000 })
log('scheduled YouTube upload is queued and visible')

const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled video e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled YouTube upload should leave the queue')
assert.ok(ytInits().some(entry => entry.snippet.title === 'Scheduled video e2e'))
log('scheduled upload executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled video e2e')
assert.match(await page.locator('body').innerText(), /View video/)
log('scheduled video appears in History with a link')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── J. Mobile ───────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await selectYouTube(mobile, 'Postify YouTube', '1/2 selected')
await attachVideo(mobile)
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await fillYouTube(mobile, 0, { title: 'Mobile video e2e' })
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.equal(ytInits().at(-1).snippet.title, 'Mobile video e2e')
log('mobile: video upload and YouTube publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
