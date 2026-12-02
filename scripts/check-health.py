#!/usr/bin/env python3
"""Smoke-check a production /api/health response.

Usage:
  python3 scripts/check-health.py <health-json-file> <expected-commit> [expected-digest|-] [expected-fingerprint|-]

The optional fingerprint is computed from the checkout (`scripts/source-fingerprint.mjs`)
and must match `health.buildFingerprint`. It is the only check that proves the
running image was built from the expected sources — the commit label comes from
the deploy event at runtime and can be stale.

Environment:
  DEPLOY_MODE=source|digest — how production is deployed.
    source (default when PROD_REQUIRE_DIGEST is unset): Coolify builds from the
      git source, so health.image is null. The run passes when the live commit
      matches and the build-time SHA is not stale; it prints an explicit warning
      that the deployment is not digest-pinned.
    digest: the deployment must be pinned to the release digest
      (health.image == expected digest).
  REQUIRE_IMAGE_DIGEST=true — legacy alias for DEPLOY_MODE=digest.

Asserts (Phase 6 smoke tests):
  - status == "ok"
  - commit == expected commit SHA
  - components: db, redis, queue, worker all healthy/running
  - uptimeSec >= 30 (container did not just restart)
  - image (optional): if present it must equal the expected GHCR digest;
    in REQUIRE_IMAGE_DIGEST mode a missing/mismatched image fails the run
  - workers (optional): when present and non-empty, heartbeats must be fresh
Exits 1 on any failure.
"""
import json
import os
import sys
from datetime import datetime, timezone


def main() -> int:
    path, expected_commit = sys.argv[1], sys.argv[2]
    expected_digest = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    expected_fingerprint = (
        sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] not in ("", "-") else None
    )
    require_digest = os.environ.get("REQUIRE_IMAGE_DIGEST") == "true"
    deploy_mode = os.environ.get("DEPLOY_MODE") or ("digest" if require_digest else "source")
    if deploy_mode not in ("source", "digest"):
        print(f"::error:: DEPLOY_MODE must be 'source' or 'digest', got {deploy_mode!r}")
        return 1

    with open(path) as f:
        body = json.load(f)

    assert body.get("status") == "ok", body
    commit = body.get("commit")
    assert commit == expected_commit, f"commit={commit} expected={expected_commit}"

    c = body.get("components", {})
    for k in ("db", "redis", "queue", "worker"):
        assert k in c, f"missing component {k}: {body}"
        assert c[k] in ("healthy", "running"), f"{k} unhealthy: {c[k]}"

    uptime = body.get("uptimeSec", 0)
    assert uptime >= 30, f"container restarted recently (uptimeSec={uptime})"

    # Stale-code guard (primary): compare the fingerprint baked into the image
    # with the fingerprint of the checkout this run expects to be live.
    if expected_fingerprint:
        actual = body.get("buildFingerprint")
        if not actual:
            print(
                "::error:: health.buildFingerprint is missing — the running image "
                "predates the source fingerprint and cannot be certified"
            )
            return 1
        if actual != expected_fingerprint:
            print(
                "::error:: stale build — image fingerprint "
                f"{actual[:16]}… != expected {expected_fingerprint[:16]}… "
                "(the deployed image was built from different sources; "
                f"mode={body.get('buildFingerprintMode')!r}, "
                f"files={body.get('buildFingerprintFiles')!r}) "
                f"groups={json.dumps(body.get('buildFingerprintGroups'))}"
            )
            return 1
        print("source fingerprint matches:", actual[:16] + "…")

    # Secondary: buildSha is baked at build time when SOURCE_COMMIT is available
    # to the builder; when both are present they must agree.
    if body.get("stale") is True:
        print(
            "::error:: stale deployment — buildSha "
            f"{body.get('buildSha')!r} != runtime commit {body.get('commit')!r}"
        )
        return 1

    image = body.get("image")
    if deploy_mode == "digest":
        if not image:
            print("::error:: DEPLOY_MODE=digest but health.image is missing (not digest-pinned)")
            return 1
        if expected_digest and image != expected_digest:
            print(f"::error:: running image {image} != release digest {expected_digest}")
            return 1
        print("image matches release digest:", image)
    else:
        if image and expected_digest and image != expected_digest:
            print(f"::error:: running image {image} != release digest {expected_digest}")
            return 1
        if not image:
            print(
                "WARNING: source-build deployment (health.image absent) — commit and "
                "buildSha verified, artifact verified by the release workflow; "
                "digest pinning is still recommended (docs/OPERATIONS.md)"
            )

    # Stale-code guard: a commit label alone can lie (Coolify sets
    # SOURCE_COMMIT from the deploy event even when its source clone is
    # behind — observed 2026-08-07). Under strict mode the running code must
    # expose the RC4 health fields (image + workers).
    if require_digest and "workers" not in body:
        print("::error:: health.workers missing — running container predates the RC4 health route")
        return 1

    workers = body.get("workers")
    if isinstance(workers, list) and workers:
        now = datetime.now(timezone.utc)
        fresh = 0
        for w in workers:
            try:
                last = datetime.fromisoformat(w["lastHeartbeat"].replace("Z", "+00:00"))
                if (now - last).total_seconds() <= 60:
                    fresh += 1
            except (KeyError, ValueError):
                pass
        print(f"workers: {len(workers)} registered, {fresh} with fresh heartbeats")
        assert fresh > 0, f"no fresh worker heartbeats: {workers}"

    print("SMOKE PASS — components:", json.dumps(c))
    print("uptimeSec:", uptime)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001 - surface assertion/traceback for CI logs
        print(f"::error:: smoke check failed: {e}", file=sys.stderr)
        sys.exit(1)
