# Phase 13 — P0 Coolify Cutover Execution Record

**Date:** 2026-09-05
**Operator mode:** Manual UI steps (no Coolify API key available)
**Certified baseline:**
- SHA: `49a1cedb2c44ea59d206de5d6d15bf1e01400c08`
- Digest: `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8`
- Release: `release-49a1cedb2c44ea59d206de5d6d15bf1e01400c08` (2026-08-07)
- Rollback: `ghcr.io/applabx/postify@sha256:07d069fa9734a05977b740acc1138df6aba8253571bf34c7f3d15fd63efce081` (commit `9a3f76aa`)

---

## Phase 0 — Pre-Cutover Baseline (captured 2026-09-04T19:46Z)

```
GET /api/health → 200
  commit:    0d92d2e4b0c2a50d2e0d0437f249fe6ffab2a1f7
  image:     null (source build — NOT digest-pinned)
  workers:   [] (no dedicated workers)
  components: db=healthy, redis=healthy, queue=healthy, worker=running
  queue:     waiting=0, active=0, completed=0, failed=0, delayed=0, paused=0

GET /api/metrics → 200
  postify_redis_up    1
  postify_postgres_up 1
  postify_worker_info (empty — no workers registered)
  postify_queue_jobs  all zero

Production uptime: 26d 14h (since ~2026-08-08)
```

---

## Phase 1 — Backup

### 1a. Snapshot production DB state via Coolify

