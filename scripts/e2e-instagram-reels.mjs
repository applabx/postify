// Instagram Reels acceptance run through the real UI and publisher.
// Fixtures: fake Meta Graph :4350, fake YouTube :4340, fake Telegram :4320,
// fake Cloudinary :4310, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-instagram-reels.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_INSTAGRAM_EMAIL || 'ig-e2e@example.test'
const META_LOG = '/tmp/opencode/fake-meta.log'
const YOUTUBE_LOG = '/tmp/opencode/fake-youtube.log'
const TELEGRAM_LOG = '/tmp/opencode/fake-telegram.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = path => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const metaEntries = kind => readLog(META_LOG).filter(entry => entry.kind === kind)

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
  await page.waitForSelector('text=Instagram', { timeout: 30_000 })
}

async function selectInstagram(page) {
  await page.getByText('Postify IG Reels', { exact: true }).first().click()
  await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
}

async function attachVideo(page, { waitMetadata = true } = {}) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.mp4')
  await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
  if (waitMetadata) await page.waitForSelector('text=/Detected 640×360/', { timeout: 30_000 })
}

async function attachImage(page, index = 0) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.jpg')
  await page.waitForFunction(count => document.querySelectorAll('img[src^="https://res.cloudinary.com/demo/image/upload/"]').length >= count, index + 1, { timeout: 60_000 })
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

// ── A. Reels UI and successful publication ─────────────────────────────────
await gotoCompose(page)
await selectInstagram(page)
await attachVideo(page)
assert.match(await page.locator('body').innerText(), /instagram reels/i)
const shareToFeed = page.getByLabel('Share Reel to feed')
assert.equal(await shareToFeed.isChecked(), true)
await shareToFeed.uncheck()

const coverInput = page.getByLabel('Upload Reel cover')
await coverInput.setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
await page.getByRole('button', { name: 'Remove Reel cover' }).click()
await page.waitForFunction(() => !document.body.innerText.includes('Remove Reel cover'), null, { timeout: 10_000 })
log('Reels panel shows detected metadata, share-to-feed and cover upload/removal')

await page.locator('textarea').first().fill('Reels caption e2e')
const publishStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.reelsPublishMs = Date.now() - publishStarted
const reelContainer = metaEntries('container').filter(entry => entry.mediaType === 'REELS').at(-1)
assert.equal(reelContainer.caption, 'Reels caption e2e')
assert.equal(reelContainer.shareToFeed, false)
const reelStatuses = metaEntries('status').filter(entry => entry.containerId === reelContainer.containerId)
assert.ok(reelStatuses.length >= 2, 'container processed through polling')
const reelPublish = metaEntries('publish').filter(entry => entry.containerId === reelContainer.containerId)
assert.equal(reelPublish.length, 1)
log('Reel published after processing', `${timings.reelsPublishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Reels caption e2e')
assert.match(await page.locator('body').innerText(), /Published to 1/)
const publicationHref = await page.locator('a', { hasText: 'View publication' }).first().getAttribute('href')
assert.match(String(publicationHref), /\/api\/posts\/.+\/publication\?target=/)
const redirect = await page.request.get(`${BASE}${publicationHref}`, { maxRedirects: 0, failOnStatusCode: false })
assert.ok([301, 302, 307, 308].includes(redirect.status()), `redirect status ${redirect.status()}`)
assert.match(String(redirect.headers().location), /^https:\/\/www\.instagram\.com\/reel\/[A-Za-z0-9_-]+\/?$/)
log('history resolves the canonical Instagram Reel link')

// ── B. Image and carousel regression ───────────────────────────────────────
await gotoCompose(page)
await selectInstagram(page)
await attachImage(page)
assert.doesNotMatch(await page.locator('body').innerText(), /instagram reels/i)
await page.locator('textarea').first().fill('Image post e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
const imageContainer = metaEntries('container').filter(entry => entry.mediaType === 'IMAGE').at(-1)
assert.ok(imageContainer)
log('single image publishing still works')

await gotoCompose(page)
await selectInstagram(page)
await attachImage(page)
await attachImage(page, 1)
await page.locator('textarea').first().fill('Carousel e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
const carousel = metaEntries('container').filter(entry => entry.mediaType === 'CAROUSEL').at(-1)
assert.equal(carousel.children.length, 2)
assert.equal(metaEntries('container').filter(entry => entry.isCarouselItem && entry.kind === 'container').length >= 2, true)
log('image carousel publishing still works')

// ── C. Processing timeout handling ─────────────────────────────────────────
await gotoCompose(page)
await selectInstagram(page)
await attachVideo(page)
await page.locator('textarea').first().fill('#processing Reels timeout e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, '#processing Reels timeout e2e')
await page.waitForFunction(() => document.body.innerText.includes('still processing'), null, { timeout: 15_000 })
const timeoutContainer = metaEntries('container').filter(entry => entry.mediaType === 'REELS' && entry.caption.includes('#processing')).at(-1)
assert.equal(metaEntries('publish').filter(entry => entry.containerId === timeoutContainer.containerId).length, 0)
log('processing timeout is reported truthfully and never published')

// ── D. One video to Instagram, YouTube and Telegram ───────────────────────
await gotoCompose(page)
await selectInstagram(page)
await page.getByText('YouTube', { exact: true }).first().click()
await page.getByText('Postify Channel', { exact: true }).first().click()
await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
await attachVideo(page)
await page.locator('textarea').first().fill('Mixed video caption')
await page.getByLabel('YouTube title').first().fill('Mixed YouTube video')
await page.getByLabel('YouTube category').first().selectOption('22')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 3 destinations/', { timeout: 180_000 })
assert.ok(metaEntries('container').some(entry => entry.mediaType === 'REELS' && entry.caption === 'Mixed video caption'))
assert.ok(readLog(TELEGRAM_LOG).some(entry => entry.method === 'sendVideo' && entry.body.caption === 'Mixed video caption'))
assert.ok(readLog(YOUTUBE_LOG).some(entry => entry.kind === 'upload-init' && entry.snippet.title === 'Mixed YouTube video'))
log('one video distributed to Instagram, YouTube and Telegram')

// ── E. Scheduled Reel ──────────────────────────────────────────────────────
await gotoCompose(page)
await selectInstagram(page)
await attachVideo(page)
await page.locator('textarea').first().fill('Scheduled Reel e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled Reel e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled Reel e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled Reel should leave the queue')
assert.ok(metaEntries('container').some(entry => entry.mediaType === 'REELS' && entry.caption === 'Scheduled Reel e2e'))
log('scheduled Reel executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled Reel e2e')
assert.match(await page.locator('body').innerText(), /View publication/)
log('scheduled Reel appears in History')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── F. Mobile ───────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await selectInstagram(mobile)
await attachVideo(mobile)
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.locator('textarea').first().fill('Mobile Reel e2e')
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.ok(metaEntries('container').some(entry => entry.mediaType === 'REELS' && entry.caption === 'Mobile Reel e2e'))
log('mobile: Reel upload and publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
