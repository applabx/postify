#!/usr/bin/env node
// Refuses to start dev/test tooling against non-local services.
// Protects production DB/Redis/URLs from accidental use by developers and coding agents.
// Skipped in CI (GitHub Actions uses localhost service containers anyway) and when
// POSTIFY_ALLOW_REMOTE_DEV=1 is set deliberately.
const fs = require('fs')
const path = require('path')

if (process.env.POSTIFY_ALLOW_REMOTE_DEV === '1') process.exit(0)

const env = { ...process.env }
const file = path.join(process.cwd(), '.env')
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'db', 'redis', 'postgres'])
const problems = []
for (const key of ['DATABASE_URL', 'TEST_DATABASE_URL', 'REDIS_URL']) {
  const value = env[key]
  if (!value) continue
  let host
  try { host = new URL(value).hostname } catch { problems.push(`${key} is not a valid URL`); continue }
  if (!LOCAL.has(host)) problems.push(`${key} points at non-local host "${host}"`)
}
for (const key of ['NEXTAUTH_URL', 'NEXT_PUBLIC_APP_URL']) {
  if ((env[key] || '').includes('postify.applabx.com')) problems.push(`${key} is the production URL`)
}

if (problems.length) {
  console.error('[check-dev-env] Refusing to run against non-local services:\n  - ' + problems.join('\n  - '))
  console.error('Set POSTIFY_ALLOW_REMOTE_DEV=1 only if this is deliberate and authorised.')
  process.exit(1)
}
