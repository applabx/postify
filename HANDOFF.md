# HANDOFF.md

Update at the end of every session (keep it short).

## State (2026-12-01, Phase 0 + 1 complete)

- **Repo:** `applabx/postify`. Production = `master` @ `0d92d2e` (unchanged this session). Work branch: `recovery/phase-0-1` (PR to master open, **not merged**).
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

## Working (verified in dev E2E with fake accounts + dry-run)

Login (dev auth), compose with 3 platforms + live char limits, Publish Now (3/3 success), schedule → queue → cancel, history, analytics, accounts list. Production: login page, auth redirects, health, TLS, Cloudflare, http→https.

## Broken / missing (full list: `QA/Phase-14-VPS-Migration-and-Recovery-Audit.md`)

- **LinkedIn cannot publish** (personal accounts refused; Pages need unapproved scopes). **Meta connect can fail** (dead Groups scopes/endpoint). X/Bluesky tokens expire 2 h after the daily refresh. Threads and Tumblr connect broken. X media silently dropped. Instagram video fails.
- Timezone bugs (compose default time uses browser zone; analytics buckets shifted −7 h). Mobile layout unusable (375 px). Post status can stick in PUBLISHING / be marked PUBLISHED early.
- No drafts, edit, retry, or content calendar.

## Blockers needing the owner

1. **Merge PR `recovery/phase-0-1` → master** (deploys auth guard etc.; OC-Dev setup/pushes stay blocked until master has these fixes).
2. **Coolify API token** (scoped, deploy+read) → store as GitHub secret `COOLIFY_API_KEY` and give to Claude via `~ocdevadmin/.postify-secrets/coolify-token` (0600). No SSH key is accepted by the Hetzner host either.
3. **Rotate the LinkedIn client secret** (it sat in plaintext in a local doc; never committed).
4. Confirm in the LinkedIn Developer Portal whether the production app has Community Management API (docs disagree). Meta App Review (pages_manage_posts, instagram_content_publish), X paid tier, Pinterest Standard access, Tumblr keys.

## Next tasks (priority order) — see `TODO.md`
