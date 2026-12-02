#!/usr/bin/env node
/**
 * Deterministic fingerprint of the build-relevant sources.
 *
 * Two modes:
 *   git  — when the build context contains a `.git` directory (Coolify clones
 *          the repository), hash exactly the tracked files under the allowlist.
 *          This is canonical: it cannot pick up stray ignored files.
 *   walk — fallback for contexts without git metadata (e.g. a source tarball):
 *          walk the allowlisted directories, skipping ignored build output.
 *
 * The release smoke recomputes the same value from its checkout, so a deployed
 * image built from different sources fails the gate.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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
  // NOTE: the Dockerfile is intentionally excluded. Coolify rewrites/injects
  // directives into the build recipe it feeds to Docker, so its content inside
  // the image legitimately differs from the repository copy. Build-recipe
  // changes are covered by the release container scan and the OCI labels.
  'docker-entrypoint.sh',
  'start.sh',
  'eslint.config.mjs',
  'postcss.config.mjs',
]
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', '__pycache__', 'dist', 'coverage', '.turbo'])
const SKIP_EXT = /\.(pyc|log|tsbuildinfo)$/

function inAllowlist(rel) {
  if (SOURCE_FILES.includes(rel)) return true
  return SOURCE_DIRS.some((dir) => rel.startsWith(dir + '/'))
}

function trackedFiles(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const files = out
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .filter(inAllowlist)
      .filter((rel) => !SKIP_EXT.test(rel))
    return files.length ? files : null
  } catch {
    return null
  }
}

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
  let files = existsSync(join(root, '.git')) ? trackedFiles(root) : null
  let mode = 'git'
  if (!files) {
    mode = 'walk'
    files = []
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
        /* optional */
      }
    }
  }

  files.sort()
  const outer = createHash('sha256')
  // Per-group digests make a mismatch diagnosable without another deploy:
  // /api/health exposes them and the smoke prints them when the gate fails.
  const groupHash = new Map()
  const rootFiles = {}
  for (const rel of files) {
    const inner = createHash('sha256').update(readFileSync(join(root, rel))).digest('hex')
    outer.update(`${rel}\0${inner}\n`)
    const group = SOURCE_DIRS.find((dir) => rel.startsWith(dir + '/')) || 'root'
    if (group === 'root') rootFiles[rel] = inner.slice(0, 12)
    groupHash.set(group, createHash('sha256').update(`${groupHash.get(group) ?? ''}${rel}\0${inner}\n`).digest('hex'))
  }
  const groups = Object.fromEntries([...groupHash.entries()].sort())
  return {
    fingerprint: outer.digest('hex'),
    fileCount: files.length,
    mode,
    groups,
    rootFiles: Object.fromEntries(Object.entries(rootFiles).sort()),
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = computeSourceFingerprint()
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(result) + '\n')
  } else {
    if (process.argv.includes('--verbose')) {
      console.error(`[fingerprint] mode=${result.mode} files=${result.fileCount} -> ${result.fingerprint}`)
    }
    process.stdout.write(result.fingerprint + '\n')
  }
}
