# POSTIFY-ANALYTICS-01 — Social Intelligence & Analytics Foundation

# POSTIFY-ANALYTICS-03 — Live activation readiness, complete portfolio inventory, provider expansion, backfill/sync controls (2026-12-23)

This section supersedes ANALYTICS-01/02 status notes for the increments below. Work continues on `feature/social-analytics` (rebased/merged with master `3dd19d9`, no concurrent account-activation code present in the repo at implementation time).

## Implemented / fixture-tested

- **Multi-brand account inventory (`AccountInventory`)**:
  - Additive migration `20261223120000_analytics_inventory_backfill` adds `AccountInventory` (owner, optional Brand, platform, account type, display name, handle, public profile URL, provider account id, optional 1:1 link to connected `SocialAccount` via unique `postifyAccountId`, normalized `dedupeKey`, notes, archived flag, timestamps) and additive backfill progress fields on `AnalyticsSyncState`.
  - CRUD helpers/routes `/api/account-inventory` (GET/POST), `/api/account-inventory/[id]` (PATCH edit/archive/link/unlink), merged portfolio API `/api/analytics/portfolio` (GET paginated; filters brand/platform/status; status drilldowns; summary + options). Duplicate provider accounts are rejected across id/URL/handle normalized comparisons; ownership isolation enforced; linked account brand changes use the OpenClaw mapping lock; publishing `PostTarget` rows and metrics are never duplicated/mutated by inventory linking.
- **Executive account coverage dashboard**:
  - `accountCoverage` summary in `/api/analytics` (compact, calculated from already-loaded scoped accounts/states/runs + inventory rows; no full-portfolio scan) and lazy `/api/analytics/portfolio` detail table. Shows total brands, registered accounts, publishing-connected, analytics-active, requires permissions, awaiting connection, stale analytics, partial metric coverage, unsupported, paused/paid, connected accounts not yet in inventory, and explicit notes when inventory is incomplete. Unconnected inventory records never inflate analytics totals (excluded from KPI/metric queries).
  - UI card on `/analytics`: coverage tiles as status filters, brand/platform/status filters, paginated portfolio table, add/edit/archive/restore inventory form, inline blockers/coverage, and explicit “excluded from performance totals” labeling for unconnected accounts.
- **New guarded collectors**:
  - **LinkedIn Personal** (`linkedin-personal`): requires `r_member_postAnalytics`; daily member metrics via `memberCreatorPostAnalytics?q=me` (IMPRESSION, REACTION, COMMENT, RESHARE, POST_SAVE) and bounded recent/historical post discovery + lifetime specific-post stats (`q=entity`), derived engagement composition; no calls without scope.
  - **Threads** (`threads`): requires `threads_basic` + `threads_manage_insights`; daily profile views (`views` time series), follower snapshot (`followers_count`), historical media discovery via shared `fetchThreadsUserHistory` (lazy import) and lifetime media insights (`views,likes,replies,reposts,quotes,shares`); does not fabricate daily values from period totals.
  - **Instagram** (`instagram`): supports both Facebook Login (`graph.facebook.com`, `instagram_basic` + `instagram_manage_insights`) and independent Instagram API with Instagram Login (`graph.instagram.com`, `instagram_business_basic` + `instagram_business_manage_insights`); required scope sets detected from account scopes; profile follower snapshot, daily time-series account insights (combined request falls back to `reach` only + warning if Meta rejects mixed metric sets; total_value for multi-day ranges is never converted into daily rows), cursor-paginated media discovery and lifetime media insights. No independent Instagram OAuth code exists in this repository/master at implementation time; collector is ready for that flow when the activation session adds it, without forcing legacy reconnects.
  - **YouTube** (`youtube`): requires `yt-analytics.readonly` + `youtube.readonly`; channel subscriber snapshot, daily Analytics `reports.query` (views, estimatedMinutesWatched normalized to seconds, likes, comments, shares, subscribersGained/Lost; engagedViews deliberately not requested/mapped to avoid double counting), bounded uploads-playlist/video statistics content snapshots with backfill cursor.
  - **TikTok** (`tiktok`): requires `user.info.basic` + `user.info.stats` + `video.list`; user open_id identity check, follower snapshot, paginated public video list with lifetime like/comment/share/view content snapshots; no historical daily time series fabricated; cumulative `user.likes_count` not mapped to daily LIKES.
  - Provider matrix updated to implemented/guarded for all five; existing missing-scope/approval blockers remain; 403 degrades to warnings, 401/429/5xx propagate for retry/rate-limit handling.
- **Historical backfill & synchronization controls**:
  - Backfill state/cursor transitions in sync/queue: per-account `backfillStatus` (IDLE/QUEUED/RUNNING/PARTIAL/COMPLETED/CANCELLED/FAILED/SKIPPED/CANCELLING), windows, cancel flag, resumable cursor, automatic bounded chunk chaining (`ANALYTICS_BACKFILL_MAX_CHUNKS` default 20), cancellation checked before/after runs, safe restart preserving or resetting cursor.
  - `/api/analytics/backfill` GET progress (posts discovered/imported, metrics retrieved, earliest content/metric dates, last sync/attempt/error, retention days/note, eligible flags, pagination) and POST start/resume/cancel by account/brand/platform with configurable `from`/`to`, retention clamping, and rate limiting.
  - `/api/analytics/sync` GET recent runs/failed accounts/queue counts, PATCH per-account frequency (15–10080 min) and enabled toggle, POST existing manual/brand/all-eligible plus `retryFailed` option. Analytics queue remains isolated from publishing; blocked/paused/paid/disconnected accounts are skipped without network calls.
  - UI panel (lazy-loaded) shows queue/sync progress, failed-account retries, cadence selects, auto-sync toggle, backfill form (brand/platform/from/to start/resume), progress table with lifetimes/dates/retention and per-row Start/Resume/Cancel/Sync/Retry buttons.
  - Postify vs native content dedupe also matches canonical provider URL when publish id differs from provider public content id (e.g. TikTok), preserving Postify origin/link and idempotent content snapshots.
- **Provider permission & activation center**:
  - `/api/analytics/provider-actions` + lazy UI panel: per provider publishing status (config presence/connected count/paused policy), analytics status, missing scope set/Iob flow, account counts, required approval, reconnect requirement, available metrics, historical limitations, retention, costs, blockers, docs, and exact next action; never returns credentials. Facebook stays paused; X paid reads stay disabled.
- **Staleness**: dashboard freshness and portfolio use provider latency + per-account sync cadence (`staleThresholdHours`, with `ANALYTICS_STALE_HOURS` override), not only a global constant.

## Verification (local/isolated, 2026-12-23)

