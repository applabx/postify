#!/usr/bin/env python3
"""After an automated merge: make sure CI and the Release workflow run for the
merge commit.

A merge performed with GITHUB_TOKEN does not raise `push` events, so neither CI
nor Release starts on its own. This script dispatches CI (needed by the Release
`ci-gate` job), waits for `build` to succeed on the merge SHA, then dispatches
Release when it has no run yet. Idempotent: existing runs are never duplicated.

Env: GITHUB_TOKEN, REPO
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

REPO = os.environ["REPO"]
TOKEN = os.environ["GITHUB_TOKEN"]
API = f"https://api.github.com/repos/{REPO}"


def call(url: str, method: str = "GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "postify-auto-merge",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read() or b"{}"
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {}


_, ref = call(f"{API}/git/refs/heads/master")
merged_sha = ref["object"]["sha"]
print("master is at", merged_sha)


def runs_for(workflow: str):
    _, data = call(f"{API}/actions/workflows/{workflow}/runs?head_sha={merged_sha}")
    return data.get("total_count", 0)


def dispatch(workflow: str):
    return call(
        f"{API}/actions/workflows/{workflow}/dispatches",
        "POST",
        {"ref": "master"},
    )[0]


# 1. CI must exist (and pass) for the merge SHA — the Release `ci-gate` needs it.
if runs_for("ci.yml") == 0:
    code = dispatch("ci.yml")
    print("ci dispatch ->", code)
    if code != 204:
        sys.exit("could not dispatch CI")
else:
    print("CI already running for", merged_sha)

deadline = time.time() + 1800
while time.time() < deadline:
    _, data = call(f"{API}/commits/{merged_sha}/check-runs")
    state = {c["name"]: c.get("conclusion") or c.get("status") for c in data.get("check_runs", [])}
    build = state.get("build")
    print("CI build check on merge commit:", build, flush=True)
    if build == "success":
        break
    if build in ("failure", "cancelled", "timed_out", "action_required"):
        sys.exit("CI failed on the merge commit")
    time.sleep(20)
else:
    sys.exit("timed out waiting for CI on the merge commit")

# 2. Release (build → scan → coolify deploy → smoke).
if runs_for("release.yml") == 0:
    code = dispatch("release.yml")
    print("release dispatch ->", code)
    if code != 204:
        sys.exit("could not dispatch Release")
else:
    print("Release already running for", merged_sha)

print("post-merge orchestration complete")
