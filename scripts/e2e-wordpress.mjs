// WordPress acceptance run through the real UI, publisher and scheduled worker.
// Local fixtures: fake Cloudinary :4310, fake Telegram :4320, fake WordPress
// :4330 and the app on :3160 with WORDPRESS_ALLOW_PRIVATE_HOSTS=true and
// PUBLISH_DRY_RUN=false.
// Run: source scripts/pw-env.sh && node scripts/e2e-wordpress.mjs
import { chromium } from '/home/ocdev-agent/projects/bizviet/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3160'
const EMAIL = process.env.E2E_WORDPRESS_EMAIL || 'wp-e2e@example.test'
const SITE = 'http://127.0.0.1:4330'
const SECOND = `${SITE}/second`
const WP_USER = 'editor'
const WP_PASSWORD = 'abcd EFGH 1234 ijkl MNOP 5678'
const WORDPRESS_LOG = '/tmp/opencode/fake-wordpress.log'
const TELEGRAM_LOG = '/tmp/opencode/fake-telegram.log'

const results = []
const timings = {}
const log = (name, detail = '') => {
  results.push(name)
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
}

const readLog = path => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const wpPosts = () => readLog(WORDPRESS_LOG).filter(entry => entry.method === 'POST' && entry.path === '/wp/v2/posts')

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
  await page.waitForSelector('text=WordPress', { timeout: 30_000 })
}

async function selectAccount(page, name, expected = '1/2 selected') {
  await page.getByText(name, { exact: true }).first().click()
  await page.getByText(expected, { exact: true }).first().waitFor({ timeout: 15_000 })
}

async function fillArticle(page, index, article) {
  await page.getByLabel('Article title').nth(index).fill(article.title)
  await page.getByLabel('Article content').nth(index).fill(article.content)
  if (article.slug) await page.getByLabel('Article slug').nth(index).fill(article.slug)
  if (article.excerpt) await page.getByLabel('Article excerpt').nth(index).fill(article.excerpt)
}