- Full regression **325/325 pass**, tsc clean, lint gate 28/29, webpack production build, worker build, fresh DB migration apply 23/23 including `20261223120000_analytics_inventory_backfill` (new DB dropped after test).
- Playwright E2E (production build, isolated fixture DB, credentials login): coverage tiles/status drilldown, inventory add/edit/archive/restore/filter, linked/awaiting states excluded from performance totals, provider activation center (12 providers, Facebook paused, X paid, Instagram missing-scope action), sync/backfill lazy panel, cadence update, existing brand management/pagination/filters/drilldowns, 320–1440 px zero overflow, no console/page errors.
- Performance regression (200 brands / 1,000 accounts / 240k metric rows / 1,000 content rows / 5k content snapshots): warm cache all/filtered p50 ~1 ms/p95 1–3 ms; direct cold all p50 3.89 s/p95 3.97 s; direct cold filtered p50 238 ms/p95 318 ms; cache cold all p50 3.78 s/p95 3.99 s; payload 113.4 KB (<150 KB); local warmed `/analytics` initial load 1.245–1.423 s; local warm `/api/analytics` ~40–55 ms after warm; lazy endpoints 34–53 ms. (Cold DB variance vs prior 2.66 s all/147 ms filtered noted; warm targets preserved; `accountCoverage` summary avoids full-portfolio scan.)
- **Authenticated production acceptance + live provider canaries were NOT run**: no authorized production owner session/browser storage state or provider credentials are available in this environment; `/analytics` and app APIs redirect unauthenticated requests to `/login`, internal API fails closed. Actual production brands/accounts/inventory, provider permissions, stored values vs authoritative responses, timestamps/idempotency/historical data therefore remain **unverified live**. No production sync/backfill was triggered and no social content was published. All new collectors/canaries remain fixture-tested only.
- Exact owner blocker/minimum action: sign in to production as the owner in a browser session supplied to the agent (or export a temporary Playwright storage state/session cookie through a secure channel) so the agent can run authenticated acceptance and read-only live canaries; no provider secrets are requested in chat. Provider accounts with missing scopes/approvals are listed per-provider in the in-app activation center.

## Deployment

- Pending release through the standard `phase-analytics/analytics-03` branch -> auto-merge/Release/Coolify pipeline after final regression/build; production commit/fingerprint/migration verification recorded in HANDOFF and final report.


# POSTIFY-ANALYTICS-02 — Operationalization, performance, LinkedIn posts, Pinterest, brand management (2026-12-23)

This section supersedes ANALYTICS-01 status notes below where they mention deferred work. Implemented on `feature/social-analytics` (merged with master `78f89d5` including concurrent `internal-history` work) and released through the standard `phase-*` PR/Release/Coolify pipeline.

## Implemented / fixture-tested

- **Self-review fixes**:
  - Internal analytics API (`GET /api/internal/analytics/overview`) now intersects accounts strictly with the explicit `POSTIFY_INTERNAL_BRANDS` allowlist even when a persisted Brand has the same key; options/accounts never expose sibling accounts, tokens, names or values; `options.accounts` is compact/empty and brand/platform scope is restricted.
  - Top-content aggregation now groups by latest row per `(contentId, metricKey, providerMetric)` and sums multiple provider metrics mapping to one canonical key (e.g. Bluesky repostCount + quoteCount → SHARES), with `ENGAGEMENT_RATE` non-additive.
  - Metric mappings corrected: Pinterest `OUTBOUND_CLICK` → `LINK_CLICKS`, Pinterest `PIN_CLICK` → new distinct `PIN_CLICKS`; generic Meta/Threads `views` → distinct `CONTENT_VIEWS` (not video-only `VIDEO_VIEWS`); TikTok cumulative `user.likes_count` no longer mapped to daily `LIKES`; LinkedIn post-level metrics added under `postShareStatistics.*`.
  - Comparison coverage now checks day-level coverage per metric and for both numerator and denominator of `ENGAGEMENT_RATE`, rejecting mismatches with `day_coverage_mismatch`. Missing data stays absent/null, never zero.
  - UI shows inline Followers caveat (“Sum across accounts · not deduplicated people”) and Reach non-additive caveat; `CONTENT_VIEWS` and `PIN_CLICKS` surfaced in metric tiles.
- **Performance / payload**:
  - `lib/analytics/cache.ts`: short-TTL Redis dashboard cache keyed by `postify:analytics:dashboard:v1:<owner>:<version>:<filterHash>`, process L1 cache (≤10 s), Redis `SET NX PX` stampede lock with wait-for-winner polling, version-bump invalidation on successful sync and brand changes, `ANALYTICS_CACHE_TTL_SECONDS` (default 60), lazy `/api/analytics/account-options` endpoint, server pagination for brands/freshness/topContent (default 20/20/10), owner-scoped SQL subqueries instead of 1000-ID lists, combined flow totals+day coverage, compact response (no embedded account options).
  - Benchmark (isolated DB, 200 brands / 1,000 accounts / 240,000 `MetricDailyAggregate` rows / 1,000 content rows / 5,000 content snapshots):
    - direct cold all-brands p50 2.66 s, p95 2.69 s; direct cold filtered brand p50 147 ms, p95 162 ms.
    - cached cold (MISS) all-brands p50 3.78 s, p95 4.43 s; cached cold filtered p50 185 ms, p95 424 ms.
    - cached warm (HIT) all-brands p50 1 ms, p95 2 ms; warm filtered p50 1 ms, p95 2 ms (in-process; local Next HTTP warm API from browser E2E 22–25 ms).
    - response payload 112.3 KB (<150 KB target) at 200 brands/30-day period with content; local browser initial `/analytics` load 1,325 ms (<1.5 s).
- **LinkedIn Company Page post-level analytics + historical posts**:
  - Reuses `fetchLinkedInOrganizationHistory` (shared `lib/internal-history.ts`, unchanged; lazy import to avoid publishing graph cycle) for `/rest/posts` discovery with incremental `stopAtId` and backfill `startOffset`/`nextStart` cursor pagination.
  - Batched lifetime specific-share/UGC statistics (`organizationalEntityShareStatistics` with `shares=List(...)` and `ugcPosts[n]`) for newest known + discovered posts within configurable limits (`ANALYTICS_LINKEDIN_HISTORY_MAX_PAGES`, `ANALYTICS_LINKEDIN_POST_STATS_LIMIT`, `ANALYTICS_LINKEDIN_POST_STATS_BATCH`); stores `AnalyticsContent` + `ContentMetricSnapshot` (`postShareStatistics.*`, derived engagement and engagement ratio) separately from org daily aggregates to avoid double counting. Missing stats elements are not fabricated as zero; 403 endpoints degrade to warnings, 401/429/5xx propagate.
- **Pinterest guarded collector**:
  - `lib/analytics/collectors/pinterest.ts` registered; capability matrix status `implemented` (guarded by required scopes/credentials; no live requests made from this environment).
  - Board-vs-account dedupe: sync selects the oldest active Pinterest board row as canonical; canonical row collects token-user-account follower snapshot, daily `user_account/analytics` (READY/ESTIMATE days only, duplicate payload entries deduped), discovers boards/pins historically with bounded pagination, and collects Pin analytics within bounded budgets (`ANALYTICS_PINTEREST_*` env caps). Sibling board rows return skipped reason `pinterest_account_deduplicated` without network calls. Supports impressions, saves, pin clicks, outbound clicks, video MRC views, followers, comments/reactions via documented metrics; 403 degrades to warnings.
