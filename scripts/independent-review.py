#!/usr/bin/env python3
"""Independent review gate for applabx/postify.

Runs ONLY from .github/workflows/independent-review.yml, which GitHub loads from
master (workflow_run). This script is also read from master: it never checks
out, imports or executes code from the reviewed commit. It reads the commit
through the GitHub API and posts one check run, "independent-review", on that
exact SHA with the reviewer GitHub App's token. The ruleset requires that check
from that app only, so a branch workflow cannot forge it, and a new push (new
SHA) always needs a new review.

The review is automated and deterministic (no LLM):
  1. provenance: the real CI (.github/workflows/ci.yml) and Container Scan
     (.github/workflows/container-scan.yml) runs for this SHA both succeeded;
  2. reviewability: the diff against master is fully readable;
  3. secrets: gitleaks (pinned binary, master-side config, inline allow
     comments neutralised) finds nothing in the added lines;
  4. dependencies: no added dependency carries a high/critical advisory
     (GitHub dependency-graph compare);
  5. it lists the owner-reviewed (CODEOWNERS) paths the diff touches.
It never posts "neutral" or "skipped" (GitHub counts those as passing).

Env: GITHUB_TOKEN (read), REVIEW_TOKEN (reviewer app, checks:write), REPO,
     HEAD_SHA, BASE_BRANCH, REVIEWER_APP_ID, optional GITLEAKS_BIN,
     REVIEW_DRY_RUN=1 (print the verdict instead of posting it).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

REPO = os.environ["REPO"]
HEAD_SHA = os.environ["HEAD_SHA"]
BASE = os.environ.get("BASE_BRANCH", "master")
READ_TOKEN = os.environ.get("GITHUB_TOKEN", "")
REVIEW_TOKEN = os.environ.get("REVIEW_TOKEN", "")
APP_ID = os.environ.get("REVIEWER_APP_ID", "")
DRY_RUN = os.environ.get("REVIEW_DRY_RUN") == "1"
API = f"https://api.github.com/repos/{REPO}"
CHECK_NAME = "independent-review"
HERE = os.path.dirname(os.path.abspath(__file__))
REQUIRED_WORKFLOWS = {
    ".github/workflows/ci.yml": "CI",
    ".github/workflows/container-scan.yml": "Container Scan",
}
BINARY_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svgz", ".woff",
              ".woff2", ".ttf", ".otf", ".pdf", ".mp4", ".mov", ".webm", ".zip")
# Mirrors .github/CODEOWNERS (informational; GitHub enforces the real rule).
OWNER_PATHS = re.compile(
    r"^(\.github/|scripts/|Dockerfile|docker-compose|docker-entrypoint\.sh|start\.sh|deploy\.sh|"
    r"prisma/migrations/|prisma/schema\.prisma|lib/(auth|authz|secrets|env|token-refresh)\.ts|"
    r"lib/analytics/ga4/auth\.ts|middleware\.ts|app/api/oauth/|package(-lock)?\.json|\.npmrc|"
    r"next\.config\.|eslint\.config\.|tsconfig\.json)"
)
# A lockfile diff can exceed GitHub's patch limit and cannot be split. Its
# content is judged by the dependency review (fail-closed) and CODEOWNERS.
LOCKFILES = {"package-lock.json"}
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def call(url, method="GET", body=None, token=None, accept="application/vnd.github+json"):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": accept, "User-Agent": "postify-independent-review",
               "X-GitHub-Api-Version": "2022-11-28"}
    tok = token if token is not None else READ_TOKEN
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    if data is not None:
        headers["Content-Type"] = "application/json"
    for attempt in range(4):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            raw = e.read() or b"{}"
            if e.code >= 500 and attempt < 3:
                time.sleep(3 * (attempt + 1))
                continue
            try:
                return e.code, json.loads(raw)
            except json.JSONDecodeError:
                return e.code, {}
        except urllib.error.URLError:
            if attempt < 3:
                time.sleep(3 * (attempt + 1))
                continue
            return 599, {}
    return 599, {}


# ---------------------------------------------------------------- check run
_check_id = None


def post_check(status, conclusion=None, title="", summary=""):
    global _check_id
    summary = summary[:60000]
    if DRY_RUN:
        print(f"[dry-run] {CHECK_NAME}: status={status} conclusion={conclusion} title={title}")
        print(summary)
        return
    body = {"name": CHECK_NAME, "head_sha": HEAD_SHA, "status": status,
            "output": {"title": title[:250] or CHECK_NAME, "summary": summary or title}}
    if conclusion:
        body["conclusion"] = conclusion
    if _check_id is None:
        code, data = call(f"{API}/commits/{HEAD_SHA}/check-runs?check_name={CHECK_NAME}&filter=latest",
                          token=REVIEW_TOKEN)
        for run in data.get("check_runs", []) if code == 200 else []:
            if str((run.get("app") or {}).get("id")) == APP_ID:
                _check_id = run["id"]
                break
    if _check_id is None:
        code, data = call(f"{API}/check-runs", "POST", body, token=REVIEW_TOKEN)
        if code not in (200, 201):
            sys.exit(f"could not create the check run (HTTP {code})")
        _check_id = data["id"]
    else:
        body.pop("head_sha")
        code, _ = call(f"{API}/check-runs/{_check_id}", "PATCH", body, token=REVIEW_TOKEN)
        if code != 200:
            sys.exit(f"could not update the check run (HTTP {code})")


def finish(ok, title, lines):
    post_check("completed", "success" if ok else "failure", title, "\n".join(lines))
    print(("PASS: " if ok else "FAIL: ") + title)
    sys.exit(0)


# ---------------------------------------------------------------- 1. provenance
def provenance():
    code, data = call(f"{API}/actions/runs?head_sha={HEAD_SHA}&per_page=100")
    if code != 200:
        return "error", [f"could not list workflow runs (HTTP {code})"]
    by_path = {p: [] for p in REQUIRED_WORKFLOWS}
    for run in data.get("workflow_runs", []):
        if run.get("path") in by_path and run.get("head_sha") == HEAD_SHA:
            by_path[run["path"]].append(run)
    lines, state = [], "ok"
    for path, name in REQUIRED_WORKFLOWS.items():
        counted = []
        for run in by_path[path]:
            if run.get("status") == "completed" and run.get("conclusion") != "success":
                # Pull requests opened with GITHUB_TOKEN get a run that fails at
                # startup with no jobs; it tested nothing, so it is not counted.
                jc, jobs = call(f"{API}/actions/runs/{run['id']}/jobs?per_page=1")
                if jc == 200 and jobs.get("total_count", 0) == 0:
                    continue
            counted.append(run)
        if not counted:
            lines.append(f"- {name}: no run yet for this commit")
            state = "wait" if state == "ok" else state
            continue
        pending = [r for r in counted if r.get("status") != "completed"]
        failed = [r for r in counted if r.get("status") == "completed" and r.get("conclusion") != "success"]
        if failed:
            # Failed, cancelled, timed-out or skipped runs never pass the gate.
            lines.append(f"- {name}: **{failed[0].get('conclusion')}** (run {failed[0]['id']})")
            state = "fail"
        elif pending:
            lines.append(f"- {name}: {pending[0].get('status')} (run {pending[0]['id']})")
            state = "wait" if state == "ok" else state
        else:
            lines.append(f"- {name}: success (" + ", ".join(
                f"run {r['id']} {r.get('event')}" for r in counted) + ")")
    return state, lines


# ---------------------------------------------------------------- 2. diff
def diff_files():
    code, data = call(f"{API}/compare/{BASE}...{HEAD_SHA}?per_page=300")
    if code != 200:
        return None, f"compare {BASE}...{HEAD_SHA[:12]} failed (HTTP {code})"
    files = data.get("files", []) or []
    if len(files) >= 300:
        return None, "diff has 300+ files; split it so it can be reviewed in full"
    for f in files:
        if "patch" not in f and f.get("status") != "removed" and f.get("changes", 0) > 0 \
                and not f["filename"].lower().endswith(BINARY_EXT) \
                and f["filename"] not in LOCKFILES:
            return None, f"diff for {f['filename']} is too large to read; split the change"
    return files, None


def added_lines(patch):
    out = []
    for line in (patch or "").splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            out.append(line[1:])
    return out


# ---------------------------------------------------------------- 3. secrets
def secret_scan(files):
    gl = os.environ.get("GITLEAKS_BIN") or shutil.which("gitleaks")
    if not gl:
        return False, ["gitleaks is not available — refusing to pass"]
    work = tempfile.mkdtemp(prefix="review-")
    src = os.path.join(work, "src")
    os.makedirs(src)
    written = 0
    for f in files:
        lines = added_lines(f.get("patch"))
        if not lines:
            continue
        rel = os.path.normpath(f["filename"]).lstrip("/")
        if rel.startswith(".."):
            return False, [f"unsafe path in diff: {f['filename']}"]
        # Branch content can never act as gitleaks configuration or ignore list.
        dest = os.path.join(src, "added", rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        text = "\n".join(lines).replace("gitleaks:allow", "gitleaks-allow-disabled")
        with open(dest, "w", encoding="utf-8", errors="replace") as fh:
            fh.write(text + "\n")
        written += 1
    if written == 0:
        return True, ["- no added lines to scan"]
    empty_ignore = os.path.join(work, "empty.gitleaksignore")
    open(empty_ignore, "w").close()
    report = os.path.join(work, "report.json")
    cmd = [gl, "dir", src, "--no-banner", "--redact", "--exit-code", "0",
           "--config", os.path.join(HERE, "independent-review.gitleaks.toml"),
           "--gitleaks-ignore-path", empty_ignore,
           "--report-format", "json", "--report-path", report]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300,
                          env={"PATH": os.environ.get("PATH", ""), "HOME": work})
    if proc.returncode != 0 or not os.path.exists(report):
        return False, [f"gitleaks failed (exit {proc.returncode}) — refusing to pass"]
    findings = json.load(open(report)) or []
    if not findings:
        return True, [f"- gitleaks: no findings in {written} changed file(s)"]
    lines = [f"- gitleaks: **{len(findings)} finding(s)** (values redacted):"]
    for item in findings[:30]:
        path = os.path.relpath(item.get("File", ""), os.path.join(src, "added"))
        lines.append(f"  - `{path}` rule `{item.get('RuleID')}`")
    return False, lines


# ---------------------------------------------------------------- 4. dependencies
def dependency_review():
    code, data = call(f"{API}/dependency-graph/compare/{BASE}...{HEAD_SHA}")
    if code != 200 or not isinstance(data, list):
        return False, [f"- dependency review unavailable (HTTP {code}) — refusing to pass"]
    added = [d for d in data if d.get("change_type") == "added"]
    bad = []
    for d in added:
        for v in d.get("vulnerabilities") or []:
            if (v.get("severity") or "").lower() in ("high", "critical"):
                bad.append(f"  - `{d.get('name')}@{d.get('version')}` {v.get('severity')} {v.get('advisory_ghsa_id')}")
    lines = [f"- dependency changes: {len(added)} added, "
             f"{sum(1 for d in data if d.get('change_type') == 'removed')} removed"]
    for d in added[:20]:
        lines.append(f"  - added `{d.get('name')}@{d.get('version')}` ({d.get('ecosystem')})")
    if bad:
        return False, lines + ["- **high/critical advisories on added dependencies:**"] + bad
    return True, lines


def main():
    if not SHA_RE.match(HEAD_SHA):
        sys.exit("HEAD_SHA is not a full commit SHA")
    if not DRY_RUN and not (REVIEW_TOKEN and APP_ID):
        sys.exit("reviewer app token or id missing")
    post_check("in_progress", title="Reviewing", summary=f"Reviewing `{HEAD_SHA}` against `{BASE}`.")

    state, prov = provenance()
    head = [f"Commit `{HEAD_SHA}` vs `{BASE}`. Reviewer code: master. Branch code is never executed.",
            "", "### Provenance (required workflow runs)"] + prov
    if state == "wait":
        post_check("in_progress", title="Waiting for CI and Container Scan", summary="\n".join(head))
        print("waiting for required workflows; a later run will conclude")
        return
    if state != "ok":
        finish(False, "Required workflows did not succeed", head)

    files, err = diff_files()
    if err:
        finish(False, "Diff cannot be reviewed", head + ["", "### Diff", f"- {err}"])
    body = head + ["", "### Diff", f"- {len(files)} file(s) changed"]
    owned = sorted({f["filename"] for f in files if OWNER_PATHS.match(f["filename"])})
    body += ["", "### Owner-reviewed paths (CODEOWNERS)"]
    body += [f"- `{p}`" for p in owned[:50]] or ["- none (routine change)"]

    ok_s, s_lines = secret_scan(files)
    ok_d, d_lines = dependency_review()
    body += ["", "### Secret scan"] + s_lines + ["", "### Dependency review"] + d_lines
    if ok_s and ok_d:
        finish(True, "Independent review passed", body)
    finish(False, "Independent review failed", body)


if __name__ == "__main__":
    main()
