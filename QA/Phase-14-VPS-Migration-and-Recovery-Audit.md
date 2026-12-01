# Phase 14: VPS migration and recovery audit (2026-12-01)

Scope: Phase 0, moving development to the Netcup VPS, and Phase 1, recovery plus a full audit. Production was not modified.
Evidence labels: **M** = measured or executed, **C** = code review (file:line), **S** = simulated.

## 1. VPS migration status: DONE

| Item | Result |
|---|---|
| History preserved | All Mac branches and tags are identical on the VPS (M). The local-only commit `08154a1` was pushed as `recovery/local-fix-release-workflow-yaml`. Untracked docs were committed, with the secret redacted. A bundle and SHA256SUMS are on the Mac and the VPS. |
| Agent workspace | OC-Dev project `p-postify` was imported through the existing "AppLabx Oc Dev" GitHub App, with OpenCode ACL OK. DeepSeek ran a read-only inspection (4.3 min) and a coding task with its own test (5.6 min, installed deps, ran tsc and the test). Its diff was reviewed and committed (M). |
| Claude workspace | `/home/ocdevadmin/projects/postify`, with a write deploy key scoped to this repo. Claude Code 2.1.331 runs on the VPS (M). |
| Services | User-space PG17 on :55450, with one role and dev/test DBs per agent, and cross-access denied (M). Redis 7.4.6 (source checksum verified) runs as two instances, :56390 and :56391, each with its own password (M). There is a start script plus an `@reboot` cron. No root or Docker is used. |
| Env safety | Dev secrets are freshly generated. There are no social or Cloudinary credentials. `PUBLISH_DRY_RUN=true`. An env guard rejects non-loopback DB or Redis (M). |
| Branch protection | The `master` ruleset requires a PR, blocks force-push and deletion, and has no bypass. A probe showed that an admin-role bypass would have let the deploy key through, so no bypass is configured (M). OC-Dev itself pushes only `oc-dev/*` after approval. |
| Build / test | Node 22. Lint gate, tsc, 37/37 tests, a Turbopack build in 33 s, and the worker bundle all pass on the VPS (M). |
| Other apps | Every existing listener and systemd service is unchanged. The new listeners are loopback 3150, 55450, 56390 and 56391 (M). One slip: a mistyped `find` accidentally ran `~/finalize_bizviet_import.py`. It saw `status=completed` and exited after a single read-only GET, so nothing changed (verified from its source). |

## 2. Repository and deployment state

- GitHub `master` = local = production = `0d92d2e` (M: `/api/health.commit`). GHCR has `0d92d2e` as `sha256:755da33c…` (M).
- Production runs Coolify's source build: `image:null`, legacy in-web queue, `workers:[]`. Release runs since 2026-08-07 fail closed at `PROD_REQUIRE_DIGEST` (M).
- Last completed phase: Phase 11/12, a frozen artifact plus certification. Incomplete: the Phase 13 operator cutover (digest pin, worker, Sentry, Redis AOF), blocked on Coolify access.
- I cannot access Coolify, the Hetzner SSH host, container logs, the production DB or Redis persistence. Every statement about the production environment beyond the public endpoints is therefore unverified.

## 3. Feature inventory

| Feature | Status |
|---|---|
| Login, register, reset, sessions | Works (M dev, C) |
| Compose, multi-destination, char limits, Publish Now | Works in dry-run (M) |
| Schedule / queue / cancel | Works (M); timezone bugs below |
| History, analytics | Works (M); analytics day buckets are shifted −7 h (M) |
| Drafts, edit/reschedule, retry, content calendar | Missing (C) |
| Media upload (Cloudinary) | Implemented, not tested (no dev credentials) |
| LinkedIn | Connect is OK. **Publish impossible** (C) |
| Facebook Pages | Publish code works. **Connect can fail outright** (C) |
| Instagram | Images OK; video always fails (C) |
| X | Text only, media dropped silently; token expired most of the day (C) |
| Bluesky | Text and images; same 2 h token problem (C) |
| Threads / Tumblr | Connect broken (C) |
| Pinterest | Working code (C) |

## 4. Tests and evidence

- Unit/integration: 37/37 (M), including new dev-auth guard tests and a mocked publish test covering success, 403 failure, PARTIAL and no republish on re-run.
- Dev E2E in a real browser over an SSH tunnel, with fake accounts and dry-run (M): login → select 3 platforms → Publish Now 3/3 → schedule → queue → cancel → history → analytics → accounts. At a 375 px viewport, compose is clipped and unusable.
- Production smoke (public, M): health 200 with all components healthy. `/api/metrics` is publicly readable. Protected pages and APIs return 307 → /login. Cron returns 401 without its secret. TLS is valid (Google Trust Services, to 2027-01-23). http→https returns 301. Cloudflare is in front and the origin responds.
- Not done: real OAuth connects, real publishing, and authenticated production E2E (this needs a production login and was not authorised).

## 5. Performance

| Path | From the Mac (Vietnam → Cloudflare HKG → Hetzner DE), M | From the VPS (EU), M |
|---|---|---|
| `/login`, cold TLS, n=40 | p50 376 ms, p95 437 ms (an earlier run had a transient 7.3 s p95) | p50 100 ms, p95 146 ms |
| `/login`, warm keep-alive | p50 277 ms, p95 309 ms | p50 22 ms, p95 40 ms |
| `/api/health`, warm | p50 273 ms, p95 288 ms | p50 20 ms, p95 22 ms |
| Static JS (edge cache), warm | p50 43 ms, p95 63 ms | p50 13 ms, p95 31 ms |