- **Brand management (lightweight, analytics-only)**:
  - Helpers `lib/analytics/brand-management.ts` + routes `GET/POST /api/brands`, `PATCH/DELETE /api/brands/[id]`, `PATCH /api/brands/assign`; UI card on `/analytics`.
  - Ownership enforced on every query; brand keys immutable after creation and globally unique; OpenClaw `POSTIFY_INTERNAL_BRANDS` mapped accounts are locked from being moved to a different brand key, mapped brands cannot be deleted, provider mappings remain authoritative; publishing destinations and `PostTarget` rows are untouched (only `SocialAccount.brandId` analytics grouping changes; cache invalidated).
- **Provider matrix**: all 12 providers remain documented; Pinterest collector now implemented with canonical dedupe; LinkedIn Personal/Instagram/Threads/YouTube/TikTok remain correctly scope-gated (no calls without required scopes/approvals); Facebook paused; X paid not approved. Official docs links and unverified assumptions preserved in `lib/analytics/providers.ts`.

## Verification (2026-12-23, isolated DB/Redis)

- `npx tsc --noEmit` pass; `npm run lint:gate` pass (`28/29`); `npx next build --webpack` pass; `npm run build:worker` pass.
- Full regression: `npx tsx --test --test-force-exit tests/*.test.ts` — **317/317 pass** (includes new `analytics-brands`, LinkedIn post/backfill and Pinterest collector tests, dashboard pagination/cache tests and metrics day-coverage tests; analytics-focused subset 39/39).
- Fresh-database migration test: `prisma migrate deploy` on `postify_analytics_fresh` applied all 22 migrations including `20261222180000_analytics_foundation`; all 7 analytics tables + nullable `SocialAccount.brandId` present; fresh DB dropped after verification. Migration is additive (new enum/tables/indexes/nullable column); rollback before writes = drop new tables/types/column, or revert deploy commit and re-deploy previous image (do not run destructive down migration on populated prod).
- Browser E2E (Playwright Chromium, production build, local isolated fixture DB, credentials login): 320/375/390/430/768/1024/1280/1440 px zero horizontal overflow; lazy account options, brand/account drilldowns, 7D preset, all 3 pagers, brand create/assign/restore/delete, no console/page errors; local initial load 1,325 ms; warm `/api/analytics` 22–25 ms, payload 47 KB (fixture), `/api/analytics/account-options` 27 ms.
- Live provider canaries (LinkedIn Page, Bluesky, Telegram, Tumblr, Pinterest): **not run this session** — no authenticated production owner session or provider credentials were available in this environment; all provider behavior above is implemented + fixture-tested only until an owner session runs live canaries. No publishing occurred; Facebook remains paused; X remains disabled/no paid calls.

## Deployment (verified 2026-12-23T07:54Z)

- Released through PR #110 (`phase-analytics/analytics-02` → master), auto-merged commit **`38e8be7bd9bee2297fc2a208cdf876fb8ec3ceee`** (containing analytics commit `77bbe85` on master `78f89d5`); CI `build`/`build-scan` passed on the pushed SHA, Auto Merge completed success, Release workflow dispatched for the merge SHA.
- Production `/api/health` verified at 07:54:30Z: status ok, commit `38e8be7bd9bee2297fc2a208cdf876fb8ec3ceee`, build fingerprint `917e746cf373917f5e09b18a9fe3a20af0d25ec2ec3a645f798c3793a1cdfded` (273 files), uptime reset to new container, latest migration **`20261222180000_analytics_foundation`**, db/redis/queue/worker healthy, Cloudinary configured (`cloudinaryConfigured: true`), publish queue 0 waiting/active/failed with existing delayed schedules preserved (2).
- Unauthenticated production guards verified: `/login` 200; `/analytics`, `/api/analytics`, `/api/analytics/account-options`, `/api/brands` redirect 307 to `/login?callbackUrl=...`; `/api/internal/analytics/overview?brandId=x` returns 401 JSON with `Cache-Control: no-store` (fails closed, no data).
- Authenticated production `/analytics` acceptance and live provider canaries (LinkedIn Company Pages, Bluesky, Telegram, Tumblr, Pinterest) remain blocked on an owner production session; no publishing occurred. Authenticated dashboard/API behavior is verified locally + via internal-route test harness, not live in production.


Date: 2026-12-22
Branch/worktree: `feature/social-analytics` at `/var/lib/oc-dev-agents/worktrees/postify-social-analytics`

## 1. Repository and production baseline (actuals)

