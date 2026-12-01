# HANDOFF.md

Update at the end of every session (keep it short).

## State (2026-12-01, Phase 0 + 1 complete)

- **Repo:** `applabx/postify`. Production = `master` @ `0d92d2e` (unchanged this session). Work branch: `recovery/phase-0-1` @ `f75081c` = PR #25 (open, CI green, **not merged**). After merge, every agent branches from `master`.
- **Workspaces (Netcup VPS 62.83.76.46):** OC-Dev project `p-postify` (DeepSeek/OpenCode, default model `opencode/deepseek-v4.1-flash-free`); Claude Code at `/home/ocdevadmin/projects/postify`. Setup, services and commands: `AGENTS.md`.
- **Mac copy** `~/Developer/postify` untouched; integrity bundle in `~/Developer/postify-migration-20261201/` (and on VPS `~/postify-migration/`). All Mac refs verified identical on VPS/GitHub.
- **Production:** healthy, uptime ~114 d, source build of `0d92d2e` (not GHCR-digest pinned), web process runs the queue, 0 publishes in 24 h. GHCR `0d92d2e` image = `sha256:755da33c…`. Release runs since 2026-08-07 fail closed at the digest smoke gate.

### Phase 2A.1 verification (2026-12-01)

- **Container gate green on the candidate**: `Container Scan` (workflow `46719580847`) built the PR head and Trivy passed (0 HIGH/CRITICAL fixable, `ignore-unfixed`), plus CI. Both are now check-runs on the PR SHA.
- **Login proxy bug found and fixed**: NextAuth v4 passes request headers as the second `authorize()` argument; the previous code read `credentials.request`, so every production login was bucketed as `unknown`. Verified in a production-mode server: a request carrying `cf-connecting-ip: 203.0.113.9` produced `ratelimit:login-ip:203.0.113.9`.
- **Email workflow verified end-to-end** against an isolated SMTP sink: registration → verification email (64-hex token) → 307 `/login?verified=1` → login → authenticated `/api/accounts|/api/posts|/api/analytics` 200; forgot-password → reset email → reset 200 → old password rejected, new password works. Nodemailer 10.6.2 override works with `lib/email.ts` (NextAuth's nodemailer peer is optional and unused).
- **Auth edge cases**: 10 failed logins lock the account for 15 min (bounded, self-resetting); correct password is refused while locked; anonymous `/api/oauth/pending` and `/api/cron/*` return 401, including the legacy `?secret=` form; register limit trips at the 6th attempt.
- **Candidate performance** (production build, local): `/login` p50 6 ms / p95 30 ms, `/api/health` p50 22 ms / p95 40 ms (n=20, warm); cold start to first 200 ≈ 4.6 s including `npx` boot.
- **Not measured here**: Vietnam-network latency (no vantage point), mobile pixel layout (Playwright's bundled Chromium lacks system libs on this VPS and there is no root; the in-app browser has no viewport emulation). Mobile defects stay queued for Phase 2F.


## Phase 2A.2 — merge and deployment status (2026-12-01, DeepSeek/OC-Dev agent)

- **Merged:** PR #25 → `master` @ `eda6720f2236290292a08b3abfdaa9ec0c3957c6` (19:33:54Z). Ruleset gates (`build`, `build-scan`, strict sync) were green on `651dabb` before merge.
- **GHCR published:** `ghcr.io/applabx/postify@sha256:e3cfc35b84cc10661bbf5eb40c50fb00bb892111f3ba58ddd7f773d6010a6051`, tags `latest` / `eda6720…` / `release-eda6720`; Trivy passed, cosign keyless signature, CycloneDX SBOM, manifest attached to `release-eda6720f22…`.
- **Release pipeline:** `build-and-push` OK, `release-manifest` OK, `ci-gate` OK, `deploy-coolify` **skipped** (`COOLIFY_API_KEY` not set), `smoke-test` **failed** — production never served `eda6720`.
- **Deployment did not happen.** Production still runs `0d92d2e` (continuous uptime, no restart since 2026-08-07). The Coolify GitHub App auto-deploy did not fire and the API deploy path is unavailable (no token, no Hetzner SSH); `/api/v1/applications/…` and `/api/v1/deploy` both return 401.
- **Owner action to unblock:** Coolify → Postify → **Deploy** (or restore Auto Deploy/webhook), or add `COOLIFY_API_KEY` (read+deploy) as a repo secret; then re-run the Release workflow so the smoke gate certifies it.
- **Candidate verification (local, merge SHA, production build):** tsc, lint 29/29, 50/50 tests, `next build`, worker build. API/flow E2E: register → verification email (64-hex) → 307 verify → login → authenticated `/api/accounts|/api/posts|/api/analytics` 200 → forgot → reset 200 → old password rejected / new accepted; anon `/api/oauth/pending` and `/api/cron/*` 401 (incl. `?secret=`); brute force blocked after 10 failures; register limit at the 5th attempt.
- **Browser E2E (Playwright, now runnable locally via extracted Debian libs):** desktop 1280×800 register/login/compose/queue/history/analytics/accounts all 200, live char counter, no blocking console errors; **mobile 375×812: no horizontal overflow, nav links visible**; smallest interactive target 17 px (Phase 2F a11y item).
- **Performance (local, merge SHA):** `/login` p50 4.1 ms / p95 14.5 ms; `/api/health` p50 12.9 ms / p95 486 ms (one DB/queue outlier); warm compose navigation 172–247 ms. Production (old build, via Cloudflare) `/login` p50 102 ms / p95 183 ms. Vietnam-network latency still unavailable.
- **Rollback:** baseline `0d92d2e`; PR contained no schema/migration change; reverse patch applies cleanly; nothing to roll back while the deploy has not happened.

## Phase 2A.1 release closure (2026-12-01, DeepSeek/OC-Dev agent)

- OAuth pending store: wrong-owner access no longer consumes/destroys the entry (owner flow survives a stolen key or stale tab); single-use, 5-min expiry, replay rejection and redaction unchanged.
- Cron: `Authorization: Bearer` primary; `CRON_ALLOW_LEGACY_QUERY=true` is a one-cycle migration escape hatch (default off, logs a warning, never the value).
- Pre-merge container gate: new `.github/workflows/container-scan.yml` builds the exact PR head and fails on HIGH/CRITICAL Trivy findings (`ignore-unfixed`).
- Digest gate fixed: `DEPLOY_MODE=source|digest` (default source). Source-build deployments pass when commit matches **and** the build-time SHA is not stale; digest mode still hard-requires `health.image == digest`. `PROD_REQUIRE_DIGEST=true` remains an alias for digest mode.
- Stale-code guard: `SOURCE_COMMIT` is baked at build time into the bundle (`NEXT_PUBLIC_BUILD_SHA`), `/api/health` reports `buildSha` + `stale`; smoke fails on `stale:true`.
- Coolify GitHub App auto-deploy bypasses Release workflow gates (confirmed). Owner must either set required status checks (CI + Container Scan) on the master ruleset or switch Coolify to GHCR digest deploys.

## Phase 2A security hardening (2026-12-01, DeepSeek/OC-Dev agent)

Branch `recovery/phase-0-1` (PR #25) now also carries Phase 2A. Verified: tsc, lint 29/29, 49/49 tests, `next build`, `build:worker`, dev E2E (health, cron, login, pending, register limits).

- OAuth pending store: entries bound to `userId`, 5-min expiry, single-use consume (payload wiped), replay rejected, wrong-owner probes destroy the entry. `/api/oauth/pending` returns a redacted view (tokens stripped) and validates the key shape.
- Pinterest/Tumblr save routes accept only boards/blogs returned by the provider flow (no client-supplied ids).
- Cron auth: `Authorization: Bearer` only, constant-time compare, 503 when `CRON_SECRET` unset. **The scheduled task must switch from `?secret=` to the header on deploy.**
- Login: trusted-proxy IP resolution (`lib/client-ip.ts`, TRUST_PROXY), limits per IP / per email / per pair, bounded 15-min lockout that resets (no permanent lockout DoS).
- Registration, forgot-password and reset-password are rate limited.
- Errors logged through `lib/safe-error.ts` (bearer/query/JSON/URL credentials redacted) across OAuth callbacks, upload, token refresh and scheduler.
- Dependencies: `nodemailer` 7.0.13 → 10.6.2 via override (next-auth peer is optional; only `createTransport`/`sendMail` used). `npm audit --omit=dev` = **0 vulnerabilities**.
- CI: `npm audit --omit=dev --audit-level=high`; release: new `ci-gate` job — `deploy-coolify` now requires CI success for the SHA.
- Dockerfile: `apt-get upgrade -y` in the base stage so fixable Debian CVEs stay patched for the Trivy gate.

Blocker: merge is still owner-only (branch protection). Production still runs `0d92d2e`.

## What the recovery branch adds (verified: tsc, lint, 37/37 tests, build, worker build)

- Dev auth can never be enabled on a public host (was: `ENABLE_DEV_AUTH=true` **or unset `NODE_ENV`** → password `dev` logs in as any existing user).
- `scripts/check-dev-env.cjs` (predev/pretest) — refuses non-local DB/Redis/production URLs.
- Tests: dev-auth guard; publisher with mocked X API (success, 403 failure, PARTIAL, no republish on re-run).
- nodemailer ^7 (plain `npm ci` works); `.env.example` → `env.example`; stale `.nvmrc` removed (both blocked OC-Dev).
- DeepSeek-authored fix (OC-Dev task `t-60ba17ab7f`, reviewed): `POST /api/posts` 400 returns a string error (compose page crashed).
- Previously untracked local docs committed (LinkedIn client secret redacted).

- Security: next 16.3.0→16.4.6, next-auth 4.24.15, `npm audit fix`, image optimizer disabled (prod `/_next/image` was publicly reachable with unauthenticated-RCE advisories). Prod-deps audit 0 critical / 3 high (nodemailer chain, pinned ^7 by next-auth 4; unused options).

## Working (verified in dev E2E with fake accounts + dry-run)

Login (dev auth), compose with 3 platforms + live char limits, Publish Now (3/3 success), schedule → queue → cancel, history, analytics, accounts list. Production: login page, auth redirects, health, TLS, Cloudflare, http→https.

## Broken / missing (full list: `QA/Phase-14-VPS-Migration-and-Recovery-Audit.md`)

- **LinkedIn cannot publish** (personal accounts refused; Pages need unapproved scopes). **Meta connect can fail** (dead Groups scopes/endpoint). X/Bluesky tokens expire 2 h after the daily refresh. Threads and Tumblr connect broken. X media silently dropped. Instagram video fails.
- Timezone bugs (compose default time uses browser zone; analytics buckets shifted −7 h). Mobile layout unusable (375 px). Post status can stick in PUBLISHING / be marked PUBLISHED early.
- No drafts, edit, retry, or content calendar.

## OpenCode Desktop workspace (2026-12-01)

- Desktop runs as `ocdev-agent` on :4096. Postify's home workspace `/home/ocdev-agent/projects/postify` is created by one run of `bash /home/ocdevadmin/postify-agent/setup-home-workspace.sh` from a Desktop session (only `ocdev-agent` can write its home; OC-Dev tasks see it read-only). The script clones, adds a repo-scoped deploy key (registered automatically), installs the agent env and runs install/migrate/tsc/lint/test/build.
- OC-Dev `p-postify` stays on `/var/lib/oc-dev/repos/postify` (migrate rolled back: migrated workspaces cannot produce reviews/pushes under isolation). Verify steps: npm ci → tsc → lint (all pass).

## Blockers needing the owner

1. **Merge PR #25** (GitHub UI). Auto-deploys; verify `/api/health.commit`. Rollback: revert PR (AGENTS.md › Session protocol).
2. **OC-Dev UI → Postify → Pull, then Approve setup** (OC-Dev does not auto-pull on push). Until then DeepSeek task worktrees start from the old master.
3. **Coolify:** Keys & Tokens → create one API token (permissions: read + deploy) → add as GitHub repo secret `COOLIFY_API_KEY`. Nothing else stores it.
4. **Rotate the LinkedIn client secret** (only remaining plaintext copy: owner's Mac, untracked `QA/LinkedIn-App-Migration-Assessment.md`, mode 600). Confirm Community Management API status for the production app.
5. Platform approvals: Meta App Review, X Basic tier, Pinterest Standard, Tumblr keys.
6. Merging each agent PR to `master` is the single human gate (ruleset); open/merge from the GitHub "Compare & pull request" banner.

## Next tasks (priority order) — see `TODO.md`