async function expandHistoryPost(page, label) {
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

// ── A. Connect a WordPress site ─────────────────────────────────────────────
await page.goto(`${BASE}/accounts`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=WordPress', { timeout: 30_000 })
const wpCard = page.getByText('WordPress', { exact: true })
  .locator('xpath=ancestor::div[.//button[contains(., "Connect")]][1]')
await wpCard.getByRole('button', { name: /\+ Connect/ }).click()
await page.waitForSelector('text=Connect WordPress', { timeout: 20_000 })
const instructions = await page.locator('body').innerText()
assert.match(instructions, /Application Password/)
assert.match(instructions, /Users → Profile/)
log('connect page explains the Application Password setup')

async function attemptConnect(siteUrl, username, password, expect) {
  await page.goto(`${BASE}/accounts/connect/wordpress`, { waitUntil: 'domcontentloaded' })
  await page.locator('input[type=url]').fill(siteUrl)
  await page.locator('input[type=text]').fill(username)
  await page.locator('input[type=password]').fill(password)
  await page.getByRole('button', { name: /Connect site/ }).click()
  await page.waitForSelector(`text=${expect}`, { timeout: 20_000 })
}

await attemptConnect(SITE, WP_USER, 'wrong password 1234', 'WordPress rejected the username or application password')
log('invalid credentials are rejected with an actionable message')

await attemptConnect(SITE, 'subscriber', 'sub pass word 1234', 'This WordPress user cannot publish posts')
log('insufficient publishing permissions are rejected')

await attemptConnect(`${SITE}/no-rest`, WP_USER, WP_PASSWORD, 'The WordPress REST API was not found')
log('an unavailable REST API is explained')

const connectStarted = Date.now()
await page.goto(`${BASE}/accounts/connect/wordpress`, { waitUntil: 'domcontentloaded' })
await page.locator('input[type=url]').fill(SITE)
await page.locator('input[type=text]').fill(WP_USER)
await page.locator('input[type=password]').fill(WP_PASSWORD)
await Promise.all([
  page.waitForURL(url => url.pathname === '/accounts', { timeout: 30_000 }),
  page.getByRole('button', { name: /Connect site/ }).click(),
])
timings.connectMs = Date.now() - connectStarted
await page.waitForSelector('text=Postify Blog', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /editor/)
log('site connected and listed', `${timings.connectMs}ms`)

await page.goto(`${BASE}/accounts/connect/wordpress`, { waitUntil: 'domcontentloaded' })
await page.locator('input[type=url]').fill(SECOND)
await page.locator('input[type=text]').fill(WP_USER)
await page.locator('input[type=password]').fill(WP_PASSWORD)
await Promise.all([
  page.waitForURL(url => url.pathname === '/accounts', { timeout: 30_000 }),
  page.getByRole('button', { name: /Connect site/ }).click(),
])
await page.waitForSelector('text=Second Site', { timeout: 20_000 })
log('second WordPress site connected — multiple destinations supported')

await page.getByRole('button', { name: /Check all connections/ }).click()
await page.waitForFunction(() => {
  const text = document.body.innerText
  return text.includes('Postify Blog') && text.includes('Healthy')
}, null, { timeout: 40_000 })
log('connection health reports the sites healthy')

// ── B. Composer only shows article fields for WordPress ─────────────────────
await gotoCompose(page)
assert.doesNotMatch(await page.locator('body').innerText(), /wordpress articles/i)
log('ordinary social composition is unchanged without a WordPress destination')

await selectAccount(page, 'Postify Blog')
assert.match(await page.locator('body').innerText(), /wordpress articles/i)
assert.doesNotMatch(await page.locator('body').innerText(), /destination character limits/i)
log('article fields appear only for the selected site; social limits are hidden')

await page.waitForSelector('text=Postify Blog', { timeout: 15_000 })
await page.getByRole('button', { name: /Choose categories & tags/ }).click()
await page.waitForSelector('text=News', { timeout: 20_000 })
await page.getByRole('checkbox', { name: /^News/ }).check()
await page.getByRole('checkbox', { name: /^release/ }).check()
log('existing categories and tags load from the site')

// Validation before submission.
await page.getByLabel('Article title').first().fill('Validation title')
await page.waitForSelector('text=/WordPress needs article content/', { timeout: 20_000 })
assert.match(await page.locator('body').innerText(), /Fix issues above first/)
log('missing article content blocks publication')

// ── C. Immediate article publication with formatting ────────────────────────
await fillArticle(page, 0, {
  title: 'E2E WordPress article',
  content: [
    'Opening paragraph with **bold** and a [link](https://example.com).',
    '',
    '# Heading level two',
    '',
    '- first item',
    '- second item',
  ].join('\n'),
  slug: 'e2e-wordpress-article',
  excerpt: 'Short summary',
})
assert.ok(!(await page.locator('body').innerText()).includes('Fix issues above first'))
const publishStarted = Date.now()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
timings.articlePublishMs = Date.now() - publishStarted
let sent = wpPosts().at(-1)
assert.equal(sent.post.title, 'E2E WordPress article')
assert.equal(sent.post.status, 'publish')
assert.equal(sent.post.slug, 'e2e-wordpress-article')
assert.equal(sent.post.excerpt, 'Short summary')
assert.deepEqual(sent.post.categories, [2])
assert.deepEqual(sent.post.tags, [5])
assert.equal(sent.post.hasHeading, true)
assert.equal(sent.post.hasList, true)
assert.equal(sent.post.hasLink, true)
log('article published with formatting, categories and tags', `${timings.articlePublishMs}ms`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistoryPost(page, 'E2E WordPress article')
const historyText = await page.locator('body').innerText()
assert.match(historyText, /View article/)
assert.match(historyText, /Published/)
const articleHref = await page.locator('a', { hasText: 'View article' }).first().getAttribute('href')
assert.equal(articleHref, `${SITE}/e2e-wordpress-article/`)
log('history shows the canonical article link')

// ── D. Draft publication ────────────────────────────────────────────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
await fillArticle(page, 0, { title: 'E2E draft article', content: 'Draft body' })
await page.getByLabel('Save as draft').check()
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
sent = wpPosts().at(-1)
assert.equal(sent.post.status, 'draft')
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistoryPost(page, 'E2E draft article')
const draftHistory = await page.locator('body').innerText()
assert.match(draftHistory, /Draft saved to WordPress/)
assert.match(draftHistory, /Draft/)
assert.ok(!draftHistory.includes('View article'), 'a WordPress draft must not advertise a public link')
log('draft is stored as a draft and never shown as a published article')

// ── E. Multiple WordPress destinations with per-site articles ───────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
await page.getByText('Second Site', { exact: true }).first().click()
await page.getByText('2/2 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
await fillArticle(page, 0, { title: 'First site article', content: 'First body' })
await fillArticle(page, 1, { title: 'Second site article', content: 'Second body', slug: 'second-site-article' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 2 destinations/', { timeout: 60_000 })
const lastTwo = wpPosts().slice(-2)
assert.deepEqual(lastTwo.map(entry => entry.post.title).sort(), ['First site article', 'Second site article'])
log('two WordPress sites receive their own article titles and content')

// ── F. Mixed WordPress + social destination ────────────────────────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
await page.getByText('Postify Channel', { exact: true }).first().click()
await page.getByText('1/1 selected', { exact: true }).first().waitFor({ timeout: 15_000 })
await page.locator('textarea').first().fill('Mixed social caption')
await fillArticle(page, 0, { title: 'Mixed destination article', content: 'Body for the site' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Published to all 2 destinations/', { timeout: 60_000 })
assert.equal(wpPosts().at(-1).post.title, 'Mixed destination article')
const telegram = readLog(TELEGRAM_LOG).filter(entry => entry.method === 'sendMessage').at(-1)
assert.equal(telegram.body.text, 'Mixed social caption')
log('article and social caption publish side by side without leaking content across destinations')

// ── G. Featured image upload (preview + removal) ────────────────────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
const featuredInput = page.locator('label', { hasText: 'Upload featured image' }).locator('input[type=file]')
await featuredInput.setInputFiles('/tmp/opencode/sample.jpg')
await page.waitForSelector('img[src^="https://res.cloudinary.com/demo/image/upload/"]', { timeout: 60_000 })
assert.match(await page.locator('body').innerText(), /Remove image/)
await page.getByRole('button', { name: 'Remove image' }).click()
await page.waitForFunction(() => !document.body.innerText.includes('Remove image'), null, { timeout: 10_000 })
log('featured image uploads with a preview and can be removed')

// ── H. Provider failure surfaces in History ────────────────────────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
await fillArticle(page, 0, { title: 'Broken article #forbidden', content: 'Body' })
await page.getByRole('button', { name: /Publish Now/ }).click()
await page.waitForSelector('text=/Failed to publish|Published to 0 of 1/', { timeout: 60_000 })
await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistoryPost(page, 'Broken article #forbidden')
await page.waitForFunction(() => document.body.innerText.includes('not allowed to perform that action'), null, { timeout: 15_000 })
log('provider permission failure is stored and shown in History')

// ── I. Scheduled article publication ───────────────────────────────────────
await gotoCompose(page)
await selectAccount(page, 'Postify Blog')
await fillArticle(page, 0, { title: 'Scheduled article e2e', content: 'Scheduled body', slug: 'scheduled-article-e2e' })
const APP_TZ = 'Asia/Ho_Chi_Minh'
const fireAt = new Date(Math.ceil((Date.now() + 120_000) / 60_000) * 60_000)
const dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt)
const timeValue = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(fireAt)
await page.fill('input[type=date]', dateValue)
await page.fill('input[type=time]', timeValue)
await page.getByRole('button', { name: /Schedule/ }).click()
await page.waitForSelector('text=/Scheduled for/', { timeout: 60_000 })
await page.goto(`${BASE}/queue`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=Scheduled article e2e', { timeout: 30_000 })
log('scheduled article is queued and visible')

const waitStarted = Date.now()
let executed = false
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(5_000)
  if (!(await page.locator('body').innerText()).includes('Scheduled article e2e')) { executed = true; break }
  await page.reload({ waitUntil: 'domcontentloaded' })
}
timings.scheduleExecutionMs = Date.now() - waitStarted
assert.equal(executed, true, 'scheduled article should leave the queue')
assert.ok(wpPosts().some(entry => entry.post.title === 'Scheduled article e2e'))
log('scheduled article executed by the worker', `${Math.round(timings.scheduleExecutionMs / 1000)}s`)

await page.goto(`${BASE}/history`, { waitUntil: 'domcontentloaded' })
await expandHistoryPost(page, 'Scheduled article e2e')
assert.match(await page.locator('body').innerText(), /View article/)
log('scheduled article appears in History with its article link')

assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)

// ── J. Mobile ───────────────────────────────────────────────────────────────
const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const mobile = await mobileContext.newPage()
const mobileErrors = []
mobile.on('pageerror', error => mobileErrors.push(String(error)))
await stubCloudinaryDelivery(mobile)
await login(mobile)
await gotoCompose(mobile)
await mobile.getByText('Postify Blog', { exact: true }).first().click()
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`)
await mobile.getByLabel('Article title').first().fill('Mobile article e2e')
await mobile.getByLabel('Article content').first().fill('Mobile body with a list:\n\n- one\n- two')
const mobilePublish = mobile.getByRole('button', { name: /Publish Now/ })
assert.equal(await mobilePublish.isEnabled(), true)
await mobilePublish.scrollIntoViewIfNeeded()
const mobileStarted = Date.now()
await mobilePublish.click()
await mobile.waitForSelector('text=/Published to all 1 destination/', { timeout: 60_000 })
timings.mobilePublishMs = Date.now() - mobileStarted
assert.equal(wpPosts().at(-1).post.title, 'Mobile article e2e')
log('mobile: article fields, validation and publish', `${timings.mobilePublishMs}ms, overflow=${overflow}px`)
assert.deepEqual(mobileErrors, [], `mobile page errors: ${mobileErrors.join(' | ')}`)

await mobileContext.close()
await context.close()
await browser.close()

console.log('\nTimings:', JSON.stringify(timings, null, 2))
console.log(`\n${results.length} checks passed`)
