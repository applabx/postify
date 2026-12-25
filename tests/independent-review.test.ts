// Decision logic of scripts/independent-review.py (the required
// "independent-review" gate). The GitHub API is mocked inside Python; nothing
// touches the network and gitleaks is not needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const script = path.join(process.cwd(), 'scripts', 'independent-review.py')

const harness = String.raw`
import importlib.util, json, os, sys
os.environ.update(REPO="applabx/postify", HEAD_SHA="a"*40, REVIEW_DRY_RUN="1")
spec = importlib.util.spec_from_file_location("ir", sys.argv[1])
ir = importlib.util.module_from_spec(spec); spec.loader.exec_module(ir)
case = json.loads(sys.argv[2])
def fake_call(url, method="GET", body=None, token=None, accept=None):
    if "/actions/runs?" in url:
        return 200, {"workflow_runs": case.get("runs", [])}
    if "/jobs" in url:
        rid = url.split("/actions/runs/")[1].split("/")[0]
        return 200, {"total_count": case.get("jobs", {}).get(rid, 1)}
    if "/dependency-graph/compare/" in url:
        return case.get("dep_code", 200), case.get("deps", [])
    if "/compare/" in url:
        return 200, {"files": case.get("files", [])}
    raise AssertionError(url)
ir.call = fake_call
out = {}
if case["fn"] == "provenance":
    out["state"] = ir.provenance()[0]
elif case["fn"] == "diff":
    out["err"] = ir.diff_files()[1]
elif case["fn"] == "deps":
    out["ok"] = ir.dependency_review()[0]
print(json.dumps(out))
`

function run(c: unknown): Record<string, unknown> {
  const r = spawnSync('python3', ['-I', '-c', harness, script, JSON.stringify(c)], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout.trim().split('\n').pop() as string)
}

const sha = 'a'.repeat(40)
const run_ = (id: number, path: string, status: string, conclusion: string | null, event = 'push') =>
  ({ id, path: `.github/workflows/${path}`, head_sha: sha, status, conclusion, event, created_at: `2026-12-25T00:00:0${id}Z` })

test('both required workflows succeeded -> ok', () => {
  assert.equal(run({ fn: 'provenance', runs: [run_(1, 'ci.yml', 'completed', 'success'), run_(2, 'container-scan.yml', 'completed', 'success')] }).state, 'ok')
})

test('startup-failure run with no jobs (bot-opened PR) is ignored', () => {
  const runs = [run_(1, 'ci.yml', 'completed', 'success'), run_(2, 'container-scan.yml', 'completed', 'success'),
    run_(3, 'ci.yml', 'completed', 'failure', 'pull_request')]
  assert.equal(run({ fn: 'provenance', runs, jobs: { 3: 0 } }).state, 'ok')
})

test('a cancelled or failed run that executed jobs fails the gate', () => {
  for (const c of ['cancelled', 'failure', 'timed_out', 'skipped']) {
    const runs = [run_(1, 'ci.yml', 'completed', c), run_(2, 'container-scan.yml', 'completed', 'success')]
    assert.equal(run({ fn: 'provenance', runs }).state, 'fail', c)
  }
})

test('missing or running workflow waits (check stays in progress, never passes)', () => {
  assert.equal(run({ fn: 'provenance', runs: [run_(1, 'ci.yml', 'completed', 'success')] }).state, 'wait')
  assert.equal(run({ fn: 'provenance', runs: [run_(1, 'ci.yml', 'in_progress', null), run_(2, 'container-scan.yml', 'completed', 'success')] }).state, 'wait')
})

test('a same-named workflow at another path does not count as CI', () => {
  const fake = { ...run_(1, 'evil.yml', 'completed', 'success') }
  assert.equal(run({ fn: 'provenance', runs: [fake, run_(2, 'container-scan.yml', 'completed', 'success')] }).state, 'wait')
})

test('unreadable or oversized diffs fail closed', () => {
  assert.match(String(run({ fn: 'diff', files: [{ filename: 'lib/a.ts', status: 'modified', changes: 9000 }] }).err), /too large/)
  assert.match(String(run({ fn: 'diff', files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}`, patch: '+x' })) }).err), /300\+/)
  assert.equal(run({ fn: 'diff', files: [{ filename: 'public/a.png', status: 'added', changes: 1 }] }).err, null)
  assert.equal(run({ fn: 'diff', files: [{ filename: 'package-lock.json', status: 'modified', changes: 40000 }] }).err, null)
  assert.match(String(run({ fn: 'diff', files: [{ filename: 'lib/package-lock.json', status: 'modified', changes: 40000 }] }).err), /too large/)
})

test('dependency review blocks high/critical advisories and fails closed when unavailable', () => {
  assert.equal(run({ fn: 'deps', deps: [{ change_type: 'added', name: 'x', version: '1', vulnerabilities: [{ severity: 'critical' }] }] }).ok, false)
  assert.equal(run({ fn: 'deps', deps: [{ change_type: 'added', name: 'x', version: '1', vulnerabilities: [{ severity: 'low' }] }] }).ok, true)
  assert.equal(run({ fn: 'deps', dep_code: 403, deps: {} }).ok, false)
})
