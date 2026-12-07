// TikTok acceptance run through the real UI, OAuth callback and publisher.
// Fixtures: fake TikTok :4360, fake Meta :4350, YouTube :4340, Telegram :4320,
// Cloudinary :4310, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-tiktok.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_TIKTOK_EMAIL || 'tiktok-e2e@example.test'
const TIKTOK_LOG = '/tmp/opencode/fake-tiktok.log'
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
const ttEntries = kind => readLog(TIKTOK_LOG).filter(entry => entry.kind === kind)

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
  await page.getByText('TikTok', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
}

async function selectTikTok(page) {
  await page.getByText('Postify Creator', { exact: true }).first().click()
  await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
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

// ── A. OAuth connect, denial and health ────────────────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=TikTok', { timeout: 30_000 })
const tiktokCard = page.getByText('TikTok', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
await tiktokCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=fixture authorization', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /video\.publish/)
await page.getByRole('link', { name: 'Deny' }).click()
await page.waitForSelector('text=/TikTok connection was cancelled/', { timeout: 20_000 })
log('TikTok consent denial returns a clear error')

await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.getByText('TikTok', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
  .getByRole('button', { name: /\+ Connect/ }).click()
await page.getByRole('link', { name: 'Allow', exact: true }).click()
await page.waitForSelector('text=Postify Creator', { timeout: 30_000 })
log('TikTok OAuth connects the creator account')

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => {
  const text = document.body.innerText
  return text.includes('Postify Creator') && text.includes('Healthy')
}, null, { timeout: 40_000 })
log('connection health verifies the TikTok creator')

// ── B. Direct Post with creator-specific settings ─────────────────────────
await gotoCompose(page)
await selectTikTok(page)
await attachReel(page)
assert.match(await page.locator('body').innerText(), /tiktok/i)
assert.equal(await page.getByLabel('TikTok delivery').inputValue(), 'direct')
await page.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
assert.equal(await page.getByLabel('TikTok allow duets').isDisabled(), true, 'creator disabled duets')
assert.equal(await page.getByLabel('TikTok allow duets').isChecked(), false)
await page.getByLabel('TikTok cover timestamp').fill('1')
await page.getByLabel('TikTok AI-generated').check()
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('TikTok direct e2e')
const directStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.directPublishMs = Date.now() - directStarted
const directInit = ttEntries('direct-init').at(-1)
assert.equal(directInit.title, 'TikTok direct e2e')
assert.equal(directInit.privacy, 'PUBLIC_TO_EVERYONE')
assert.equal(directInit.postInfo.disable_duet, true)
assert.equal(directInit.postInfo.is_aigc, true)
assert.equal(directInit.postInfo.video_cover_timestamp_ms, 1000)
const directUploads = ttEntries('upload').filter(entry => entry.publishId === directInit.publishId)
assert.equal(directUploads.length, 2, 'interrupted transfer retried')
log('Direct Post uploads, publishes and resumes an interrupted transfer', `${timings.directPublishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'TikTok direct e2e')
const directHistory = await page.locator('body').innerText()
assert.match(directHistory, /View TikTok/)
const tiktokHref = await page.locator('a', { hasText: 'View TikTok' }).first().getAttribute('href')
assert.equal(tiktokHref, 'https://www.tiktok.com/@postify_tt/video/7351234567890123456')
log('history links to the published TikTok video')

// ── C. Inbox upload is clearly awaiting creator action ────────────────────
await gotoCompose(page)
await selectTikTok(page)
await attachReel(page)
await page.getByLabel('TikTok delivery').selectOption('inbox')
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('TikTok inbox e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
assert.equal(ttEntries('inbox-init').at(-1).sourceInfo.source, 'FILE_UPLOAD')
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'TikTok inbox e2e')
const inboxHistory = await page.locator('body').innerText()
assert.match(inboxHistory, /Uploaded to TikTok — awaiting creator action/)
assert.match(inboxHistory, /Awaiting creator action/)
assert.match(inboxHistory, /Open TikTok → Inbox/)
assert.ok(!inboxHistory.includes('View TikTok'), 'no public link for inbox drafts')
log('inbox upload is reported as awaiting creator action')

// ── D. Provider rejection ─────────────────────────────────────────────────
await gotoCompose(page)
await selectTikTok(page)
await attachReel(page)
await page.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('TikTok #fail e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 120_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'TikTok #fail e2e')
await page.waitForFunction(() => document.body.innerText.includes('daily posting limit'), null, { timeout: 15_000 })
log('provider rejection is stored with an actionable message')

// ── E. One video to five destinations ────────────────────────────────────
await gotoCompose(page)
await selectTikTok(page)
await page.getByText('Postify Page', { exact: true }).first().click()
await page.getByText('Postify IG Reels', { exact: true }).first().click()
await page.getByText('Postify YouTube', { exact: true }).first().click()
await page.getByText('Postify Channel', { exact: true }).first().click()
await attachReel(page)
await page.getByLabel('Facebook Reel format').check()
await page.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('TikTok mixed e2e')
await page.getByLabel('YouTube title').first().fill('Mixed YouTube video')
await page.getByLabel('YouTube category').first().selectOption('22')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 5 destinations/', { timeout: 180_000 })
assert.ok(ttEntries('direct-init').some(entry => entry.title === 'TikTok mixed e2e'))
assert.ok(readLog(META_LOG).some(entry => entry.kind === 'fb-reel-finish' && entry.description === 'TikTok mixed e2e'))
assert.ok(readLog(META_LOG).some(entry => entry.kind === 'container' && entry.mediaType === 'REELS' && entry.caption === 'TikTok mixed e2e'))
assert.ok(readLog(YOUTUBE_LOG).some(entry => entry.kind === 'upload-init' && entry.snippet.title === 'Mixed YouTube video'))
assert.ok(readLog(TELEGRAM_LOG).some(entry => entry.method === 'sendVideo' && entry.body.caption === 'TikTok mixed e2e'))
log('one video distributed to TikTok, Facebook Reel, Instagram Reel, YouTube and Telegram')

// ── F. Scheduled TikTok post ──────────────────────────────────────────────
await gotoCompose(page)
await selectTikTok(page)
await attachReel(page)
await page.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('Scheduled TikTok e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled TikTok e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled TikTok e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled TikTok post should leave the queue')
assert.ok(ttEntries('direct-init').some(entry => entry.title === 'Scheduled TikTok e2e'))
log('scheduled TikTok post executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled TikTok e2e')
assert.match(await page.locator('body').innerText(), /View TikTok/)
log('scheduled TikTok post appears in History')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── G. Mobile ─────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await selectTikTok(mobile)
await attachReel(mobile)
await mobile.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
await mobile.getByLabel('TikTok consent').check()
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.locator('textarea').first().fill('Mobile TikTok e2e')
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.ok(ttEntries('direct-init').some(entry => entry.title === 'Mobile TikTok e2e'))
log('mobile: TikTok settings and publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