Lighthouse on production `/login` (S; Lighthouse simulated throttling, run from the Mac):
- Mobile slow-4G: Performance 88, A11y 91, Best Practices 75. FCP 1.7 s, LCP 2.3 s, TBT 380 ms, CLS 0.
- Desktop: Performance 100.

Every dynamic request costs about 230–280 ms of round trip from Vietnam to the German origin. Static assets are fine. The login page renders client-side, so it arrives empty and only fills in once its JS has loaded.

## 6. Prioritised issues

**P0**
1. **LinkedIn cannot publish.** `lib/publisher.ts:160` rejects personal accounts, and Pages need scopes the app doesn't have (`linkedin.ts:101`). The code also uses legacy `/v2/ugcPosts` with sunset version headers.
2. **Meta connect can fail outright.** It requests the dead Groups scopes plus Threads scopes in Facebook Login (`meta.ts:12-17`), and `Promise.all([pages, groups])` fails as a whole (`meta/callback/route.ts:48`).
3. **Dev-auth account takeover.** With `ENABLE_DEV_AUTH=true`, or with `NODE_ENV` unset, password `dev` logs in as any user (`lib/auth.ts:48`). **Fixed on the branch, not deployed.** Production sets `NODE_ENV=production` in its Dockerfile, and the flag is documented as false, but I couldn't verify that.

**P1**
- X and Bluesky tokens last 2 h but refresh only daily, so publishing fails most of the day. Meta `tokenExpiry` is never set.
- Post status can stay PUBLISHING, or be marked PUBLISHED while another worker is still running (`publisher.ts:40-61,117`).
- Reconciliation ignores overdue SCHEDULED posts. Disconnected accounts still get published to.
- `/api/oauth/pending` sends raw platform tokens to the browser. Temp-store entries aren't bound to the user and live in memory only.
- X media is silently dropped. Instagram video fails because it neither polls nor uses REELS. Threads and Tumblr connect are broken.
- Timezone: compose uses browser time under a "Ho Chi Minh" label (M: a UTC+8 browser was off by 1 h). Analytics shifts days by −7 h (M).
- Mobile layout is unusable (M).
- Login lockout DoS: client IP always resolves to `unknown` (`auth.ts:174`).
- Release deploys before CI passes (`release.yml` deploy job).
- The LinkedIn client secret sat in plaintext in a local doc. It was never committed, but **rotate it**.

**P2**
- Publish Now runs inline, so a proxy timeout can lead to a duplicate post. Cancel races with a running publish. There's no retry on 429/5xx.
- Unauthenticated APIs return a 307 instead of a 401. There's no rate limit on forgot-password or register.
- The cron secret is passed in the query string. Axios errors that include tokens get logged.
- CSP allows `unsafe-inline` and `unsafe-eval`. There's no HSTS. `/api/metrics` is public.
- Upload buffers up to 512 MB in memory.
- Production metric `postify_redis_up 0` while health reports Redis healthy (M).
- Redis persistence in production is unverified.

**P3**
- Drafts, edit, retry and calendar are missing.
- Schema: RESTRICT foreign keys block user deletion (M in a test); indexes are missing.
- OAuth start redirects to LinkedIn with an empty `client_id` when it isn't configured (M).
- A production build can't run locally, because `validateEnv` requires an HTTPS URL (M).
- Accessibility: clickable divs, missing labels. Dead files in the repo.

## 7. Blockers (credentials, permissions, approvals)

1. Coolify API token or Hetzner SSH: none of the 4 local keys is accepted. Simplest fix: one scoped Coolify API token, stored as GitHub secret `COOLIFY_API_KEY` plus a 0600 file on the VPS.
2. Merging `recovery/phase-0-1` to master needs the owner's approval, because it deploys. OC-Dev setup and pushes stay blocked until it's merged (`.nvmrc` and `.env.example` on master).
3. LinkedIn: rotate the secret. Confirm the Community Management API status in the portal; the repo docs contradict each other.
4. Meta App Review (`pages_manage_posts`, `instagram_content_publish`, business verification). X Basic tier. Pinterest Standard access. Tumblr keys. Threads app use case.

## 8. Production readiness

Infrastructure is stable (114 d uptime, TLS, Cloudflare, healthy DB/Redis).
**Not ready for reliable publishing**:
- LinkedIn cannot publish.
- Meta connect is fragile.
- X and Bluesky tokens are expired most of the day.
- Deployment isn't digest-pinned, and there's no access to verify it.
- 0 publishes in the last 24 h.

## 9. Shortest roadmap

1. Owner: merge PR, create the Coolify token, rotate the LinkedIn secret. About 15 min.
2. Phase 2, DeepSeek with Claude review:
   - LinkedIn member posting via `/rest/posts`
   - Meta pages-only connect
   - Just-in-time token refresh
   - `finalizePostStatus`
   - Strip tokens from `/api/oauth/pending`

   Each item ships as its own PR with mocked tests. After merge, verify with one real post per platform; the owner authorises each.
3. Phase 3: timezone helper, mobile layout, X media / Instagram video, CI gate before deploy, digest pin + worker + Redis AOF via Coolify token.
4. Phase 4: drafts, edit, retry, calendar.

**Recommended next session:** Phase 2, items 1–5 above.