- Repository: `github.com/applabx/postify`.
- Remote master at inspection: `df5c3bf` (PR #102 LinkedIn Company Page publishing) then concurrently advanced to **`f61941b4e96ba68c9ffb09192411cb223d592f80`** (merge of PR #103 `feat/linkedin-internal-publish`) at 2026-12-22T17:17:42Z.
- Concurrent session activity observed:
  - `feat/linkedin-company-page-community-management` merged as PR #102 (`df5c3bf`).
  - `feat/linkedin-internal-publish` merged as PR #103 (`f61941b4`).
  - `/home/ocdev-agent/projects/postify` (clean `master` at `2301fb9` before pull), `/var/lib/oc-dev/cloud-projects/postify` (`0d92d2e`, untracked `ux-preview/`), and existing `/var/lib/oc-dev-agents/worktrees/*` were not modified.
- Production health read at 2026-12-22T17:25Z:
  - commit/bundle `f61941b4e96ba68c9ffb09192411cb223d592f80`
  - build fingerprint `7a683eff25c7df9782ba4150ac93dc903b9abadf72f286bebdf40c8ea56ddbe0` (241 files, mode `walk`)
  - db/redis/queue/worker healthy; media Cloudinary configured; latest migration `20261222090000_internal_publish`; LinkedIn API version `202611`, Meta Graph `v23.0`; queue `waiting:0 active:0 completed:20 failed:0 delayed:2`.
  - Production uptime had just reset (~221 s), consistent with the PR #103 deploy.
- Our worktree was created from `origin/master` and reset to `f61941b4` before edits. No publishing/OAuth behavior or production database was changed by this branch.

## 2. Existing analytics capabilities (pre-work)

- `/analytics` page + `/api/analytics` only reported Postify publishing volume for the signed-in user: total posts, published last 30 days, scheduled count, destination success/failure success rate, posts per platform/account, last 5 posts, 14-day daily post volume (Asia/Ho_Chi_Minh bucket SQL fixed in earlier phase).
- No provider analytics metrics, no metric snapshots, no daily provider aggregates, no sync receipts, no Brand model, no historical externally-published content ingestion, no platform freshness/coverage indicators.
- Reusable pieces identified and reused:
  - Existing `User` (owner) and `SocialAccount` entities + encrypted token helpers (`lib/secrets.ts`).
  - Existing OpenClaw brand allowlist (`POSTIFY_INTERNAL_BRANDS`) and `InternalPublishExecution.brandId` convention (reused for brand resolution; contract unchanged).
  - Existing Postify `Post`/`PostTarget` publishing history (used for publishing activity + Postify content linking).
  - Existing platform OAuth adapters/scopes (no OAuth changes made).
  - Existing PostgreSQL + Redis + Bull (repo uses Bull `4.16.5`; called BullMQ in the brief).
  - Existing app shell/sidebar/CSS variables, internal service bearer auth (`lib/cron-auth.ts`), `safeError`, rate limiter, Scheduler/worker startup pattern.
- Existing production provider inventory from repository docs/history: only LinkedIn provider credentials were known configured; Meta/Threads/X/Pinterest/Tumblr/Google/TikTok credentials were absent per 2026-12-08 operational notes. Credentials were **not** re-requested or re-read in this session; current production config presence should be confirmed in Coolify UI if needed.

## 3. Verified provider analytics capability matrix

Official docs reviewed 2026-12-22 (Microsoft Learn LinkedIn Marketing 2026-10/11, Meta Graph/Instagram/Threads documentation, Pinterest v5 docs/OpenAPI, Google YouTube Analytics/Data docs, TikTok Display API docs, Bluesky docs, Telegram Bot API, X docs, Tumblr API docs). Items not confirmed by official docs are explicitly listed as unverified assumptions in code (`lib/analytics/providers.ts`).

Legend: ✅ available/verified; ⚠️ partial/deprecated/in development; ❌ not exposed by verified API. "Existing scopes" = scopes requested by current OAuth code (OAuth save routes for most older providers do not persist granted scopes; capability evaluation infers from current app scope list when `SocialAccount.scopes` is empty and labels this as inferred).

| Provider | Verified account-level | Verified post-level | Verified audience | Historical / retention | Required scopes vs current app | Approval / blocker | Rate limits / quotas | Cost | Publishing compatibility | Collector status |
|---|---|---|---|---|---|---|---|---|---|---|
| **LinkedIn Personal** | Member aggregated post analytics (impressions, members reached, reshares, reactions, comments, saves, sends, link clicks, CTA clicks, followers gained from content, profile views from content) | `memberCreatorPostAnalytics` entity finder; DAILY or TOTAL; dateRange (daily not supported for MEMBERS_REACHED/LINK_CLICKS/FOLLOWER_GAINED/PROFILE_VIEW) | No verified follower count/demographics endpoint in reviewed docs | dateRange supported; retention window **not stated** (unverified) | Requires `r_member_postAnalytics`; current app has `r_basicprofile`, `w_member_social`, `rw_organization_admin`, `r_organization_social`, `w_organization_social` → **missing** | App permission + member consent/reconnect; possible review | Endpoint-specific daily app/member limits shown in Developer Portal Analytics; 429 throttle | No API fee documented | Unchanged member publishing (`w_member_social`) | Blocked/guarded; no call without scope |
| **LinkedIn Company Pages** | Share stats (impressions, unique impressions, clicks, likes, comments, shares, organic engagement ratio); follower time-bound gains (organic/paid) + lifetime demographics; network size; page views/clicks | Per-share / UGC post stats (lifetime only for specific posts); socialActions counts | Lifetime follower demographics by geo/function/industry/seniority/staff count/association; total via networkSizes | Share stats rolling **12 months**; follower time-bound **12 months back to 2 days before request (UTC)**; page stats DAY/MONTH (retention not stated) | Requires `rw_organization_admin`; current app already requests it (+ `r_organization_social`) → **available** (Page ADMINISTRATOR role) | Community Management Standard tier already used; Page admin role | Endpoint-specific daily limits in Developer Portal; 429 | No API fee; Career Page stats are a paid LinkedIn product and not used | Existing Company Page publishing unchanged | **Implemented** (account/daily metrics; per-post next) |
| **Instagram** | `views`, `reach`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `saves`, `shares`, `replies`, `profile_views`, `website_clicks`, `profile_links_taps`; `follower_count` (daily new followers last 30 days), `active_follower_count` (≥100 followers, from 2026-07-07), `follows_and_unfollows`; demographics ≥100 followers | Media insights: `views`, `reach`, `likes`, `comments`, `saves`, `shares`, `total_interactions`, `profile_visits`, `follows`, `reposts`; Reels watch-time/skip/crosspost metrics; Stories 24h metrics | follower/engaged/reached demographics (age/city/country/gender; top 45; ≥100 followers; estimated) | Insights stored up to **2 years**; delayed up to 48h; `viewers` 200 days; Stories 24h; albums no insights; `impressions` deprecated for media after 2024-07-02 / v22+ 2025-04-21 | Requires `instagram_basic` + `instagram_manage_insights` (+ `pages_read_engagement`, possibly ads permissions for Business Manager Pages); current app has `instagram_basic`/`instagram_content_publish` → **missing `instagram_manage_insights`** | Meta App Review + Business Verification for Advanced Access; Standard Access limited to app/managed accounts | BUC: calls/24h = 4,800 × impressions (per app+user); error 80002; usage header | No per-call fee documented | Existing Instagram publishing unchanged; needs reconnect | Blocked/missing scope |
| **Facebook Pages** | Current replacement metrics only (`page_media_view`, `page_total_media_view_unique`, `page_follows`, `page_post_engagements`, etc.); legacy `page_impressions*`/`page_fans*` deprecated 2024–2026 | Post media views/reach, reaction breakdowns, clicks, video insights via Page post insights | Legacy `page_fans` demographics partly deprecated; current docs warn in flux | Public Page data 2 years; unpublished Page data 5 days; deprecated metrics error | Requires `pages_read_engagement` + `read_insights`; current app missing `read_insights` | **Facebook integration paused by project policy** — do not resume; plus Meta App Review | Pages BUC: calls/24h = 4,800 × engaged users (page/system token); error 80001/32 | No per-call fee documented | Publishing paused; analytics collector disabled | **Paused by policy** (no network calls) |
| **Threads** | `views` (profile views time series), `likes`, `replies`, `reposts`, `quotes`, `clicks`, `followers_count`, `follower_demographics` (≥100 followers) | `views`, `likes`, `replies`, `reposts`, `quotes`, `shares` (lifetime per media; some in development; REPOST_FACADE empty) | follower_demographics by country/city/age/gender, ≥100 followers | User insights reject dates before **2024-04-13**; not guaranteed before 2024-06-01; no explicit media expiry documented | Requires `threads_basic` + `threads_manage_insights`; current app has `threads_basic`, `threads_content_publish` → **missing `threads_manage_insights`** | Advanced Access / Meta App Review | BUC: calls/24h = 4,800 × impressions (min floor 10); publishing 250 posts/24h, 1,000 replies/24h | No per-call fee documented | Existing Threads publishing unchanged | Blocked/missing scope |
| **Pinterest** | `user_account/analytics`: `ENGAGEMENT`, `ENGAGEMENT_RATE`, `IMPRESSION`, `OUTBOUND_CLICK`, `OUTBOUND_CLICK_RATE`, `PIN_CLICK`, `PIN_CLICK_RATE`, `SAVE`, `SAVE_RATE`; `/user_account` gives `follower_count`/`following_count`; top pins/top video pins | `pins/{id}/analytics` + `multi_pins/analytics`: impressions, saves, save rate, pin/outbound clicks, comments, reactions, follows, profile visits, video views/10s/95%/watch time/start; `pin_metrics` on list endpoints | Follower count; audience insights are ad-account (`ads_read`) not needed for organic accounts | **90-day lookback** for organic reporting (`start_date` max 90 days back; range ≤90 days); lifetime Pin metrics for formats since 2023-03-20 | Existing app has `pins:read`, `boards:read`, `user_accounts:read` (+ writes) → **scopes satisfied** | Standard access tier vs Trial; no new scope; **collector deferred** because Postify stores one SocialAccount per board while analytics is token-user-account scoped (per-board collection would double count) | Trial 1,000 req/day total; Standard per-category (org_read 1,000/min; org_analytics 60/min per user/app); headers/429 | No API fee documented | Existing `pins:write` publishing unchanged | **Planned** (capability verified; dedupe design required) |
| **YouTube** | `reports.query`: `views`, `engagedViews`, `estimatedMinutesWatched`, `averageViewDuration`, `averageViewPercentage`, `likes`, `dislikes`, `comments`, `shares`, `subscribersGained`, `subscribersLost`, `uniques`; dimensions day/month/video/country etc.; Reporting API reach/thumbnail reports | Channel video reports filtered by video/playlist; up to 500 video IDs per filter; traffic/device/geography/retention | Demographics/geography dimensions in channel reports | Analytics query supports start/end dates + day/month; latency 48–72h; Reporting API files expire 30/60 days; exact query lookback unverified | Requires `yt-analytics.readonly` + `youtube.readonly`; current app has `youtube.readonly`/`youtube.upload`/`youtube.force-ssl` → **missing `yt-analytics.readonly`** | Request scope + reconnect; enable YouTube Analytics API in Google Cloud; OAuth verification/API compliance audit as applicable | Data API default 10,000 units/day + 100 search/day + 100 inserts/day; Analytics API separate per-query quota in Cloud Console | Quota, no per-call fee documented; monetary metrics require YPP + monetary scope (not used) | Existing YouTube upload unchanged | Blocked/missing scope + API enablement |
| **TikTok** | `user/info` with `user.info.stats`: `follower_count`, `following_count`, `likes_count`, `video_count` | `video/list` & `video/query` public videos: `like_count`, `comment_count`, `share_count`, `view_count`; max 20/page; cursor is UTC ms (can fetch before timestamp) | No demographics/follower history verified in Display API | No time-series insights API; collect own snapshots; recent public videos paginated | Requires `user.info.basic` + `user.info.stats` + `video.list`; current app has basic/profile/upload/publish → **missing `user.info.stats`, `video.list`** | TikTok app review/scope approval | Display API 600 req/min per endpoint (sliding window; 429); posting status 30/min, upload 6/min | No API fee documented | Existing TikTok upload/publish unchanged | Blocked/missing scopes |
| **Bluesky** | `app.bsky.actor.getProfile`: `followersCount`, `followsCount`, `postsCount` (public, no auth) | `app.bsky.feed.getAuthorFeed`: per-post `likeCount`, `repostCount`, `replyCount`, `quoteCount`; cursor pagination max 100/page | No demographics/reach/impressions verified | Current profile snapshot + paginated author feed; no historical follower series/impression history; Postify stores snapshots from first sync | Public AppView no scopes; existing app-password session used only for publishing | None for public read | PDS write points 5,000/hour, 35,000/day; read/AppView app-specific limits + 429 `Retry-After` | Free | Existing app-password publishing unchanged (public collector does not need token) | **Implemented** |
| **Telegram** | `getChatMemberCount` returns channel member count; `getChat` metadata | None verified: Bot API `Message` object has no views/reactions/forward counters | None | No historical API; snapshots only | Existing bot token (`accessToken` encrypted); bot must administer channel | None | Bot broadcast limits 30 msgs/sec default (paid broadcast option); `getChatMemberCount` limit not separately documented (unverified) | Free for reads | Existing bot publishing unchanged | **Implemented** (member snapshot only) |
| **X (Twitter)** | User public metrics (e.g. followers/following/post counts) | Public: retweets, quotes, likes, replies, impressions, bookmarks; user-context non-public/organic for owned posts: URL/profile clicks, engagements, organic impressions; video public views + non-public playback quartiles | No follower demographics/history | Non-public/organic/promoted metrics only for posts created in last **30 days**; recent search **7 days**; full archive not in pay-per-usage | Existing scopes `tweet.read`, `users.read`, `offline.access` already requested | **Paid API credits required + owner approval**; no X automation enabled | Pay-per-usage; reads capped 3M posts/month self-serve; dedup 24h UTC; spending limits | **Paid**: $0.005/post read, $0.010/user read; owned reads $0.001/resource; writes separate | Existing X write publishing unchanged; no analytics calls made | **Paid not approved** (skipped, no calls) |
| **Tumblr** | `/user/info` blogs[] includes `followers`; `/blog/{id}/followers` `total_users` (OAuth) | `/blog/{id}/posts` includes combined `note_count`; `/notes` can give total_notes/likes/reblogs with extra calls | Follower count only; no demographics verified | Posts pagination limit 1–20 (`offset`/`before`/`after`); no historical series; snapshot from now | No granular scopes; existing OAuth 1.0a consumer key/secret + token/secret | Existing Tumblr app credentials | 1,000 calls/hour + 5,000/day per consumer key; per-IP limits 300/min; 429 | Free | Existing OAuth1 publishing unchanged | **Implemented** (follower snapshot + recent post `note_count` as estimated provider-defined engagement) |

### Genuine blockers / required permissions

1. **LinkedIn Personal**: add `r_member_postAnalytics` on the LinkedIn app + user consent/reconnect; retention window unverified.
2. **Instagram**: add `instagram_manage_insights`; Meta App Review + Business Verification for Advanced Access (and check `ads_read`/`ads_management` need for Business Manager-linked Pages per docs).
3. **Threads**: add `threads_manage_insights`; Advanced Access/App Review.
4. **YouTube**: add `yt-analytics.readonly`, enable YouTube Analytics API in Google Cloud, reconnect; possible OAuth verification/audit.
5. **TikTok**: add `user.info.stats` and `video.list`; app review/scope approval.
6. **Pinterest**: no new scope, but confirm Standard access and design board/user-account dedupe before enabling collector.
7. **Facebook**: paused by project policy — do not resume or request permissions in this phase.
8. **X**: paid credits and owner approval required; no read calls or automation enabled.
9. **Telegram**: shares current bot token; account count only.
10. **Bluesky/Tumblr**: free/available with existing credentials.
11. **Production env**: provider credentials were not re-requested; presence of Meta/Threads/YouTube/TikTok/Pinterest/Tumblr keys should be confirmed only by the owner in Coolify if not already known from the 2026-12-08 inventory.

### Verified vs unverified distinctions

- `lib/analytics/providers.ts` stores `verification: 'official_docs'`, `verifiedCapabilities`, `unverifiedAssumptions`, and official doc URLs per provider.
- Notable unverified items: LinkedIn personal retention, LinkedIn page statistics retention/endpoint rate limits, Threads historical expiry after floor, YouTube Analytics query quota/lookback, TikTok video object full field list/approval timeline, Pinterest Standard access status/current app, X production credit balance/user metric field availability, Instagram "in development" metric behavior, Facebook current replacement metric availability per Page type, Telegram getChatMemberCount rate limit, Bluesky AppView shared read quota.

## 4. Multi-brand analytics architecture (implemented)

Additive migration: `prisma/migrations/20261222180000_analytics_foundation/migration.sql` (not applied to production).

### Data model

- **Brand** (`id`, unique `key`, `name`, `ownerId` → User, `isActive`, timestamps). `SocialAccount.brandId` is nullable (`ON DELETE SET NULL`, indexed) so existing accounts are untouched.
- Brand resolution (`lib/analytics/brands.ts`): explicit persisted Brand + `SocialAccount.brandId` first; else existing OpenClaw `POSTIFY_INTERNAL_BRANDS` allowlist matched by owner email and account IDs; else virtual per-owner `Default brand`. Read-only resolution (no writes during GET); 200 brands × accounts fits in memory and each filter is server-scoped to the owning user. Other users' accounts/brands are never visible.
- **AccountMetricSnapshot**: point-in-time account/audience metrics (`metricKey`, preserved `providerMetric`, `value`, `unit`, `snapshotDate` date, `capturedAt`, `source`, `isEstimated`, `metadata`), unique `(socialAccountId, metricKey, snapshotDate, providerMetric)`. Used for followers etc.
- **MetricDailyAggregate**: daily provider flow metrics (`metricDate`, value, provider metric, unit, source, metadata), unique `(socialAccountId, metricKey, metricDate, providerMetric)`, indexes on account/date, metric/date, date.
- **AnalyticsContent**: normalized content item (`socialAccountId`, optional `postTargetId` unique relation to PostTarget, `providerContentId`, URL, caption, mediaType, publishedAt, source `POSTIFY|HISTORICAL|PROVIDER`, firstSeen/lastSynced, metadata), unique `(socialAccountId, providerContentId)`. Supports both Postify-published content and historical provider content.
- **ContentMetricSnapshot**: content-level snapshots per metric/date/providerMetric with unique key; optional periodStart/periodEnd.
- **AnalyticsSyncState**: per-account frequency/enabled/lastAttempt/lastSuccess/cursor/historyStart/backfillCompleted/lastError.
- **AnalyticsSyncRun**: per-attempt receipt (`kind` INCREMENTAL/BACKFILL/MANUAL, `status` RUNNING/SUCCESS/PARTIAL/FAILED/SKIPPED, windows, recordsFetched, snapshotsWritten, httpRequests, cursorBefore/After, rate-limit remaining/reset, errorCode/errorMessage sanitized, metadata), indexed by account/startedAt, status/startedAt, startedAt.
- No new infrastructure/services/dependencies; existing PostgreSQL/Redis/Bull used. Additive migration is safe for `prisma migrate deploy` at container start, but intentionally not applied to production this session.

### Metric normalization (`lib/analytics/metrics.ts`, `lib/analytics/aggregate.ts`)

Canonical keys: `FOLLOWERS`, `NET_FOLLOWER_GROWTH`, `FOLLOWER_GAINS`, `FOLLOWER_LOSSES`, `IMPRESSIONS`, `REACH`, `LIKES`, `COMMENTS`, `SHARES`, `SAVES`, `ENGAGEMENTS`, `ENGAGEMENT_RATE`, `LINK_CLICKS`, `VIDEO_VIEWS`, `WATCH_TIME_SECONDS`, `PUBLISHING_ACTIVITY`, `PROFILE_VIEWS`, `WEBSITE_CLICKS`, `WEBSITE_SESSIONS`, `WEBSITE_CONVERSIONS`.

Rules enforced in code and tests:
- **Missing ≠ 0**: provider mapper returns `null` for missing/non-finite; DB stores only present rows; API returns `null`; `sumKnown` returns `null` when none known; a real provider `0` is preserved.
- **Snapshots are not period totals**: followers are latest snapshot per account (`LATEST_SUM`) with sum-of-accounts caveat ("not deduplicated people"); net growth requires snapshot inside period + baseline before period start, otherwise `null`.
- **Reach is non-additive**: `REACH` period value is always `null`, coverage indicates accounts with daily reach; daily series is explicitly labeled `daily_sum_not_unique` and never presented as deduplicated unique people; never summed across accounts for a period total.
- **Engagement rate**: weighted `engagements / impressions` over accounts with both metrics, not average of per-account rates; `null` if denominator missing/zero.
- **Comparisons**: equal period length (always previous equal-length range), same account coverage set, same metric definition; otherwise `delta`/`deltaPct` are `null` with reason (`period_length_mismatch`, `coverage_mismatch`, `missing_period_data`, `non_additive`). Division by zero previous yields `deltaPct: null`.
- **Provider definitions preserved**: every snapshot/aggregate row stores `providerMetric` (e.g. `organizationalEntityShareStatistics.uniqueImpressionsCount`, `blogPosts.note_count`, `getChatMemberCount`), `isEstimated`, optional composition metadata (e.g. LinkedIn derived engagement = clicks+likes+comments+shares).
- **Publishing activity**: computed from Postify `PostTarget` successful publishes within period for selected accounts; complete coverage means 0 is a real count.
- Future GA4/website metrics (`WEBSITE_SESSIONS`, `WEBSITE_CONVERSIONS`) remain absent/null until a source is connected.

## 5. Dashboard design and implementation status

Implemented and browser-verified locally:
- Route `/analytics` (responsive single executive dashboard, reuses app shell/CSS variables, dense operator layout) + `/api/analytics` (compatible top-level publishing fields plus new intelligence payload).
- Header: period/UTC/previous-period summary, freshness chip, Refresh, Sync now (queues owner-scoped manual sync; rate-limited; reviewer read-only).
- Filter toolbar: 7D/30D/90D presets, custom from/to, brand, platform, account, reset. Filters are URL query params (`from`, `to`, `brandId`, `platform`, `accountId`) and server-authorize ownership, so all views are deep-linkable drilldowns (all brands overview, brand, platform, account).
- KPI cards (8 primary + engagement/audience tile grid): Followers, Net follower growth, Impressions, Reach, Engagements, Engagement rate, Publishing activity, Website clicks; plus Likes/Comments/Shares/Saves/Link clicks/Video views/Watch time/Profile views/Website conversions/Follower gains/losses. Missing shows "—"; coverage %/accounts; delta only when comparable; tooltips include definition + caveat.
- Charts: SVG trend charts for Followers (snapshot sum caveat), Impressions (daily additive), Engagements (daily additive); no external chart dependency.
- Tables: Brand comparison (clickable drilldown), Platform comparison (clickable), Top-performing content (Postify + historical; provider link if available; missing metrics "—"; source badge; snapshot date; clickable account).
- Freshness & coverage panel: account summary chips, blocked reasons, account-level capability/scope/blocker/last success/error table, collapsible 12-provider capability & blocker matrix.
- Publishing activity section: Postify-only summary, daily bar chart, platform breakdown, recent activity.
- Honest empty state when no provider data; **Development fixtures** amber banner when fixture data is present (`dataOrigin: fixture`, detected by `fixture` brand key or `ANALYTICS_FIXTURE_MODE=true`); production never seeded with fake data.
- Isolated fixture seeder: `scripts/seed-analytics-fixtures.ts` (refuses production / non-local DB; fixture user `analytics-fixture@local.invalid` with local-only password `analytics-fixture-dev-only`, brands `fixture-brand-alpha/beta`, 5 accounts, 65 days metrics, 4 content rows, Postify-linked target, sync states). Not run in production.
- Run stats measured locally on isolated fixture: first load 2.55 s via `next start` local; 5 sequential `/api/analytics` requests 217–307 ms; browser E2E all assertions passed.

## 6. Synchronization architecture

- Separate Bull queue **`postify:analytics`** (publish queue `postify:publish` untouched). Analytics processor/schedule registered fail-soft from `lib/worker.ts` (dedicated worker / legacy local) and `instrumentation.ts` (legacy web mode); errors logged/captured, never thrown into publishing startup or shutdown. Shutdown closes analytics queue best-effort.
- Jobs:
  - `analytics-sync-account` `{accountId, mode, windowStart?, windowEnd?, force?}` — runs capability gate, window resolution, collector, persistence, receipts.
  - `analytics-sync-all` — repeatable cron `ANALYTICS_SYNC_CRON` default `0 */6 * * *`, jobId `postify-analytics-sync-all`; scans active accounts up to `ANALYTICS_MAX_ACCOUNTS_PER_RUN` (default 2000), checks capability/collector/enabled state and sync frequency (`AnalyticsSyncState.syncFrequencyMinutes`, default 360 min), enqueues due jobs with deterministic slot jobId dedupe.
  - `ANALYTICS_SYNC_ENABLED=false` skips registering scheduled repeatable job; manual API still works.
- Incremental window: default initial 30 days (`ANALYTICS_INITIAL_SYNC_DAYS`), afterwards last success date minus 1 day overlap; backfill default 90 days (`ANALYTICS_BACKFILL_DAYS`) with explicit `windowStart/windowEnd`; clamped to each provider's `maxBackfillDays` (LinkedIn Page 365) and today; invalid dates/order rejected.
- Retries/rate limits: Bull attempts 3 default; custom `postify-analytics` backoff uses `AnalyticsProviderError.retryAfterMs` (clamped ≤15 min) or exponential 10s/20s; collectors parse HTTP 429 / `Retry-After` and provider-specific Telegram `retry_after`; queue concurrency default 2 (`ANALYTICS_SYNC_CONCURRENCY`), lock 180 s. 401/definitive provider errors recorded as FAILED with sanitized message; partial endpoint 403 on LinkedIn Page records warning → run PARTIAL.
- Deduplication: deterministic queue jobIds for scheduled/manual slots; unique composite upsert keys for every metric/content row; sync receipts per attempt; content link step idempotent; Postify origin/caption preserved when provider upserts linked content.
- Collectors (`lib/analytics/collectors/`):
  - **LinkedIn Page**: implemented account snapshot (networkSizes), daily share/follower/page stats within retention (existing `rw_organization_admin` scopes/token). Per-post statistics next roadmap.
  - **Bluesky**: implemented public profile follower snapshot + paginated author feed content/engagement snapshots (skips reposts/replies/other authors; no fabricated derived engagement when a component is missing; backfill cursor). Public API needs no OAuth token.
  - **Telegram**: implemented `getChatMemberCount` snapshot only (no post metrics exposed by Bot API).
  - **Tumblr**: implemented `userInfo` follower snapshot + recent posts `note_count` → provider-defined `ENGAGEMENTS` (estimated, combined notes); OAuth1 credentials decrypted in memory only.
  - **LinkedIn Personal**: guarded collector skips with `missing_scope:r_member_postAnalytics` and performs no request; if scope added later still gated on live canary.
  - **Facebook**: paused; capability gate returns SKIPPED and no network request.
  - **X**: paid not approved; capability gate returns SKIPPED and no network request; no automation.
  - **Instagram/Threads/YouTube/TikTok**: capability gates return missing scopes; no network calls.
  - **Pinterest**: verified capability, collector deferred (board-scoped `SocialAccount` vs token-user-account analytics would double count; needs hierarchy/dedupe).
- Sync failures are isolated: analytics sync uses own queue; tests verify blocked syncs record SKIPPED receipts without network and publishing tests remain green; no changes to `lib/publisher.ts`, OAuth routes, schedule fencing or publish claims.

## 7. OpenClaw / future integration readiness

Implemented:
- **Read-only OpenClaw API**: `GET /api/internal/analytics/overview?brandId=&from=&to=&platform=&accountId=` — service bearer (`POSTIFY_INTERNAL_SERVICE_SECRET`) constant-time auth, brand must exist in `POSTIFY_INTERNAL_BRANDS` with owner email finding a Postify user; brand-scoped account filtering; fail-closed 503 if unset, 401 invalid, 403 unauthorized brand, 404 missing owner/outside account; no tokens/secrets in response; `Cache-Control: no-store`; returns same normalized dashboard data for Sunny/OpenClaw/specialist agents. No write/orchestration functionality added to Postify.

Designed (not implemented — intentionally future):
- **GA4 / UTM attribution**: `MetricDailyAggregate.source` and `WEBSITE_SESSIONS`/`WEBSITE_CONVERSIONS`/`WEBSITE_CLICKS` canonical keys reserve the shape; add a future `AnalyticsConnector` per owner/brand/site with OAuth/service credentials and a collector writing daily rows keyed to property/site; add `TrafficAttributionDaily` by `utm_source/medium/campaign` once UTM mapping exists; never conflate platform link clicks with GA4 sessions (coverage/caveat already separate). No new paid service is needed unless owner enables GA4 API (free).
- **CSV/Excel/PDF reporting**: derive exports from the same `/api/analytics` payload/service; add streaming CSV endpoint first (no dependency), then server-generated XLSX/PDF in a follow-up (avoid heavy dependencies; evaluate lightweight libraries only when needed). Exports must preserve nulls/coverage/caveats and include period/filter metadata.
- **Sunny executive reporting / specialist analytics agents**: consume `GET /api/internal/analytics/overview` + capability matrix; read-only, service-auth, brand allowlisted; no Postify orchestration.
- **FREE_ONLY AI recommendations**: Postify should not call paid AI APIs. Implement deterministic rule-based recommendation engine over normalized metrics + coverage (e.g., missing-scope prompts, low coverage, top content patterns, engagement-rate anomalies with minimum sample/coverage thresholds, no fabricated advice when data incomplete). If an external agent enhances recommendations, route only through FREE_ONLY model routing outside Postify and never send tokens/secrets; label estimates and never treat missing metrics as zero.

## 8. Tests, build, browser E2E, performance

Executed on 2026-12-22 in isolated worktree with isolated PostgreSQL database `postify_analytics` (port 55436/55433 local cluster) and Redis DB 14:
- `npx tsc --noEmit` — pass.
- `npm run lint:gate` — pass `ESLint warning gate passed: 28/29` (no new warnings; existing baseline retained).
- `npx tsx --test --test-force-exit tests/*.test.ts` — **303/303 pass** (includes new `analytics-metrics`, `analytics-capabilities`, `analytics-collectors`, `analytics-dashboard`, `analytics-sync`, `analytics-queue`, `analytics-internal-api`; full existing regression suite including publishing/OAuth/queue/schedule tests; one local run needed `chmod g-s` on worktree migration dirs because Node 24 `cpSync` hit EPERM preserving setgid on this shared filesystem — repo files unchanged; CI Node 22 unaffected).
- `npx next build --webpack` — pass; `/analytics`, `/api/analytics`, `/api/analytics/sync`, `/api/internal/analytics/overview` emitted.
- `npm run build:worker` — pass (`dist/worker/worker.js` 1.3 MB).
- Browser E2E (Playwright Chromium, local `next start` production build, fixture DB, credentials login):
  - 1440/1280/1024/768/430/390/375/320 px: horizontal overflow 0 at every width; sidebar collapses correctly, mobile topbar visible ≤767, no console errors, no page errors.
  - Fixture banner, 8 KPI cards, Reach honest message, 3 SVG trend charts, 2 brand rows, 3 platform rows, 4 top content rows, freshness panel, publishing panel, brand drilldown URL/rows, account drilldown, 7D preset: all pass.
  - API timing sample 217–307 ms (5 requests, 65-day fixture data).
- Scalability benchmark (isolated DB, temporary user cleaned up): 200 brands, 1,000 accounts, 240,000 `MetricDailyAggregate` rows + 3,000 follower snapshots + 1,000 sync states:
  - filtered single brand: ~206 ms; all-brands overview: ~1.6–3.8 s depending on host CPU (measured 1.6 s / 2.1 s / 3.8 s across runs), response ~732 KB after compact comparison metrics (down from 1.3 MB).
  - Next optimization for >200 brands: short-TTL Redis response cache per owner/filter + optionally database brand-level rollups; indexes already cover account/date + metric/date; response compaction reduced payload ~44%.

## 9. Deployment status

- **Superseded by ANALYTICS-02**: this ANALYTICS-01 baseline was deployed later through ANALYTICS-02 (see Deployment section at top; production commit `38e8be7`, migration `20261222180000_analytics_foundation`). Historically it was not deployed as of 2026-12-22.
- Reason: explicit instruction not to make production database changes while the concurrent social media account activation session is in progress; PR #103 had just merged/deployed minutes before this work. This branch's migration is additive and `prisma migrate deploy` runs at container start, but the coordinated merge/deploy is intentionally deferred.
- Branch pushed to origin: `feature/social-analytics` (implementation commit `a8c43dd20710bc97b30bfe626dd77f2e64624659`, plus docs follow-ups; see `origin/feature/social-analytics`) (PR creation link: `https://github.com/applabx/postify/pull/new/feature/social-analytics`). No PR was auto-opened from this environment (no `gh`/API token); no automatic merge workflow is triggered because auto-merge is restricted to `phase-*` branches and the required branch name is `feature/social-analytics`.
- Production master remained `f61941b4e96ba68c9ffb09192411cb223d592f80` at final check (health healthy, latest migration `20261222090000_internal_publish`).
- Post-merge verification plan: coordinate with account-activation session; merge PR when active work quiescent; Coolify source build/release pipeline applies `20261222180000_analytics_foundation`; verify `/api/health` commit/fingerprint + `db/redis/queue` healthy; authenticated `/analytics` load, all brands/brand/platform/account drilldowns, freshness/blocker panel, `/api/analytics`, `/api/internal/analytics/overview` with service bearer/brand; confirm existing publishing canary unaffected; rollback = revert merge commit (tables additive, no destructive changes).

## 10. Remaining roadmap

1. Coordinated PR merge + production migration/deploy + authenticated production acceptance (blocked this session by concurrency restriction).
2. Provider scope/approval activation per owner decision (LinkedIn `r_member_postAnalytics`; Meta Instagram insights + review; Threads insights + review; YouTube Analytics scope/API enablement; TikTok stats/video scopes; Pinterest Standard access + dedupe design; X only if owner funds/approves credits; Facebook remains paused).
3. Implement gated collectors once scopes/approvals exist, with live canaries and fixture tests: Instagram (account + media + demographics, 2-year backfill), Threads (media + user insights, since 2024-04-13), YouTube Analytics (channel reports, watch time/demographics, Reporting API reach if needed), TikTok (snapshots + video pagination, no fabricated time series), Pinterest (board/user account hierarchy or dedupe layer; 90-day window + top pins), Facebook only if policy lifts, X only if paid approval and explicit owner authorization (read-only, no automation).
4. LinkedIn Page per-post content statistics + shares/ugc post list linking to PostTarget; LinkedIn personal collector live canary when scope granted.
5. Historical backfill UX/status (progress indicators, manual per-account backfill windows in dashboard), sync frequency UI, alerting on stale/error/failed syncs.
6. GA4/UTM connector + attribution coverage; website traffic/conversions in dashboard.
7. CSV/Excel/PDF exports; Sunny/openclaw scheduled reporting (read-only API already available); FREE_ONLY deterministic recommendation rules; optional specialist agent integration.
8. Scale hardening for >200 brands: Redis short-TTL cache, brand/platform rollup tables or materialized views, incremental aggregate refresh, response pagination for account options, observability metrics for sync duration/quota.

## 11. Unavoidable owner actions

- Approve/coordinate merge of `feature/social-analytics` after the concurrent account-activation work is safe (no routine terminal commands required from owner; use normal PR/merge flow or authorize maintainer).
- Provider permission actions only if analytics for those providers is desired: LinkedIn `r_member_postAnalytics` app permission + reconnect; Instagram `instagram_manage_insights` + Meta App Review/Business Verification; Threads `threads_manage_insights` + Advanced Access; YouTube Analytics API enablement + `yt-analytics.readonly` + reconnect; TikTok `user.info.stats` + `video.list` + review; Pinterest Standard access confirmation (plus collector dedupe work); X paid credits only with explicit approval (not required for foundation); keep Facebook paused unless policy changes.
- Confirm production env provider availability in Coolify UI only if not already known (do not send secrets in chat); no new analytics env vars are mandatory (optional tuning vars documented in `env.example`).
- No owner QA/terminal work is needed for the implemented foundation; isolated fixtures and automated tests cover it.

## 12. Implementation file map

- Schema/migration: `prisma/schema.prisma`, `prisma/migrations/20261222180000_analytics_foundation/`
- Core: `lib/analytics/{types,metrics,providers,brands,dates,http,store,sync,queue,aggregate,contracts,dashboard}.ts`
- Collectors: `lib/analytics/collectors/{shared,linkedin,bluesky,telegram,tumblr,index}.ts`
- APIs: `app/api/analytics/route.ts`, `app/api/analytics/sync/route.ts`, `app/api/internal/analytics/overview/route.ts`
- UI: `app/analytics/page.tsx`, `app/analytics/analytics.module.css`
- Worker wiring: `lib/worker.ts`, `instrumentation.ts`
- Fixtures/script: `scripts/seed-analytics-fixtures.ts`
- Tests: `tests/analytics-{metrics,capabilities,collectors,dashboard,sync,queue,internal-api}.test.ts`
- Env/docs: `env.example`, `TODO.md`, `HANDOFF.md`, this file.
