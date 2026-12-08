// Threads acceptance run through the real UI, OAuth flow and publisher.
// Fixtures: fake Threads API :4380, fake Cloudinary :4310, app on :3160.
// Run: source scripts/pw-env.sh && node scripts/e2e-threads.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_THREADS_EMAIL || 'threads-e2e@example.test'
const THREADS_LOG = process.env.FAKE_THREADS_LOG || '/tmp/opencode/fake-threads.log'

const results = []
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = () => readFileSync(THREADS_LOG, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
// Ignore entries from earlier acceptance runs on the same fixture process.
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
  await page.getByText('Threads', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
}

async function selectThreads(page) {
  await page.getByText('Postify Threads', { exact: true }).first().click()
  await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
  await page.getByLabel('Threads reply control').waitFor({ timeout: 15_000 })
}

async function attachImage(page, index = 0) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.jpg')
  await page.waitForFunction(count => document.querySelectorAll('img[src^="https://res.cloudinary.com/demo/image/upload/"]').length >= count, index + 1, { timeout: 60_000 })
}

async function attachVideo(page) {
  await page.locator('input[type=file]').first().setInputFiles('/tmp/opencode/sample.mp4')
  await page.waitForSelector('video[src^="https://res.cloudinary.com/demo/video/upload/"]', { timeout: 60_000 })
}

async function publish(page, text) {
  await page.locator('textarea').first().fill(text)
  await page.getByRole('button', { name: /Publish Now/ }).click()
  await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 120_000 })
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

// ── A. OAuth connect and identity health ───────────────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Threads', { timeout: 30_000 })
const threadsCard = page.getByText('Threads', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
await threadsCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=Threads - fixture authorization', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /threads_basic,threads_content_publish/)
await page.getByRole('link', { name: 'Allow', exact: true }).click()
await page.waitForSelector('text=Postify Threads', { timeout: 30_000 })
const authorize = entries('authorize').at(-1)
assert.equal(authorize.scopes, 'threads_basic,threads_content_publish')
assert.ok(authorize.state, 'OAuth state was sent')
log('Threads OAuth connects with threads_basic + threads_content_publish')

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => {
  const text = document.body.innerText
  return text.includes('Postify Threads') && text.includes('Healthy')
}, null, { timeout: 40_000 })
log('connection health verifies the Threads profile')

// ── B. Text + link publication ─────────────────────────────────────────────
await gotoCompose(page)
assert.doesNotMatch(await page.locator('body').innerText(), /Threads reply control/)
await selectThreads(page)
await page.getByLabel('Threads reply control').selectOption('mentioned_only')
await page.getByLabel('Threads topic tag').fill('postify')
const textCaption = 'Threads text e2e https://example.test'
await publish(page, textCaption)
const textContainer = entries('container').at(-1)
assert.equal(textContainer.mediaType, 'TEXT')
assert.equal(textContainer.text, textCaption)
assert.equal(textContainer.replyControl, 'mentioned_only')
assert.equal(textContainer.topicTag, 'postify')
const textPublish = entries('publish').filter(entry => entry.containerId === textContainer.containerId)
assert.equal(textPublish.length, 1)
assert.ok(entries('permalink').some(entry => entry.mediaId === textPublish[0].mediaId))
log('text + link post published once with reply control and topic tag')

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, textCaption)
assert.match(await page.locator('body').innerText(), /Published to 1/)
const threadsLink = page.getByText('View Threads Post', { exact: true }).first()
const href = await threadsLink.getAttribute('href')
assert.match(String(href), /^https:\/\/www\.threads\.net\/@postify\/post\/[A-Za-z0-9_-]+$/)
log('history shows the canonical Threads permalink')

// ── C. Image carousel ──────────────────────────────────────────────────────
await gotoCompose(page)
await selectThreads(page)
await page.getByLabel('Threads topic tag').fill('carousel')
await attachImage(page, 0)
await attachImage(page, 1)
await publish(page, 'Threads carousel e2e')
const recent = entries('container')
const parent = recent.filter(entry => entry.mediaType === 'CAROUSEL').at(-1)
assert.ok(parent, 'carousel parent container created')
const children = recent.filter(entry => entry.isCarouselItem)
assert.equal(children.length, 2)
assert.ok(children.every(entry => entry.mediaType === 'IMAGE'))
assert.equal(parent.children.split(',').length, 2)
assert.equal(entries('publish').filter(entry => entry.containerId === parent.containerId).length, 1)
log('two-image carousel publishes child containers once')

// ── D. Video with provider-side processing ────────────────────────────────
await gotoCompose(page)
await selectThreads(page)
await attachVideo(page)
await publish(page, 'Threads video e2e #processing')
const videoContainer = entries('container').filter(entry => entry.mediaType === 'VIDEO').at(-1)
assert.ok(videoContainer.videoUrl.startsWith('https://res.cloudinary.com/demo/video/upload/'))
const videoStatuses = entries('status').filter(entry => entry.containerId === videoContainer.containerId)
assert.ok(videoStatuses.length >= 2, 'container processing was polled')
assert.equal(entries('publish').filter(entry => entry.containerId === videoContainer.containerId).length, 1)
log('video waited for Threads processing and published once')

// ── E. Scheduled Threads post ─────────────────────────────────────────────
await gotoCompose(page)
await selectThreads(page)
await page.getByLabel('Threads topic tag').fill('scheduled')
await page.locator('textarea').first().fill('Scheduled Threads e2e')
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled Threads e2e', { timeout: 30_000 })
const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled Threads e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
assert.equal(executed, true, 'scheduled Threads post should leave the queue')
const scheduledContainer = entries('container').filter(entry => entry.text === 'Scheduled Threads e2e').at(-1)
assert.ok(scheduledContainer, 'scheduler published the Threads post')
assert.equal(scheduledContainer.topicTag, 'scheduled')
log('scheduled Threads post executed by the worker', `${Math.round((Date.now() - waitStarted) / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistory(page, 'Scheduled Threads e2e')
assert.match(await page.locator('body').innerText(), /View Threads Post/)
log('scheduled Threads post appears in History')

// ── F. Mobile composer ────────────────────────────────────────────────────
await page.setViewportSize({ width: 390, height: 844 })
await gotoCompose(page)
await selectThreads(page)
await publish(page, 'Threads mobile e2e')
const mobileContainer = entries('container').at(-1)
assert.equal(mobileContainer.text, 'Threads mobile e2e')
log('mobile composer publishes a Threads text post')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`)
console.log(`\nTHREADS E2E PASS — ${results.length} checks`)
await browser.close()
