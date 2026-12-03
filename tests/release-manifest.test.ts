import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('release manifest serializes multiline tags and preserves the immutable digest', () => {
  const script = fileURLToPath(new URL('../scripts/release-manifest.mjs', import.meta.url))
  const env = {
    NODE_ENV: 'test' as const,
    GITHUB_REPOSITORY: 'example/postify',
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_WORKFLOW: 'Release',
    GITHUB_RUN_ID: '123456',
    MANIFEST_IMAGE: 'ghcr.io/example/postify',
    MANIFEST_DIGEST: `sha256:${'b'.repeat(64)}`,
    MANIFEST_TAGS: 'ghcr.io/example/postify:master\nghcr.io/example/postify:fixture',
  }
  const output = execFileSync(process.execPath, [script], { env, encoding: 'utf8' })
  const manifest = JSON.parse(output)
  assert.equal(manifest.tags, env.MANIFEST_TAGS)
  assert.equal(manifest.digest, env.MANIFEST_DIGEST)
  assert.equal(manifest.sha, env.GITHUB_SHA)
})
