// LinkedIn native video acceptance run through the real UI and publisher.
// Fixtures: fake LinkedIn :4370, Meta :4350, YouTube :4340, Telegram :4320,
// TikTok :4360, Cloudinary :4310, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-linkedin-video.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_LINKEDIN_EMAIL || 'linkedin-e2e@example.test'
const LI_LOG = '/tmp/opencode/fake-linkedin.log'
const META_LOG = '/tmp/opencode/fake-meta.log'
const YOUTUBE_LOG = '/tmp/opencode/fake-youtube.log'
const TELEGRAM_LOG = '/tmp/opencode/fake-telegram.log'
const TIKTOK_LOG = '/tmp/opencode/fake-tiktok.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = path => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const liEntries = kind => readLog(LI_LOG).filter(entry => entry.kind === kind)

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
  await page.getByText('LinkedIn', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
}

async function selectLinkedIn(page) {
  await page.getByText('LinkedIn E2E Member', { exact: true }).first().click()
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

// ── A. Native LinkedIn video ───────────────────────────────────────────────
await gotoCompose(page)
await selectLinkedIn(page)
await attachReel(page)
assert.match(await page.locator('body').innerText(), /linkedin video/i)
await page.getByLabel('LinkedIn video title').first().fill('LinkedIn video e2e')
await page.locator('textarea').first().fill('LinkedIn video caption')
const publishStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.videoPublishMs = Date.now() - publishStarted
const init = liEntries('init-video').at(-1)
assert.equal(init.owner, 'urn:li:person:member-e2e')
assert.ok(init.parts >= 1)
assert.equal(liEntries('upload').filter(entry => entry.path.includes(init.videoUrn)).length, init.parts)
assert.ok(liEntries('finalize').some(entry => entry.video === init.videoUrn))
const post = liEntries('post').at(-1)
assert.equal(post.body.content.media.id, init.videoUrn)
assert.equal(post.body.content.media.title, 'LinkedIn video e2e')
assert.equal(post.body.commentary, 'LinkedIn video caption')
log('native video uploaded, finalized, processed and posted', `${timings.videoPublishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'LinkedIn video caption')
const href = await page.locator('a', { hasText: 'View publication' }).first().getAttribute('href')
assert.match(String(href), /^https:\/\/www\.linkedin\.com\/feed\/update\/urn:li:(share|ugcPost):[0-9]+\/$/)
log('history links to the LinkedIn post')

// ── B. Text and image regression ──────────────────────────────────────────
await gotoCompose(page)
await selectLinkedIn(page)
await page.locator('textarea').first().fill('LinkedIn text e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
const textPost = liEntries('post').at(-1)
assert.equal(textPost.body.commentary, 'LinkedIn text e2e')
assert.equal(textPost.body.content, undefined)
log('LinkedIn text publishing unchanged')

await gotoCompose(page)
await selectLinkedIn(page)
await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
assert.doesNotMatch(await page.locator('body').innerText(), /linkedin video/i)
await page.locator('textarea').first().fill('LinkedIn image e2e')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
assert.ok(liEntries('init-image').length >= 1)
assert.match(String(liEntries('post').at(-1).body.content.media.id), /^urn:li:image:/)
log('LinkedIn image publishing unchanged')

// ── C. One video to six destinations ─────────────────────────────────────
await gotoCompose(page)
await selectLinkedIn(page)
await page.getByText('Postify Page', { exact: true }).first().click()
await page.getByText('Postify IG Reels', { exact: true }).first().click()
await page.getByText('Postify YouTube', { exact: true }).first().click()
await page.getByText('Postify Channel', { exact: true }).first().click()
await page.getByText('Postify Creator', { exact: true }).first().click()
await attachReel(page)
await page.getByLabel('LinkedIn video title').first().fill('Six destination LinkedIn')
await page.getByLabel('Facebook Reel format').check()
await page.getByLabel('TikTok privacy').selectOption('PUBLIC_TO_EVERYONE')
await page.getByLabel('TikTok consent').check()
await page.locator('textarea').first().fill('Six destination e2e')
await page.getByLabel('YouTube title').first().fill('Six destination YouTube')
await page.getByLabel('YouTube category').first().selectOption('22')
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 6 destinations/', { timeout: 240_000 })
assert.ok(liEntries('post').some(entry => entry.body.commentary === 'Six destination e2e'))
assert.ok(readLog(META_LOG).some(entry => entry.kind === 'fb-reel-finish' && entry.description === 'Six destination e2e'))
assert.ok(readLog(META_LOG).some(entry => entry.kind === 'container' && entry.mediaType === 'REELS' && entry.caption === 'Six destination e2e'))
assert.ok(readLog(YOUTUBE_LOG).some(entry => entry.kind === 'upload-init' && entry.snippet.title === 'Six destination YouTube'))
assert.ok(readLog(TELEGRAM_LOG).some(entry => entry.method === 'sendVideo' && entry.body.caption === 'Six destination e2e'))
assert.ok(readLog(TIKTOK_LOG).some(entry => entry.kind === 'direct-init' && entry.title === 'Six destination e2e'))
log('one video distributed to LinkedIn, Facebook Reel, Instagram Reel, YouTube, Telegram and TikTok')

// ── D. Scheduled LinkedIn video ─────────────────────────────────────────
await gotoCompose(page)
await selectLinkedIn(page)
await attachReel(page)
await page.getByLabel('LinkedIn video title').first().fill('Scheduled LinkedIn video')
await page.locator('textarea').first().fill('Scheduled LinkedIn video e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled LinkedIn video e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled LinkedIn video e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled LinkedIn video should leave the queue')
assert.ok(liEntries('post').some(entry => entry.body.commentary === 'Scheduled LinkedIn video e2e'))
log('scheduled LinkedIn video executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled LinkedIn video e2e')
assert.match(await page.locator('body').innerText(), /View publication/)
log('scheduled LinkedIn video appears in History')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── E. Mobile ─────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await selectLinkedIn(mobile)
await attachReel(mobile)
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.getByLabel('LinkedIn video title').first().fill('Mobile LinkedIn video')
await mobile.locator('textarea').first().fill('Mobile LinkedIn video e2e')
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.ok(liEntries('post').some(entry => entry.body.commentary === 'Mobile LinkedIn video e2e'))
log('mobile: LinkedIn native video publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
