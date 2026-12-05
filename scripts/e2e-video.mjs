// Browser acceptance run for Facebook native video through the real composer.
// Prereqs (local): fake Cloudinary on :4310, next server on :3160 with
//   CLOUDINARY_UPLOAD_ORIGIN=http://127.0.0.1:4310 CLOUDINARY_CLOUD_NAME=demo
//   ENABLE_DEV_AUTH=true PUBLISH_DRY_RUN=true
// Run: source scripts/pw-env.sh && node scripts/e2e-video.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_EMAIL || 'audit-qa@example.test'
const VIDEO = '/tmp/opencode/sample.mp4'
const IMAGE = '/tmp/opencode/sample.jpg'
const videoBytes = readFileSync(VIDEO)
const imageBytes = readFileSync(IMAGE)

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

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
    const url = route.request().url()
    const isVideo = url.includes('/video/upload/')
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
  await page.waitForSelector('text=Facebook', { timeout: 30_000 })
}

async function selectFacebook(page) {
  await page.getByText('QA FB Page 1', { exact: true }).first().click()
  await page.getByText('1/2 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
}

const publishButton = page => page.locator('button', { hasText: /Publish Now/ })

async function uploadVideo(page) {
  const started = Date.now()
  await page.locator('input[type=file]').setInputFiles(VIDEO)
  await page.waitForSelector('text=/Uploading…|Processing upload/…?', { timeout: 30_000 }).catch(() => {})
  await page.waitForSelector('video[src^="https://res.cloudinary.com/"]', { timeout: 120_000 })
  timings.videoUploadMs = Date.now() - started
  const preview = page.locator('video[src^="https://res.cloudinary.com/"]').first()
  await preview.evaluate(v => new Promise(resolve => {
    if (v.readyState >= 1) return resolve()
    v.addEventListener('loadedmetadata', () => resolve(), { once: true })
  }))
  return preview
}

const desktop = await chromium.launch()
const context = await desktop.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const pageErrors = []
page.on('pageerror', error => pageErrors.push(String(error)))
await stubCloudinaryDelivery(page)
await login(page)
log('login')

// ── A. text-only publish baseline ────────────────────────────────────────────
await gotoCompose(page)
await selectFacebook(page)
await page.fill('textarea', 'video e2e text baseline')
const textPublishEnabled = await publishButton(page).isEnabled()
assert.equal(textPublishEnabled, true)
await publishButton(page).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
log('text publish (dry run)')

// ── B. video upload, progress, preview ──────────────────────────────────────
await gotoCompose(page)
await selectFacebook(page)
const uploadStarted = Date.now()
const progressSeen = []
await page.exposeFunction('__progress', value => { progressSeen.push(value) })
await page.evaluate(() => {
  const observer = new MutationObserver(() => {
    const status = document.querySelector('[role=status]')
    if (status) window.__progress(String(status.textContent || ''))
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true })
})
const preview = await uploadVideo(page)
timings.uploadToPreviewMs = Date.now() - uploadStarted
const videoSrc = await preview.getAttribute('src')
assert.match(videoSrc, /^https:\/\/res\.cloudinary\.com\/demo\/video\/upload\/v\d+\/postify\/[A-Za-z0-9_-]+\/[0-9a-f-]+-\d+\.mp4$/)
log('video upload + canonical managed URL', videoSrc.replace(/postify\/[^/]+/, 'postify/<owner>'))

const readyState = await preview.evaluate(v => v.readyState)
assert.ok(readyState >= 1, `preview readyState ${readyState}`)
const hasControls = await preview.evaluate(v => v.controls)
assert.equal(hasControls, true)
const playback = await preview.evaluate(async v => {
  await v.play().catch(() => {})
  await new Promise(r => setTimeout(r, 400))
  const t = v.currentTime
  v.pause()
  return t
})
assert.ok(playback > 0, `playback currentTime ${playback}`)
timings.previewPlaybackMs = 400
log('video preview plays with controls', `readyState=${readyState} currentTime=${playback.toFixed(2)}s`)

// Upload completion must not look like a completed publication.
const bodyText = await page.locator('body').innerText()
assert.ok(!/Published to all/i.test(bodyText), 'upload must not report a publication')
assert.ok(progressSeen.length > 0, 'upload progress feedback should be visible')
log('upload shows progress and no false publication', `${progressSeen.length} progress updates`)

// Single-video compatibility feedback for a destination without video support.
await page.getByText('Bluesky', { exact: true }).first().click()
await page.waitForSelector('text=/video publishing is not available/i', { timeout: 15_000 })
const blockedText = await page.locator('body').innerText()
assert.match(blockedText, /Fix issues above first/)
assert.match(blockedText, /no video/)
log('incompatible destination is identified before submit')
await page.getByText('Bluesky', { exact: true }).first().click()
await page.waitForFunction(() => !document.body.innerText.includes('video publishing is not available'), null, { timeout: 15_000 })

// ── C. immediate video publish ──────────────────────────────────────────────
await page.fill('textarea', 'Facebook native video e2e caption')
const captionStarted = Date.now()
await publishButton(page).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 90_000 })
timings.publishRoundTripMs = Date.now() - captionStarted
log('immediate video publish (dry run)', `${timings.publishRoundTripMs}ms`)