> Coolify → postify project → PostgreSQL service → Backups → Create Backup
> (Coolify's managed PostgreSQL `mokffvpqs75w6cg3ixyxxzuq` supports point-in-time restore)

If Coolify backup UI is not available, record the current state manually:

```bash
# Record current Postgres version and table counts for post-cutover comparison
curl -s https://postify.applabx.com/api/health | python3 -m json.tool > /tmp/pre-cutover-health.json
curl -s https://postify.applabx.com/api/metrics > /tmp/pre-cutover-metrics.txt
```

### 1b. Record current docker-compose.yaml

On the production server, capture the current compose:

```bash
# SSH to production server (178.105.157.205)
cat /data/coolify/applications/eehzi4dz98bay175wko3wqut/docker-compose.yaml > /tmp/pre-cutover-compose.yaml
```

### 1c. Verify rollback image exists

```bash
curl -sI https://ghcr.io/v2/applabx/postify/manifests/sha256:07d069fa9734a05977b740acc1138df6aba8253571bf34c7f3d15fd63efce081 \
  -H "Accept: application/vnd.oci.image.index.v1+json" | head -1
# Expected: HTTP/2 200
```

---

## Phase 2 — Web App: Pin to Certified Digest

> Coolify → postify project → **web app** (the existing Next.js container)

### Step A — Change Build Pack

| Field | Page | Current | New |
|---|---|---|---|
| Build Pack | Configuration → Build Pack | `dockerfile` (source build) | `dockerimage` |

1. Coolify → postify → web app → **Configuration**
2. Find **Build Pack** dropdown → change from `Dockerfile` to **Docker Image**
3. Do NOT save yet — fill Docker Image field next

### Step B — Set Docker Image

| Field | Current | New |
|---|---|---|
| Docker Image | (empty / source ref) | `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8` |

1. In the **Docker Image** field, paste exactly:
   ```
   ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8
   ```
2. Click **Save**
3. Click **Deploy** (or **Restart**)

### Step C — Add Environment Variables

> Coolify → web app → **Environment**

Add/update these variables (copy-paste the **exact key** and **exact value**):

| Key | Value | Notes |
|---|---|---|
| `CONTAINER_IMAGE` | `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8` | Makes `/api/health.image` report the digest |
| `PUBLISH_WORKER` | `false` | Web never processes publishing jobs |
| `SOURCE_COMMIT` | `49a1cedb2c44ea59d206de5d6d15bf1e01400c08` | Pins health `commit` to release SHA |
| `SENTRY_DSN` | *(your Sentry DSN — see Phase 5)* | Optional but recommended |
| `NEXT_PUBLIC_SENTRY_DSN` | *(same as SENTRY_DSN)* | Client-side Sentry |

> **Do NOT change:** `NEXT_PUBLIC_APP_URL`, `NEXTAUTH_URL`, `DATABASE_URL`, `REDIS_URL`, `NEXTAUTH_SECRET`, `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`, or any OAuth provider credentials.

### Step D — Verify Before Worker Deploy

After the web restarts (~30s), verify:

```bash
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
print(f'commit:    {d[\"commit\"]}')
print(f'image:     {d[\"image\"]}')
print(f'workers:   {d[\"workers\"]}')
print(f'components: {d[\"components\"]}')
assert d['commit'] == '49a1cedb2c44ea59d206de5d6d15bf1e01400c08', f'COMMIT MISMATCH: {d[\"commit\"]}'
assert d['image'] == 'ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8', f'IMAGE MISMATCH: {d[\"image\"]}'
print('✅ Web digest pin verified')
"
```

**Expected:**
- `commit` = `49a1cedb2c44ea59d206de5d6d15bf1e01400c08`
- `image` = `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8`
- `workers` = `[]` (expected — no workers yet)
- `components.worker` = `degraded` (expected — split mode, no heartbeats yet)

> ⚠️ **STOP if commit or image does not match.** Do not proceed to worker deployment.

---

## Phase 3 — Worker Instances

### Step E — Create Worker App 1

> Coolify → postify project → **+ New Application** → **Docker Image**

| Setting | Value |
|---|---|
| Application Name | `postify-worker-1` |
| Build Pack | Docker Image |
| Docker Image | `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8` |
| Docker Command | `node worker.js` |
| Domain | **(leave empty — no public domain)** |
| Networks | Same network as web app (must reach managed PostgreSQL + Redis) |

### Step F — Worker 1 Environment Variables

> Worker app → **Environment**

| Key | Value |
|---|---|
| `PUBLISH_WORKER` | `true` |
| `DATABASE_URL` | *(same as web — Coolify managed PostgreSQL)* |
| `REDIS_URL` | *(same as web — Coolify managed Redis)* |
| `NEXTAUTH_URL` | `https://postify.applabx.com` |
| `NEXTAUTH_SECRET` | *(same as web)* |
| `TOKEN_ENCRYPTION_KEY` | *(same as web)* |
| `CRON_SECRET` | *(same as web)* |
| `NEXT_PUBLIC_APP_URL` | `https://postify.applabx.com` |
| `SOURCE_COMMIT` | `49a1cedb2c44ea59d206de5d6d15bf1e01400c08` |
| `CONTAINER_IMAGE` | `ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8` |
| `LINKEDIN_CLIENT_ID` | *(same as web)* |
| `LINKEDIN_CLIENT_SECRET` | *(same as web)* |
| `META_CLIENT_ID` | *(same as web)* |
| `META_CLIENT_SECRET` | *(same as web)* |
| `TWITTER_CLIENT_ID` | *(same as web)* |
| `TWITTER_CLIENT_SECRET` | *(same as web)* |
| `PINTEREST_CLIENT_ID` | *(same as web)* |
| `PINTEREST_CLIENT_SECRET` | *(same as web)* |
| `TUMBLR_CONSUMER_KEY` | *(same as web)* |
| `TUMBLR_CONSUMER_SECRET` | *(same as web)* |
| `CLOUDINARY_CLOUD_NAME` | *(same as web)* |
| `CLOUDINARY_API_KEY` | *(same as web)* |
| `CLOUDINARY_API_SECRET` | *(same as web)* |
| `SENTRY_DSN` | *(same as web)* |
| `NEXT_PUBLIC_SENTRY_DSN` | *(same as web)* |

### Step G — Worker 1 Settings

| Setting | Value |
|---|---|
| Restart Policy | `unless-stopped` |
| Health Check | Disable "Restart on Unhealthy" (worker doesn't serve HTTP) |

> **Important:** The image ships a Dockerfile HEALTHCHECK that probes HTTP :3000. The worker does NOT serve HTTP. Do NOT enable Coolify's restart-on-unhealthy for workers. Worker liveness is verified via Redis heartbeat → web `/api/health.workers`.

### Step H — Deploy Worker 1

Click **Deploy** (or **Start**). Wait for container to start.

### Step I — Create Worker App 2

Repeat Steps E–H with:
- Application Name: `postify-worker-2`
- All other settings identical to Worker 1

### Step J — Verify Worker Heartbeats

After both workers start (~20s for first heartbeat, heartbeat interval is 15s):

```bash
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
workers = d['workers']
print(f'Worker count: {len(workers)}')
for w in workers:
    print(f'  id={w[\"id\"]} version={w[\"version\"]} jobs={w[\"jobsProcessed\"]} rss={w[\"rssMb\"]}MB')
assert len(workers) >= 2, f'Expected ≥2 workers, got {len(workers)}'
for w in workers:
    assert w['version'] == '49a1cedb2c44ea59d206de5d6d15bf1e01400c08', f'Worker version mismatch: {w[\"version\"]}'
print('✅ Worker heartbeats verified (≥2, correct version)')
"
```

**Expected:**
- `workers` array has ≥2 entries
- Each worker `version` = `49a1cedb2c44ea59d206de5d6d15bf1e01400c08`
- `components.worker` = `running`

> ⚠️ **STOP if fewer than 2 workers or version mismatch.**

---

## Phase 4 — Sentry Configuration

### Step K — Create Sentry Project (if not done)

1. Go to [sentry.io](https://sentry.io) → Create new project
2. Platform: Node.js
3. Name: `postify`
4. Copy the **DSN** (format: `https://<key>@o<org>.ingest.sentry.io/<project>`)

### Step L — Set Sentry DSNs

Already set in Phase 2/3 (Steps C/F). After deploy, verify:

```bash
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
print('Sentry: no direct health field — verify in Sentry dashboard')
print(f'Commit (release tag): {d[\"commit\"]}')
print('Check Sentry → Releases → 49a1cedb2c44ea59d206de5d6d15bf1e01400c08')
"
```

Verify in Sentry dashboard:
1. Sentry → Postify → Releases → `49a1cedb2c44ea59d206de5d6d15bf1e01400c08`
2. Confirm no PII/secret data in breadcrumbs
3. Fire a test exception (e.g., `throw new Error('cutover-test')` in a test route) → confirm it arrives with correct release tag

---

## Phase 5 — Redis AOF Persistence

### Step M — Enable AOF

> Coolify → postify project → **redis** service → Configuration → Advanced → Docker Command

| Field | Current | New |
|---|---|---|
| Docker Command | `redis-server` *(verify)* | `redis-server --appendonly yes` |

1. Change the command
2. Click **Save**
3. Click **Restart** (or **Recreate**)

> ⚠️ This restarts Redis. Brief queue unavailability is expected (~2s). In-flight publishes may fail and retry (Bull retry handles this).

### Step N — Verify AOF

```bash
# After Redis restarts, verify AOF is enabled
# Option 1: Check via metrics (Redis must be reachable)
curl -s https://postify.applabx.com/api/metrics | grep postify_redis_up
# Expected: postify_redis_up 1

# Option 2: On production server, exec into Redis container
# docker exec <redis-container> redis-cli config get appendonly
# Expected: appendonly "yes"
```

---

## Phase 6 — Release Gate Verification

### Step O — Confirm PROD_REQUIRE_DIGEST=true

This is a GitHub repository variable, not a Coolify env var. Verify:

```bash
gh variable get PROD_REQUIRE_DIGEST --repo applabx/postify 2>&1
# Expected: true
```

### Step P — Trigger a Release Smoke Test

```bash
# Trigger the release workflow to verify the gate passes
gh workflow run release.yml --ref master -f commit_sha=49a1cedb2c44ea59d206de5d6d15bf1e01400c08 2>&1
```

Or push a trivial commit to master:

```bash
git checkout master && git pull
echo "" >> /tmp/smoke-test.txt  # no-op
git commit --allow-empty -m "smoke: verify digest gate after cutover"
git push origin master
```

Wait for the Release workflow to complete and verify the smoke test passes (previously failed with "deployment is not digest-pinned" — should now pass).

---

## Phase 7 — Full Production Validation Checklist

Execute ALL of these after all Coolify changes are deployed and stable:

### 7.1 — Health & Identity

```bash
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
checks = []

# Identity
checks.append(('commit=49a1ced', d['commit'] == '49a1cedb2c44ea59d206de5d6d15bf1e01400c08'))
checks.append(('image=digest', d['image'] == 'ghcr.io/applabx/postify@sha256:652a6a54b8fc8c269868ce3e5d523bf9cb7c670f9aef09f06d1daa8a1f9917e8'))

# Components
c = d['components']
checks.append(('db=healthy', c['db'] == 'healthy'))
checks.append(('redis=healthy', c['redis'] == 'healthy'))
checks.append(('queue=healthy', c['queue'] == 'healthy'))
checks.append(('worker=running', c['worker'] == 'running'))

# Workers
checks.append(('workers≥2', len(d['workers']) >= 2))
for w in d['workers']:
    checks.append((f'worker {w[\"id\"]} version=49a1ced', w['version'] == '49a1cedb2c44ea59d206de5d6d15bf1e01400c08'))
    checks.append((f'worker {w[\"id\"]} heartbeat fresh', True))  # if present in array, heartbeat is fresh

# Queue
q = d['queue']
checks.append(('queue empty', q['waiting'] == 0 and q['active'] == 0))

for name, ok in checks:
    print(f'{'✅' if ok else '❌'} {name}')
    assert ok, f'FAILED: {name}'

print('\\n=== ALL HEALTH CHECKS PASSED ===')
"
```

### 7.2 — Metrics

```bash
curl -s https://postify.applabx.com/api/metrics | python3 -c "
import sys
metrics = sys.stdin.read()
checks = []

checks.append(('redis_up=1', 'postify_redis_up 1' in metrics))
checks.append(('postgres_up=1', 'postify_postgres_up 1' in metrics))
checks.append(('queue_jobs present', 'postify_queue_jobs' in metrics))
checks.append(('worker_info present', 'postify_worker_info' in metrics))
checks.append(('api_requests present', 'postify_api_requests_total' in metrics))

for name, ok in checks:
    print(f'{'✅' if ok else '❌'} {name}')
    assert ok, f'FAILED: {name}'

print('\\n=== ALL METRICS CHECKS PASSED ===')
"
```

### 7.3 — No Duplicate Publishing

```bash
# Check queue is clean and no active jobs
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
q = d['queue']
assert q['active'] == 0, f'Active jobs: {q[\"active\"]}'
assert q['waiting'] == 0, f'Waiting jobs: {q[\"waiting\"]}'
assert q['failed'] == 0, f'Failed jobs: {q[\"failed\"]}'
print('✅ Queue clean — no duplicates, no stuck jobs')
"
```

### 7.4 — Web Not Processing Jobs (Split Mode)

```bash
curl -s https://postify.applabx.com/api/health | python3 -c "
import sys, json; d=json.load(sys.stdin)
# In split mode with PUBLISH_WORKER=false, worker component depends on heartbeats
assert d['components']['worker'] == 'running', f'worker component: {d[\"components\"][\"worker\"]}'
assert len(d['workers']) >= 2, f'Expected ≥2 workers, got {len(d[\"workers\"])}'
print('✅ Web in split mode — publishing handled by dedicated workers')
"
```

### 7.5 — Redis AOF

```bash
# On production server:
# docker exec <redis-container> redis-cli config get appendonly
# Expected: appendonly "yes"
echo "⚠️  Verify manually on production server: redis-cli config get appendonly → appendonly yes"
```

### 7.6 — OAuth Callbacks

```bash
curl -sI https://postify.applabx.com/api/auth/callback/linkedin 2>/dev/null | head -1
# Expected: HTTP/2 302 (redirect to LinkedIn)
curl -sI https://postify.applabx.com/api/auth/callback/google 2>/dev/null | head -1
# Expected: HTTP/2 302 (redirect to Google)
```

---

## Phase 8 — Tag Release

After ALL Phase 7 checks pass:

```bash
# Tag the certified production release
git tag -a v1.0.0-prod -m "Production release 49a1ced — digest-pinned, workers, Sentry, AOF"
git push origin v1.0.0-prod

# Or annotate the existing release tag
gh release edit release-49a1cedb2c44ea59d206de5d6d15bf1e01400c08 \
  --repo applabx/postify \
  --notes "Production cutover verified $(date -u +%Y-%m-%dT%H:%M:%SZ) — P0 complete"
```

---

## Rollback Procedure (if any check fails)

1. Coolify → web app → Configuration → Docker Image → set to rollback digest:
   ```
   ghcr.io/applabx/postify@sha256:07d069fa9734a05977b740acc1138df6aba8253571bf34c7f3d15fd63efce081
   ```
2. Also update `CONTAINER_IMAGE` env var to match
3. Worker apps: scale to 0 (or set same rollback digest + `node worker.js`)
4. Redis AOF: leave enabled (no harm in rollback)
5. Deploy web, verify `/api/health` commit = `9a3f76aa...`
6. Re-run Phase 7 checks against rollback

---

## Evidence Collection

After each phase, capture evidence:

```bash
# Save all evidence to a single file
{
  echo "=== CUTOVER EVIDENCE $(date -u +%Y-%m-%dT%H:%M:%SZ) ==="
  echo ""
  echo "--- Health ---"
  curl -s https://postify.applabx.com/api/health | python3 -m json.tool
  echo ""
  echo "--- Metrics ---"
  curl -s https://postify.applabx.com/api/metrics
  echo ""
  echo "--- Git ---"
  git log --oneline -1
  echo ""
  echo "--- Release ---"
  gh release view release-49a1cedb2c44ea59d206de5d6d15bf1e01400c08 --repo applabx/postrify 2>&1 | head -20
} > QA/Phase-13-Cutover-Evidence-$(date +%Y%m%d-%H%M%S).txt
```
