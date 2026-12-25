#!/usr/bin/env python3
"""Wait for the mandatory checks on a commit (repo convention: no inline python
in workflow YAML).

Env: GITHUB_TOKEN, REPO, SHA
Exit 0 when `build`, `build-scan` and `independent-review` are success on that
exact SHA, 1 on failure or timeout. `independent-review` only counts when it
comes from the reviewer app (REVIEWER_APP_ID); the ruleset enforces the same.
Never merges anything itself.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

REPO = os.environ["REPO"]
SHA = os.environ["SHA"]
TOKEN = os.environ["GITHUB_TOKEN"]
REQUIRED = {"build", "build-scan", "independent-review"}
REVIEWER_APP_ID = os.environ.get("REVIEWER_APP_ID", "")
DEADLINE = time.time() + 2400


def get(url: str):
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "postify-auto-merge",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


while time.time() < DEADLINE:
    runs = get(f"https://api.github.com/repos/{REPO}/commits/{SHA}/check-runs?filter=latest&per_page=100").get("check_runs", [])
    state = {}
    for c in runs:
        if c["name"] == "independent-review" and str((c.get("app") or {}).get("id")) != REVIEWER_APP_ID:
            continue  # same-named check from any other source is ignored
        state.setdefault(c["name"], c.get("conclusion") or c.get("status"))
    pending = {n: state.get(n) for n in REQUIRED}
    print("checks:", pending, flush=True)
    if any(v in ("failure", "cancelled", "timed_out", "action_required", "neutral", "skipped", "stale") for v in pending.values()):
        print("::error::a mandatory check failed — refusing to merge", flush=True)
        sys.exit(1)
    if all(v == "success" for v in pending.values()):
        print("all mandatory checks green", flush=True)
        sys.exit(0)
    time.sleep(20)

print("::error::timed out waiting for mandatory checks", flush=True)
sys.exit(1)
