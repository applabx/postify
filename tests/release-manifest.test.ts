import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const base = {
  GITHUB_REPOSITORY: 'applabx/postify',
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_WORKFLOW: 'Release',
  GITHUB_RUN_ID: '123',
  MANIFEST_IMAGE: 'ghcr.io/applabx/postify',
  MANIFEST_DIGEST: 'sha256:' + 'b'.repeat(64),
}

function manifest(tags: string) {
  const out = execFileSync(process.execPath, ['scripts/release-manifest.mjs'], {
    env: { ...process.env, ...base, MANIFEST_TAGS: tags },
    encoding: 'utf8',
  })
  return JSON.parse(out)
}

test('release manifest publishes tags as a JSON array', () => {
  const m = manifest('ghcr.io/applabx/postify:latest\nghcr.io/applabx/postify:abc123\nrelease-abc')
  assert.ok(Array.isArray(m.tags), 'tags must be an array')
  assert.deepEqual(m.tags, ['ghcr.io/applabx/postify:latest', 'ghcr.io/applabx/postify:abc123', 'release-abc'])
})

test('release manifest handles single tags, blank lines and special characters', () => {
  assert.deepEqual(manifest('only-tag').tags, ['only-tag'])
  assert.deepEqual(manifest('\n a \n\n b \n').tags, ['a', 'b'])
  assert.deepEqual(manifest('ghcr.io/applabx/postify:feature/x@sha').tags, ['ghcr.io/applabx/postify:feature/x@sha'])
})

test('release manifest rejects empty tags', () => {
  assert.throws(() => manifest('\n  \n'))
})
