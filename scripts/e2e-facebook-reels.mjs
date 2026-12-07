// Facebook Reels acceptance run through the real UI and publisher.
// Fixtures: fake Meta :4350, fake YouTube :4340, fake Telegram :4320,
// fake Cloudinary :4310, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-facebook-reels.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_FACEBOOK_EMAIL || 'fbreel-e2e@example.test'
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

const reelBytes = readFileSync('/tmp/opencode/sample-reel.mp4')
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
      body: isVideo ? reelBytes : imageBytes,
    })
  })
}

async function gotoCompose(page) {
  await page.goto(`${BASE}/compose`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=Media', { timeout: 30_000 })
  await page.waitForSelector('text=Facebook', { timeout: 30_000 })
}

async function selectFacebook(page, expected = '1/1 selected') {
  await page.getByText('Postify Page', { exact: true }).first().click()
  await page.getByText(expected, { exact: true }).first().waitFor({ timeout: 15_000 })
}

async function attachReel(page) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample-reel.mp4')
  await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
  await page.waitForSelector('text=/Detected 1080×1920/', { timeout: 30_000 })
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

// ── A. Reel format selector, resumed upload and publication ────────────────
await gotoCompose(page)
await selectFacebook(page)
await attachReel(page)
assert.match(await page.locator('body').innerText(), /facebook video format/i)
assert.equal(await page.getByLabel('Facebook Video format').isChecked(), true)
await page.getByLabel('Facebook Reel format').check()
assert.match(await page.locator('body').innerText(), /Reels need 9:16|9:16/i)
await page.locator('textarea').first().fill('Facebook Reel e2e')
const publishStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.reelPublishMs = Date.now() - publishStarted
const starts = metaEntries('fb-reel-start')
const finishes = metaEntries('fb-reel-finish')
assert.equal(starts.length, 1)
assert.equal(finishes.length, 1)
assert.equal(finishes[0].videoState, 'PUBLISHED')
assert.equal(finishes[0].description, 'Facebook Reel e2e')
const uploads = metaEntries('fb-reel-upload').filter(entry => entry.videoId === starts[0].videoId)
assert.equal(uploads.length, 2, 'interrupted transfer resumed')
assert.equal(uploads[0].offset, 0)
assert.ok(uploads[1].offset > 0)
log('Reel published after a resumed upload', `${timings.reelPublishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Facebook Reel e2e')
const historyText = await page.locator('body').innerText()
assert.match(historyText, /View Reel/)
const reelHref = await page.locator('a', { hasText: 'View Reel' }).first().getAttribute('href')
assert.match(String(reelHref), /^https:\/\/www\.facebook\.com\/reel\/[0-9]+$/)
log('history links to the canonical Facebook Reel')

// ── B. Processing stays visible, failure is reported ───────────────────────
await gotoCompose(page)
await selectFacebook(page)
await attachReel(page)
await page.getByLabel('Facebook Reel format').check()
await page.locator('textarea').first().fill('#processing Reel e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, '#processing Reel e2e')
assert.match(await page.locator('body').innerText(), /Uploaded to Facebook \(processing\)/)
assert.match(await page.locator('body').innerText(), /Processing/)
log('a processing Reel is not reported as fully published')

await gotoCompose(page)
await selectFacebook(page)
await attachReel(page)
await page.getByLabel('Facebook Reel format').check()
await page.locator('textarea').first().fill('#fail Reel e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, '#fail Reel e2e')
await page.waitForFunction(() => document.body.innerText.includes('could not process the Reel'), null, { timeout: 15_000 })
log('processing failure is stored with the provider reason')

// ── C. Existing Facebook formats still work ────────────────────────────────
await gotoCompose(page)
await selectFacebook(page)
await page.locator('textarea').first().fill('Facebook text e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
assert.ok(metaEntries('fb-native').some(entry => entry.action === 'feed'))
log('Facebook text publishing unchanged')

await gotoCompose(page)
await selectFacebook(page)
await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
await page.locator('textarea').first().fill('Facebook image e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
assert.ok(metaEntries('fb-native').some(entry => entry.action === 'photos'))
log('Facebook image publishing unchanged')

await gotoCompose(page)
await selectFacebook(page)
await attachReel(page)
assert.equal(await page.getByLabel('Facebook Video format').isChecked(), true)
await page.locator('textarea').first().fill('Facebook native video e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
assert.ok(metaEntries('fb-native').some(entry => entry.action === 'videos' && entry.hasFileUrl))
log('Facebook native video publishing unchanged')

// ── D. One video to Facebook Reel, Instagram Reel, YouTube and Telegram ────
await gotoCompose(page)
await selectFacebook(page)
await page.getByText('Postify IG Reels', { exact: true }).first().click()
await page.getByText('Postify YouTube', { exact: true }).first().click()
await page.getByText('Postify Channel', { exact: true }).first().click()
await attachReel(page)
await page.getByLabel('Facebook Reel format').check()
await page.locator('textarea').first().fill('Mixed Reel caption')
await page.getByLabel('YouTube title').first().fill('Mixed YouTube video')
await page.getByLabel('YouTube category').first().selectOption('22')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 4 destinations/', { timeout: 180_000 })
assert.ok(metaEntries('fb-reel-finish').some(entry => entry.description === 'Mixed Reel caption'))
assert.ok(metaEntries('container').some(entry => entry.mediaType === 'REELS' && entry.caption === 'Mixed Reel caption'))
assert.ok(readLog(TELEGRAM_LOG).some(entry => entry.method === 'sendVideo' && entry.body.caption === 'Mixed Reel caption'))
assert.ok(readLog(YOUTUBE_LOG).some(entry => entry.kind === 'upload-init' && entry.snippet.title === 'Mixed YouTube video'))
log('one video distributed to Facebook Reel, Instagram Reel, YouTube and Telegram')

// ── E. Scheduled Reel ──────────────────────────────────────────────────────
await gotoCompose(page)
await selectFacebook(page)
await attachReel(page)
await page.getByLabel('Facebook Reel format').check()
await page.locator('textarea').first().fill('Scheduled Facebook Reel e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled Facebook Reel e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled Facebook Reel e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled Reel should leave the queue')
assert.ok(metaEntries('fb-reel-finish').some(entry => entry.description === 'Scheduled Facebook Reel e2e'))
log('scheduled Reel executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled Facebook Reel e2e')
assert.match(await page.locator('body').innerText(), /View Reel/)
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
await selectFacebook(mobile)
await attachReel(mobile)
await mobile.getByLabel('Facebook Reel format').check()
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.locator('textarea').first().fill('Mobile Facebook Reel e2e')
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.ok(metaEntries('fb-reel-finish').some(entry => entry.description === 'Mobile Facebook Reel e2e'))
log('mobile: Reel selection, upload and publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
