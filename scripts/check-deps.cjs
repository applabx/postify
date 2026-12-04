#!/usr/bin/env node
/**
 * Dependency preflight: fail fast when node_modules is out of sync with
 * package.json (e.g. a dependency was added and `npm ci` was never re-run).
 * This is what silently broke the local 131-test baseline once: `twitter-text`
 * was declared but not installed, so a module failed to load.
 *
 * Prints no secret values and makes no network calls.
 */
const fs = require('fs')
const path = require('path')

const root = process.cwd()
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const declared = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })
const missing = []

for (const dep of declared) {
  const dir = path.join(root, 'node_modules', dep)
  if (!fs.existsSync(dir)) missing.push(dep)
}

if (missing.length > 0) {
  console.error(`[check-deps] ${missing.length} declared dependency(ies) missing from node_modules:`)
  for (const dep of missing.slice(0, 10)) console.error(`  - ${dep}`)
  console.error('[check-deps] Run `npm ci` before running the suite.')
  process.exit(1)
}

const lock = path.join(root, 'node_modules', '.package-lock.json')
if (!fs.existsSync(lock)) {
  console.error('[check-deps] node_modules/.package-lock.json is missing — run `npm ci`.')
  process.exit(1)
}

// Version drift: compare the installed version with the lockfile entry.
const lockFile = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
const drift = []
for (const dep of declared) {
  const installedPath = path.join(root, 'node_modules', dep, 'package.json')
  if (!fs.existsSync(installedPath)) continue
  const installed = JSON.parse(fs.readFileSync(installedPath, 'utf8')).version
  const locked = lockFile.packages?.[`node_modules/${dep}`]?.version
  if (locked && installed !== locked) drift.push(`${dep}: installed ${installed}, lockfile ${locked}`)
}
if (drift.length > 0) {
  console.error(`[check-deps] ${drift.length} dependency version mismatch(es):`)
  for (const d of drift.slice(0, 10)) console.error(`  - ${d}`)
  console.error('[check-deps] Run `npm ci` to restore the locked versions.')
  process.exit(1)
}

console.log(`[check-deps] ${declared.length} declared dependencies present and at lockfile versions`)