// ── D. History shows the destination result ─────────────────────────────────
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await page.getByText('Facebook native video e2e caption', { exact: true }).first().waitFor({ timeout: 30_000 })
await page.getByText('Facebook native video e2e caption', { exact: true }).first().click()
await page.waitForSelector('text=QA FB Page 1', { timeout: 15_000 })
const historyText = await page.locator('body').innerText()
assert.match(historyText, /Publication ID dry-run:FACEBOOK/)
log('history shows the Facebook destination result')

// ── E. removal + replacement ────────────────────────────────────────────────
await gotoCompose(page)
await selectFacebook(page)
const first = await uploadVideo(page)
const firstSrc = await first.getAttribute('src')
await page.locator('button[aria-label="Remove video"]').first().click()
await page.waitForSelector('video[src^="https://res.cloudinary.com/"]', { state: 'detached', timeout: 15_000 })
assert.equal(await page.locator('video[src^="https://res.cloudinary.com/"]').count(), 0)
const second = await uploadVideo(page)
const secondSrc = await second.getAttribute('src')
assert.notEqual(firstSrc, secondSrc)
log('video removal and replacement')

// Replacing video with an image is rejected with a clear message.
await page.locator('input[type=file]').setInputFiles(IMAGE)
await page.waitForSelector('text=/A video is posted on its own/', { timeout: 15_000 })
log('mixing video and images is refused')

await page.locator('button[aria-label="Remove video"]').first().click()
await page.waitForSelector('video[src^="https://res.cloudinary.com/"]', { state: 'detached' })

// ── F. image regression ─────────────────────────────────────────────────────
await page.locator('input[type=file]').setInputFiles(IMAGE)
await page.waitForSelector('img[src^="https://res.cloudinary.com/"][src$=".jpg"]', { timeout: 60_000 })
await page.fill('textarea', 'image regression e2e')
await publishButton(page).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 90_000 })
log('image publish regression (dry run)')

// ── G. scheduled video publish + execution + calendar/queue ─────────────────
await gotoCompose(page)
await selectFacebook(page)
await uploadVideo(page)
await page.fill('textarea', 'scheduled video e2e caption')
// The composer reads wall-clock values in APP_TZ, so format there and land on
// a whole minute at least two minutes out (validation needs > 30 s ahead).
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.locator('button', { hasText: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
log('scheduled video publish accepted')

await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=scheduled video e2e caption', { timeout: 30_000 })
log('queue shows the scheduled video')

const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  const queueText = await page.locator('body').innerText()
  if (!queueText.includes('scheduled video e2e caption')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled video should leave the queue after execution')
log('scheduled video executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s after scheduling`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await page.getByText('scheduled video e2e caption', { exact: true }).first().waitFor({ timeout: 30_000 })
await page.getByText('scheduled video e2e caption', { exact: true }).first().click()
await page.waitForSelector('text=QA FB Page 1', { timeout: 15_000 })
const scheduledHistory = await page.locator('body').innerText()
assert.match(scheduledHistory, /Publication ID dry-run:FACEBOOK/)
log('history shows the executed scheduled video')

await page.goto(`${BASE}/calendar`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=scheduled video e2e caption', { timeout: 30_000 })
const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const todayCell = page.locator(`button[aria-label^="${todayKey}, "]`).first()
const todayLabel = await todayCell.getAttribute('aria-label')
assert.match(String(todayLabel), /, [1-9][0-9]* posts/)
const calendarText = await page.locator('body').innerText()
assert.match(calendarText, /scheduled video e2e caption[\s\S]{0,120}?published/i)
log('calendar shows today\'s count and the published video', String(todayLabel))

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── H. mobile viewport ──────────────────────────────────────────────────────
const mobileContext = await desktop.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await selectFacebook(mobile)
await uploadVideo(mobile)
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.fill('textarea', 'mobile video e2e caption')
const mobilePublish = publishButton(mobile)
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 90_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
log('mobile: video upload, preview, publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await desktop.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
