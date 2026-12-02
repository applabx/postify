#!/usr/bin/env node
/**
 * Deterministic fingerprint of the source tree, baked into the image at build
 * time and re-computed by the release workflow from the checkout it expects to
 * be running.
 *
 * Why: Coolify injects SOURCE_COMMIT at runtime from the deploy event, so a
 * stale build (clone behind the labelled commit) can still report the new SHA.
 * A build-time fingerprint of the actual files cannot lie: if the deployed
 * image was built from different sources, the release smoke gate fails.
 *
 * The same allowlist is used in the Docker builder and in CI, so unrelated
 * files (node_modules, .next, QA notes, .env) never influence the value.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export const SOURCE_DIRS = ['app', 'lib', 'prisma', 'public', 'scripts', 'types', 'worker']
export const SOURCE_FILES = [
  'package.json',
  'package-lock.json',
  'next.config.ts',
  'tsconfig.json',
  'middleware.ts',
  'proxy.ts',
  'instrumentation.ts',
  'Dockerfile',
  'docker-entrypoint.sh',
  'start.sh',
  'eslint.config.mjs',
  'postcss.config.mjs',
]
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', '__pycache__', 'dist', 'coverage', '.turbo'])
const SKIP_EXT = /\.(pyc|log|tsbuildinfo)$/

function walk(root, dir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(root, full, out)
    } else if (entry.isFile()) {
      if (SKIP_EXT.test(entry.name)) continue
      out.push(relative(root, full).split(sep).join('/'))
    }
  }
}

export function computeSourceFingerprint(root = process.cwd()) {
  const files = []
  for (const dir of SOURCE_DIRS) {
    const full = join(root, dir)
    try {
      if (!statSync(full).isDirectory()) continue
    } catch {
      continue
    }
    walk(root, full, files)
  }
  for (const file of SOURCE_FILES) {
    try {
      if (statSync(join(root, file)).isFile()) files.push(file)
    } catch {
      /* optional file */
    }
  }

  files.sort()
  const outer = createHash('sha256')
  for (const rel of files) {
    const inner = createHash('sha256').update(readFileSync(join(root, rel))).digest('hex')
    outer.update(`${rel}\0${inner}\n`)
  }
  return { fingerprint: outer.digest('hex'), fileCount: files.length }
}

// CLI: print the fingerprint (used by the Dockerfile and the release smoke job)
if (import.meta.url === `file://${process.argv[1]}`) {
  const { fingerprint, fileCount } = computeSourceFingerprint()
  if (process.argv.includes('--verbose')) {
    console.error(`[fingerprint] ${fileCount} files -> ${fingerprint}`)
  }
  process.stdout.write(fingerprint + '\n')
}
