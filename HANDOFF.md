# HANDOFF.md

Update at the end of every session (keep it short).

## State (2026-12-01, Phase 0 + 1 complete)

- **Repo:** `applabx/postify`. Production = `master` @ `0d92d2e` (unchanged this session). Work branch: `recovery/phase-0-1` @ `f75081c` = PR #25 (open, CI green, **not merged**). After merge, every agent branches from `master`.
- **Workspaces (Netcup VPS 62.83.76.46):** OC-Dev project `p-postify` (DeepSeek/OpenCode, default model `opencode/deepseek-v4.1-flash-free`); Claude Code at `/home/ocdevadmin/projects/postify`. Setup, services and commands: `AGENTS.md`.
- **Mac copy** `~/Developer/postify` untouched; integrity bundle in `~/Developer/postify-migration-20261201/` (and on VPS `~/postify-migration/`). All Mac refs verified identical on VPS/GitHub.
- **Production:** healthy, uptime ~114 d, source build of `0d92d2e` (not GHCR-digest pinned), web process runs the queue, 0 publishes in 24 h. GHCR `0d92d2e` image = `sha256:755da33c…`. Release runs since 2026-08-07 fail closed at the digest smoke gate.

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
