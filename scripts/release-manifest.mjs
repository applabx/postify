const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_WORKFLOW, GITHUB_RUN_ID, MANIFEST_IMAGE, MANIFEST_DIGEST, MANIFEST_TAGS } = process.env

if (!GITHUB_REPOSITORY || !/^[a-f0-9]{40}$/.test(GITHUB_SHA ?? '') ||
    !GITHUB_WORKFLOW || !GITHUB_RUN_ID || !MANIFEST_IMAGE ||
    !/^sha256:[a-f0-9]{64}$/.test(MANIFEST_DIGEST ?? '') || !MANIFEST_TAGS?.trim()) {
  throw new Error('Release manifest is missing required build metadata')
}

const manifest = {
  repository: GITHUB_REPOSITORY,
  sha: GITHUB_SHA,
  workflow: GITHUB_WORKFLOW,
  workflow_run_id: GITHUB_RUN_ID,
  image: MANIFEST_IMAGE,
  digest: MANIFEST_DIGEST,
  tags: MANIFEST_TAGS,
  published_at: new Date().toISOString(),
  trivy: 'passed (HIGH,CRITICAL, exit-code=1, ignore-unfixed)',
  signature: 'cosign keyless (sigstore)',
  sbom: 'cyclonedx (anchore/sbom-action)',
  migration_state: 'applied at container start by docker-entrypoint.sh (prisma migrate deploy)',
}
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
