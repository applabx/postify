# OWNER_ACTIONS.md

Single source of truth for things only the repository owner can do. Agents must
read this before asking the owner for anything, and must only add an entry when a
blocker has been verified and cannot be resolved autonomously.

Last updated: 2026-12-02 (Phase 2A-R / 2B / 2C session)

## Completed owner actions (with evidence)

| Action | Evidence |
|---|---|
| Master ruleset with required checks + strict sync | Ruleset `protect-master` (id 28453553) active: required `build`, `build-scan`, `strict_required_status_checks_policy: true`; PR #25 merged with them green |
| Coolify app corrected to Dockerfile build (empty registry image/tag, port 3000) | Production deployed `eda6720` on 2026-12-02 07:37Z; `/api/health` commit matches `master`, `uptimeSec` reset, components healthy |
| `COOLIFY_API_KEY` present in repo secrets | Workflow run [46847585564](https://github.com/applabx/postify/actions/runs/46847585564) — steps "Secret presence", "Coolify reachability", "Application UUID resolves (read ability)" and "Token has deploy ability (non-destructive probe)" all passed. Value never printed |
| Managed Postgres/Redis kept separate from the dev compose | Host ports 5432/6379/3000 closed; app healthy against managed DB; Coolify resources `postify-db`/`postify-redis` untouched |
| `CRON_ALLOW_LEGACY_QUERY=true` set temporarily | Confirmed by behaviour on the candidate build (legacy query accepted, warning logged, value never logged) |

### Why `deploy-coolify` was skipped before

The job's step is conditional on `secrets.COOLIFY_API_KEY` being non-empty at run
time. The only Release run for `eda6720` (2026-12-01 19:33Z) executed the step as
**skipped**, i.e. the secret did not exist/held no value then. It exists now and
has been proven functional by the verification workflow above (secret added
between that run and 2026-12-02).

## Outstanding authorisation (verified blockers only)

| # | Action | Why it cannot be done by the agent | Status |
|---|---|---|---|
| 1 | ~~Merge PR / enable auto-merge~~ **DONE 2026-12-02** | Owner enabled *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*. Auto Merge now creates the PR, enables native auto-merge and merges after the mandatory checks | Unblocked the autonomous pipeline |
| 2 | ~~Remove `CRON_ALLOW_LEGACY_QUERY`~~ **DONE in code** | The flag is no longer read anywhere (legacy query-secret support deleted); the stale Coolify variable is inert and needs no owner edit | Closed |
| 3 | Set `METRICS_TOKEN` (or `METRICS_ALLOW_IPS`) before scraping `/api/metrics` | Secret/config value only the owner can set. After the next deploy, metrics return **404** until configured (previously public) | Non-blocking for publishing; blocks monitoring only |
| 4 | Disable Coolify GitHub App auto-deploy | Must only be done **after** the gated Release deploy is proven. Needs one Coolify UI action (or an API call with a token the agent cannot read) | Deferred until #1 proves the pipeline |

## External approvals (not owner work in this repo)

- LinkedIn **Community Management API** (organization pages) — personal-profile publishing is live-capable with `w_member_social`; pages need LinkedIn approval.
- Meta App Review for `pages_manage_posts`, `pages_show_list`, `instagram_content_publish` — the code no longer requests the retired Groups/Threads scopes, so the dialog can succeed once the app holds these permissions.
- X paid tier, Pinterest Standard, Tumblr keys — unchanged from previous reports.

## Rules

- Do **not** ask the owner to re-create `COOLIFY_API_KEY`; it is verified.
- Do **not** ask the owner to inspect Scheduled Tasks again; they were confirmed
  empty, and the refresh now runs in-process via Bull.
- Do **not** ask the owner to run terminal commands; use GitHub Actions for any
  command that needs the deploy host or secrets.

## 2026-12-02 (later): autonomous pipeline — verified blocker

### What now works without owner involvement

- **CI + Container Scan + Coolify verification run on every `phase-*` push** (deploy-key pushes do raise `push` events).
- **Auto Merge workflow ran end-to-end once**: it waited for `build`/`build-scan` on the exact SHA, reused PR #26, enabled GitHub native auto-merge, the PR merged to `master` (`beec628`), and it dispatched CI for the merge commit and the Release workflow.
- **Release deployed through Coolify** (production serves `beec628`; `/api/metrics` now 404 as designed, the in-app token-refresh job is registered).
- **Fail-closed guard proven**: the smoke gate failed the release because the live build fingerprint did not match `master` — exactly the protection we wanted.

### Verified blocker (one toggle)

`GITHUB_TOKEN` **cannot create pull requests** in this repository. Evidence:

- Auto Merge run [46857710469](https://github.com/applabx/postify/actions/runs/46857710469): step *"Create or reuse the pull request"* failed; every other step was skipped.
- PR #26 was **reused**, not created (its title is human-authored).
- A presence probe (workflow run [46859242033](https://github.com/applabx/postify/actions/runs/46859242033)) shows **no** GitHub App / PAT secret exists — only `COOLIFY_API_KEY` — so an App token cannot be used instead.

**Single owner action:** repository **Settings → Actions → General → Workflow permissions** → enable **“Allow GitHub Actions to create and approve pull requests”** → Save. Nothing else is required; no credential, no terminal command.

Until that is enabled, the agent will keep pushing verified branches and the pipeline will stop at PR creation (it never force-pushes or bypasses protection).

### Permission change recorded (2026-12-02)

| Change | Evidence |
|---|---|
| *Allow GitHub Actions to create and approve pull requests* enabled | Auto PR creation verified in the pipeline run for branch `phase-2b/linkedin-publishing` (see session report); the workflow uses `GITHUB_TOKEN` with `contents: write`, `pull-requests: write`, `checks: read`, `actions: write` — no App, no PAT, no self-approval (the PR is merged only when the `protect-master` ruleset is satisfied) |

### Open technical item

Live build fingerprint `7123112…` ≠ `master` `999a0f4…` (smoke failed correctly). The branch under test now carries fingerprint telemetry (`mode`, `fileCount`) and a git-canonical mode; one deploy after the toggle will pinpoint the differing files. **Phase 2A certification stays open until this matches.**

## 2026-12-02 — pipeline CERTIFIED (no routine owner action left)

| Evidence | Result |
|---|---|
| Auto PR creation (Actions permission enabled) | PR **#27** and **#28** were created by the workflow itself, titled `Automated release: …` |
| Native auto-merge | both PRs merged automatically after `build` + `build-scan` passed on the pushed SHA |
| Release dispatch | Auto Merge dispatched CI for the merge commit, then Release (no push event from `GITHUB_TOKEN` merges) |
| Coolify deploy | `POST /api/v1/deploy?uuid=…&cancel_previous=queued` (v4.7 endpoint) |
| Live revision | production serves `79ad9b322a288a11b68f3bc39790b4ebafe1ab69` = `master` |
| Build fingerprint | live `4cda44534bd81214…` == checkout, `mode=walk`, 128 files — **SMOKE PASS** |
| Security | branch protection, required checks and Container Scan untouched; the workflow cannot self-approve and never force-pushes |

### Remaining (optional, non-blocking)

| Action | Note |
|---|---|
| Set `METRICS_TOKEN` (or `METRICS_ALLOW_IPS`) | `/api/metrics` returns 404 until a scrape credential exists |
| Disable Coolify GitHub App auto-deploy | Only after the gated Release deploy is observed green end-to-end; the Release path now works, so this can be a one-time UI toggle |
| Remove the inert `CRON_ALLOW_LEGACY_QUERY` variable | The application no longer reads it; no owner edit is required |

## 2026-12-03 — Phase 2D notes for the owner

No new owner action is required for the reliability work. External approvals still outstanding (unchanged, no repeat needed):

- **Meta App Review** — `pages_manage_posts`, `pages_show_list`, `instagram_basic`, `instagram_content_publish` (code no longer requests retired scopes, so the dialog can succeed once granted).
- **LinkedIn Community Management API** — needed for organization-page publishing; personal-profile publishing works with `w_member_social`.
- **X paid tier / media scope**, **Pinterest Standard**, **Tumblr keys** — as previously reported.

## 2026-12-03 — Actions interruption: no owner action required

Investigated as requested: workflows active, GitHub operational, repo healthy. The
`actions/runs` **list** endpoint under-reported new pushes while check-runs for the
same SHAs existed; two `pull_request` runs were `action_required` because the PR
was opened by `github-actions[bot]` (expected GitHub policy; the mandatory
contexts were satisfied by push-triggered runs). Recovery was achieved with the
existing mechanisms (workflow re-registration + normal push). PR #33 merged,
Release deployed `48b6fb1`, smoke passed. No credential, setting or manual merge
was needed.
