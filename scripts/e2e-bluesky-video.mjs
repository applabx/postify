// Bluesky native video acceptance run through the real UI and publisher.
// Fixtures: fake Bluesky PDS + video service :4390, fake Cloudinary :4310,
// app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-bluesky-video.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_BLUESKY_EMAIL || 'bluesky-e2e@example.test'
const BSKY_LOG = process.env.FAKE_BLUESKY_LOG || '/tmp/opencode/fake-bluesky.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = () => readFileSync(BSKY_LOG, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const logStart = readLog().length
const entries = kind => readLog().slice(logStart).filter(entry => entry.kind === kind)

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
  await page.getByText('Bluesky', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
}

async function selectBluesky(page) {
  await page.getByText('Postify Bluesky', { exact: true }).first().click()
  await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
}

async function attachVideo(page) {
  const started = Date.now()
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.mp4')
  await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0)
  }, null, { timeout: 30_000 })
  const dimensions = await page.evaluate(() => {
    const video = document.querySelector('video')
    return { width: video.videoWidth, height: video.videoHeight }
  })
  return { ms: Date.now() - started, ...dimensions }
}

async function attachImage(page) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.jpg')
  await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
}

async function publish(page, text, { schedule = false } = {}) {
  await page.locator('textarea').first().fill(text)
  if (schedule) {
    const APP_TZ = 'Asia/Ho_Chi_Minh'
    const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
    const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
    const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
    await page.fill('input[type=date]', dateValue)
    await page.fill('input[type=time]', timeValue)
    await page.getByRole('button', { name: /Schedule/ }).click()
    await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
    return
  }
  const started = Date.now()
  await page.getByRole('button', { name: /Publish Now/ }).click()
  await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
  return Date.now() - started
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

// ── A. Connect and health ──────────────────────────────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Bluesky', { timeout: 30_000 })
const blueskyCard = page.getByText('Bluesky', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
await blueskyCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=Connect Bluesky', { timeout: 20_000 })
await page.locator('input[type=text]').fill('postify.bsky.social')
await page.locator('input[type=password]').fill('app-password-fixture')
await page.getByRole('button', { name: 'Connect Account' }).click()
await page.waitForSelector('text=Postify Bluesky', { timeout: 30_000 })
assert.ok(entries('createSession').some(entry => entry.identifier === 'postify.bsky.social'))
log('Bluesky app-password account connects')

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => document.body.innerText.includes('Video: eligible'), null, { timeout: 40_000 })
log('connection health reports video eligibility and limits')

// ── B. Native video publication ────────────────────────────────────────────
await gotoCompose(page)
await selectBluesky(page)
const preview = await attachVideo(page)
timings.videoPreviewMs = preview.ms
await page.getByLabel('Bluesky video alt text').waitFor({ timeout: 15_000 })
await page.getByLabel('Bluesky video alt text').fill('Bluesky native video alt e2e')
const caption = 'Bluesky native video e2e https://example.test #postify @friend.bsky.social'
timings.videoPublishMs = await publish(page, caption)

const upload = entries('uploadVideo').at(-1)
assert.equal(upload.did, 'did:plc:postifytest')
assert.match(upload.name, /^postify-.+\.mp4$/)
assert.equal(upload.contentType, 'video/mp4')
assert.ok(upload.bytes > 1000)
assert.ok(entries('jobStatus').length >= 1, 'processing status was polled')
const record = entries('createRecord').at(-1).record
assert.equal(record.text, caption)
assert.equal(record.embed.$type, 'app.bsky.embed.video')
assert.equal(record.embed.alt, 'Bluesky native video alt e2e')
assert.deepEqual(record.embed.aspectRatio, { width: preview.width, height: preview.height })
log('native video uploaded, processed and embedded', `${timings.videoPreviewMs}ms preview / ${timings.videoPublishMs}ms publish`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, caption)
const blueskyLink = page.getByText('View Bluesky Post', { exact: true }).first()
const href = await blueskyLink.getAttribute('href')
assert.match(String(href), /^https:\/\/bsky\.app\/profile\/postify\.bsky\.social\/post\/[A-Za-z0-9]+$/)
log('history shows the canonical Bluesky post link')

// ── C. Existing text, link and image paths ────────────────────────────────
await gotoCompose(page)
await selectBluesky(page)
await publish(page, 'Bluesky text e2e https://example.test #postify')
let textRecord = entries('createRecord').at(-1).record
assert.equal(textRecord.text, 'Bluesky text e2e https://example.test #postify')
assert.equal(textRecord.embed, undefined)
log('text, links and hashtags still publish without an embed')

await gotoCompose(page)
await selectBluesky(page)
await attachImage(page)
await publish(page, 'Bluesky image e2e')
const imageRecord = entries('createRecord').at(-1).record
assert.equal(imageRecord.embed.$type, 'app.bsky.embed.images')
assert.equal(imageRecord.embed.images.length, 1)
assert.ok(entries('uploadBlob').length >= 1)
log('single-image publishing still uses the image embed')

// ── D. Scheduled native video ─────────────────────────────────────────────
await gotoCompose(page)
await selectBluesky(page)
await attachVideo(page)
await page.getByLabel('Bluesky video alt text').fill('Scheduled Bluesky video')
await publish(page, 'Scheduled Bluesky video e2e', { schedule: true })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled Bluesky video e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled Bluesky video e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
assert.equal(executed, true, 'scheduled Bluesky video should leave the queue')
assert.ok(entries('createRecord').some(entry => entry.record?.text === 'Scheduled Bluesky video e2e' && entry.record?.embed?.$type === 'app.bsky.embed.video'))
log('scheduled Bluesky video executed by the worker', `${Math.round((Date.now() - waitStarted) / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled Bluesky video e2e')
assert.match(await page.locator('body').innerText(), /View Bluesky Post/)
log('scheduled Bluesky video appears in History')

// ── E. Mobile ─────────────────────────────────────────────────────────────
await page.setViewportSize({ width: 390, height: 844 })
await gotoCompose(page)
await selectBluesky(page)
await attachVideo(page)
await page.getByLabel('Bluesky video alt text').fill('Mobile Bluesky video')
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await publish(page, 'Mobile Bluesky video e2e')
assert.ok(entries('createRecord').some(entry => entry.record?.text === 'Mobile Bluesky video e2e'))
log('mobile composer publishes a Bluesky native video', `no horizontal overflow`)

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`)
console.log(`\nBLUESKY VIDEO E2E PASS — ${results.length} checks`)
await browser.close()
