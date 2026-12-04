#!/usr/bin/env python3
"""Create or reuse exactly one pull request for a branch.

Env: GITHUB_TOKEN, REPO, BRANCH
Writes PR_NUMBER / PR_NODE / HEAD_SHA to $GITHUB_ENV for later steps.
"""
import json
import os
import sys
import urllib.error
import urllib.request

REPO = os.environ["REPO"]
BRANCH = os.environ["BRANCH"]
TOKEN = os.environ["GITHUB_TOKEN"]
OWNER = REPO.split("/")[0]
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
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        raw = e.read() or b"{}"
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"raw": raw.decode(errors="replace")[:300]}


status, open_prs = call(f"{API}/pulls?state=open&head={OWNER}:{BRANCH}")
if not isinstance(open_prs, list):
    print(f"::error::could not list pull requests ({status}): {open_prs}")
    sys.exit(1)

if not open_prs:
    # A previously merged/closed PR for this branch means the work is already
    # released: succeed idempotently instead of failing to recreate it.
    status_all, all_prs = call(f"{API}/pulls?state=all&head={OWNER}:{BRANCH}&per_page=5")
    if isinstance(all_prs, list) and any(p.get("merged_at") for p in all_prs):
        print("PR already merged for this branch — nothing to do")
        with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as fh:
            fh.write("ALREADY_MERGED=1\n")
        raise SystemExit(0)

if open_prs:
    pr = open_prs[0]
    print(f"reusing PR #{pr['number']}")
else:
    status, pr = call(
        f"{API}/pulls",
        "POST",
        {
            "title": f"Automated release: {BRANCH}",
            "head": BRANCH,
            "base": "master",
            "body": (
                "Created automatically by the Auto Merge workflow after the mandatory "
                "checks passed on this exact commit. Review the diff; the merge is gated "
                "by the `protect-master` ruleset."
            ),
        },
    )
    if status not in (200, 201):
        print(f"::error::could not create PR ({status}): {pr}")
        sys.exit(1)
    print(f"created PR #{pr['number']}")

with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as fh:
    fh.write(f"PR_NUMBER={pr['number']}\n")
    fh.write(f"PR_NODE={pr['node_id']}\n")
    fh.write(f"HEAD_SHA={pr['head']['sha']}\n")
