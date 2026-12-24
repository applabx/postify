# HANDOFF.md

## POSTIFY-ANALYTICS-06 social attribution, GA4 connector, website registry, UTM and business outcomes (2026-12-24)

- **Context/baseline**: production inspected at `3f2ec8b` (`fdb82fd` + OC06 docs); actual live state 32 connected accounts (24 LinkedIn Pages, 1 LinkedIn Personal, 1 Threads, 1 Instagram, 1 Bluesky, 1 Telegram, 2 Facebook Pages incl. new Tumblr `9cv9recruitmentagency`), 27 analytics-active, 32/32 inventory, OpenClaw `9cv9` = 7 accounts (incl. Tumblr), Unclassified 25, persisted Brand rows 0, latest migration `20261223190000_telegram_prospective_history`. Preserved concurrent OC06 changes; no publishing credentials/destinations, auth config or OpenClaw mappings modified.
- **Schema (additive migrations `20261224090155_analytics_ga4_attribution`, `20261224091536_ga4_compat_columns_real`)**: `Website`, `WebsiteConversionEvent`, `Ga4DailyMetric` (dimensionKey unique dedupe), `Ga4SyncState`, `Ga4SyncRun`, `Ga4Connection`, `BrandSuggestionDecision`, `UtmConfiguration`, `UtmLink`; Website unique `(ownerId, canonicalHostname)` and `(ownerId, ga4PropertyId)` prevent duplicate property aggregation. No existing table data altered; rollback to `3f2ec8b` is code-only compatible (old client ignores new tables/columns). Pre-deploy backup note: Coolify managed Postgres backup API/console is not accessible to agents and prior ops doc listed manual backups as not yet configured; migration is purely additive and rollback does not require DB restore. Verify/take a Coolify backup as owner if required before merge.
- **Brand classification**: `lib/analytics/brand-suggestions.ts` derives evidence from OpenClaw locks, internal publish ledger (`InternalPublishExecution.brandId`), owner-configured website domains, inventory profile URLs and recent linked public domains; returns proposed brand/key, evidence, confidence, conflicts, linked domains and always `requiresOwnerConfirmation`; never uses account name/handle alone. `BrandSuggestionsPanel` provides consolidated bulk approve/correct/reject; `POST /api/brands/suggestions/review` creates/reuses persisted Brand only on owner action, assigns via existing lock-safe bulk path, records decisions, preserves OpenClaw locks, invalidates cache; rejected suggestions hidden from pending; historical aggregation updates dynamically. Newly connected accounts auto-register in inventory via authoritative provider identity (sync start, portfolio read self-heal, periodic sync-all), no duplicates/archived preservation.
- **GA4 connector**: read-only scope `analytics.readonly` only. Auth modes: stored encrypted OAuth refresh token (Connect GA4 button if Google client creds exist, `/api/oauth/ga4/start|callback`), `GA4_REFRESH_TOKEN` env + client creds, `GA4_SERVICE_ACCOUNT_JSON` or email/private-key env. Admin API read-only discovery (accountSummaries, property, dataStreams, keyEvents); Data API runReport/checkCompatibility; local schema validation; retry/backoff honoring Retry-After; 401 refresh; permission/rate-limit diagnostics sanitized; quota notes (200k tokens/property/day standard free tier). No paid services/GA360/warehouse/Admin writes.
- **GA4 sync**: daily incremental cron (`0 2 * * *` UTC default) + manual + resumable chunked backfill (`GA4_BACKFILL_CHUNK_DAYS` default 30, max 730 days, cancellation) on analytics Bull queue; idempotent per-report window replacement/dedupe; reports date_totals/traffic_source/campaign/landing_page/content(utm_content)/device/country/configured conversion_events; preserves property timezone/currency; metadata warnings/thresholding/quota; state/run APIs/UI; tests cover fixture sync/idempotency/backfill chunk resume/incompatible report skip.
- **Traffic/attribution/UTM/conversions**: `/api/analytics/traffic` + `TrafficWorkspace` tab with deterministic exact UTM vs inferred referral/paid classification, no provider-click=sessions assumption, non-additive active/new users only via single-property live aggregate (never summed across days/properties), revenue per currency only (mixed withheld), configured event counts distinct from converting sessions/users (unavailable from report), session key event rate separate; landing/campaign/content/device/country comparisons; content/account attribution only via saved UtmLink or unique deterministic account token; deterministic descriptive analysis (top brand social traffic, platform engaged sessions, campaign key events, landing social traffic, tracked content visits/outcomes) with non-causal/no-ROI caveats. UTM module deterministic platform/account/content token, canonical URL preservation/no duplicate UTM params, canonical article identity ignores tags/fragments, opt-in config disabled default, preview/save tracked links only, no publisher changes/historical rewrites; tests prove tagged variants share canonical key and cannot bypass internal publish approval duplicate safeguard.
- **Performance**: dashboard cache v3 fresh 60s + stale-while-revalidate 300s + background refresh + freshness headers/UI chip + cache stats in `/api/analytics/sync`; prewarm job every 5 minutes + startup warm on analytics queue; `queryFlowTotals` rewritten per-day hash aggregation; existing 200-brand/1,000-account/240,000-row benchmark rerun (see results section below). No new infra/deps.
- **Local verification**: `tsc --noEmit` clean; lint gate 28/29; full regression 353 pass/0 fail/8 skipped; webpack build pass; worker build pass; local Playwright E2E desktop 1280 + mobile 390/375/320 passed zero overflow/no console errors (traffic/filters, suggestions approve, website registry, UTM preview/save, accounts, cache stats). Local DB migration applied; fixture seed extended with website/GA4/UTM/suggestion evidence.
- **Owner actions**: review/approve/correct/reject 25 Unclassified suggestions (no auto-assignment); configure read-only GA4 authorization + grant Viewer on properties, then add/validate websites, map existing key events and backfill; remaining provider permissions unchanged; Facebook paused; X paid-disabled; $0 incremental running cost.
- **Live deployment & acceptance (2026-12-24 ~20:00 UTC)**: PR #131 merged `phase-analytics/analytics-06` as `06ed5bfc5ff6ece9a31dc6bc51aeddc444a258c8`; production health ok, latest migration `20261224091536_ga4_compat_columns_real`, db/redis/queue/worker healthy. Concurrent OpenClaw activation updated authoritative `POSTIFY_INTERNAL_BRANDS`: live state is 32 connected accounts with 10 OpenClaw effective brands (29 accounts: `9cv9` 18, `jobsrefer` 3, `ao-dai-store`/`applabx`/`gils-product-studio`/`invest-vietnam`/`nghe-dev`/`postify`/`sunnyanhanh`/`urbancv` 1 each), 3 Unclassified (`Gilbert Neo` LinkedIn Page + LinkedIn Personal, `9cv9 Vietnam` Facebook Page), 0 persisted Brand rows, inventory 32/32, 27 analytics-active, 3 partial UGC (Invest Vietnam/Nghe Dev/Sunny), 3 requires permissions, 2 Facebook paused, 0 failed/stale. Suggestions: pending 3 unresolved, confidence none, no auto-assignment, no production review decisions applied. GA4 live authorization unavailable/permission-blocked (`configured:false`, no websites/properties); Traffic workspace shows explicit owner-action state and null KPIs (`no_websites_configured`/`no_configured_conversion_events`); no live GA4 claims. UTM preview live-verified read-only (`taggedUrl` preserves `ref` + `#section`, single utm set, canonical key ignores tags, auto insertion disabled). Production desktop + mobile 390/375 screenshots in `/tmp/opencode/analytics06-screenshots/`.
- **Live queue/cache observations + follow-up fixes**: initial deploy exposed a rolling-deploy race: boot prewarm job `analytics-warm-dashboard` failed once with "Missing process handler" on old container, and 15-min prewarm job id collided with failed id; dashboard showed partial coverage 4 vs portfolio 3 because Tumblr content-level ENGAGEMENTS was counted as expected account metric in dashboard. Follow-up PR #132 (`phase-analytics/analytics-06-fixes`, merge `6c55217d14137a6c2aa476ab84ab4554c6ef94be`) fixed maintenance-job resolved classification via later same-name completed jobs, unique 5-min prewarm slots, `EXPECTED_METRIC_KEYS.TUMBLR=['FOLLOWERS']`, and explicit account IDs for all-owner dashboard queries. Final live state on `6c55217`: health ok, latest migration `20261224091536_ga4_compat_columns_real`, queue diagnostics raw 20 / resolved 20 / active unresolved 0 (warm failure resolved by later success 20:25:00Z), Redis cache stats prewarm 3 / hitMemory 5 / stale 9 / backgroundRefresh 5, repeatable schedules: sync-all next 2026-12-25T00:00Z, GA4 sync-all next 2026-12-25T02:00Z, prewarm every 5 min; dashboard partial coverage 3 matching portfolio. Live performance on `6c55217`: warm SSR reload TTFB 352–579ms, FCP 392–620ms, load 401–840ms (SSR 8 KPI cards; cached view chip 25–32s); warm `/api/analytics` end-to-end 547–810ms with server auth+data 3–8ms, decoded 107,663B (~107.7KB); cold all-brands unique period MISS server data 649ms (total 653ms, end-to-end 1,827ms), cold filtered brand 9cv9 server data 38ms (end-to-end 606ms); Traffic API cold 298ms/data 8ms, warm 284ms/data 1ms; portfolio 657ms; sync 336ms. 200-brand/1,000-account/240,000-metric-row benchmark (stabilized ANALYZE harness, local PG16+Redis): direct all p50 1,601ms/p95 1,896ms, direct filtered p50 142ms/p95 150ms, cache cold all p50 1,631ms/p95 1,723ms, cache cold filtered p50 171ms/p95 190ms, cache warm all p50 1ms/p95 3ms, filtered p50 1ms/p95 2ms, response 115.2KB; improvement vs pre-fix local benchmark direct all p50 2,499ms/cache cold 2,165ms. Local verification after fixes: 369 tests / 368 pass / 1 skipped / 0 fail; tsc clean; lint gate 28/29; plain `npm run build` + webpack build + worker build pass; fresh DB migrate deploy 26 migrations applied (9 new tables verified); local Playwright ANALYTICS-06 10 checks + ANALYTICS-05 regression 10 checks passed desktop/mobile 390/375/320. Production desktop/mobile (390/375 authenticated embedded viewport) screenshots in `/tmp/opencode/analytics06-screenshots/`.

## OC-SOCIAL-06 new platform onboarding + safeguards (2026-12-24, OpenCode)

- Connected existing accounts without paid services/new agents/infra/limits: **Bluesky** `9cv9recruitment.bsky.social` (DID `did:plc:zpueuw2rkwmbzunwgvmkrt5u`, owner-entered App Password, Postify account `cmy0k8ws80001ph9oa68yxcha`); **Instagram** `@9cv9official` (IG user `17841444379383183`, Postify account `cmy0m7xf40005ph9o47uvs1xh`) and **Facebook** `9cv9 Singapore` Page `1782279662065630` (Postify `cmy0m7x6u0003ph9orboqsloh`) via Postify's existing Meta connector using business portfolio `9cv9` (owner explicitly approved; restricted `9cv9.official` Page/`9cv9 (Vietnam)` portfolio untouched); **Tumblr** new official blog `9cv9recruitmentagency.tumblr.com` (owner created; Postify account `cmy19rmmd0001xjgmw2vesbyj`).
- Meta OAuth: added `business_management` scope to list/authorize business-owned Page+linked IG (verified live). Instagram independent Login API is not offered for the current Postify Threads app (newer app; only Unified Login requiring business portfolio ownership or Facebook Login); existing legacy app already has Instagram Graph API via Facebook Login.
- Postify history/internal publish: added Facebook Page posts, Instagram media, Bluesky authored posts (public AppView; skips reposts/replies; extracts link-facet URLs for exact-URL dedup), Tumblr blog posts (OAuth1; encrypted token secret) to `/api/internal/history`; added Bluesky and Tumblr to `INTERNAL_PUBLISH_PLATFORMS` with canonical provider URLs; fixed Tumblr OAuth 1.0a RFC5849 signing/request-token-secret persistence (new `lib/oauth/oauth1.ts`) and NPF image MIME detection. Added `business_management` to Meta OAuth scopes. PRs #123, #124, #126 merged; production live at `fdb82fdb216d2f0052566c522a1238b1407091ae`, health `ok`.
- Deployment/config: Coolify `POSTIFY_INTERNAL_BRANDS.9cv9` platforms includes facebook/instagram/threads/telegram/linkedin/bluesky/tumblr and exact Postify accounts; Tumblr OAuth consumer key/secret stored directly in Coolify env (never printed); OpenClaw engine 64/64 tests pass, deployed; registry bound `facebook-9cv9-singapore`, `instagram-9cv9-official`, `bluesky-9cv9-recruitment`, `tumblr-9cv9-recruitmentagency` as `postify_api` verified/enabled.
- Live history sync + dedup: Bluesky 1,633 records (17 pages, 1,531 canonical URLs via facet links); Facebook 61 (2019-2022, 3 canonical; attachment links); Instagram 3,548 (36 pages, 2,899 canonical); Tumblr 0 (new blog, usable/empty); all coverage complete/usable. Exact-URL checks returned `exact_duplicate` for known Bluesky/Instagram/Facebook articles; fresh URLs returned `eligible_for_review` on all; 14-day semantic comparison verified on Bluesky/Instagram. Telegram remained operational; fixed stale `lastError` after transient 502 causing false `usable:false`, deployed and verified `usable/tracking_reliable:true`. No live native Telegram post observed yet.
- Blocked/deferred: Pinterest app `1660218` still Trial access pending (secret unavailable; env not set); Google Business Profile owner marked not eligible/needs review (no Google login/Cloud/API request/connector); X has no free API tier in 2026 (pay-per-use, owner-manual only); restricted Facebook Page stays owner-manual via Meta Business Suite. Postify Accounts "Check connections" showed pre-existing LinkedIn identity probe HTTP 403 for LinkedIn rows (unchanged, separate review recommended).

## POSTIFY-ANALYTICS-05 multi-brand organization, executive dashboard, content analytics, performance & mobile acceptance (2026-12-24)

- **Context**: preserved existing owner browser session (desktop channel disconnected mid-work and was reconnected by owner without re-auth; no credentials/cookies extracted). Actual production state was 31 connected accounts after concurrent OC06 activation (24 LinkedIn Pages, 1 Bluesky, 1 Telegram, 1 Threads, 1 Instagram, 1 LinkedIn Personal, 2 Facebook Pages) rather than the 28-account baseline; all results reflect the live 31-account state. No new Prisma migration; rollback is revert of phase PRs, additive inventory rows only.
- **Implemented + deployed (main commit `2815497`, PR #122 / master `56045c9`, production currently includes concurrent OC06 `0a880f6`)**: server-rendered `/analytics` initial dashboard data; workspace tabs Overview/Brands/Content/Accounts & inventory/Operations; compact executive overview + factual Performance Change Diagnostics; brand performance workspace with account-level comparisons & account drilldown; mapping review UI + Unclassified accounts view + bulk brand assignment API with OpenClaw lock preservation/cache invalidation/linked-inventory sync; bulk inventory registration API + auto provider-identity linking/dedupe/archive preservation; advanced content analytics API/detail/UI; content analysis (frequency, format, day/hour UTC, engagement distribution, age, repeated URLs) with explicit non-causal caveats and missing-metric exclusion; queue failure diagnostics distinguishing 24 resolved historical failures from active unresolved; provider coverage expectation fix for follow-only collectors; repeated URL backslash normalization; mobile chip overflow fix; `Server-Timing` on `/api/analytics`.
- **Live verified data**: bulk registered all 31 connected accounts into AccountInventory (31 added, 0 errors, 0 duplicates; 31/31 coverage; metrics unchanged); Production 30D totals `2026-11-25→12-24` vs prior `10-26→11-24`: followers 178,966 snapshots (26 accounts), impressions 20,068 (24 accounts) vs 47,397, engagements 369 vs 413, likes 325 vs 238, link clicks 47 vs 171, comments 0 vs 4, shares -3 vs 0, profile views 304 vs 355, publishing 3 vs 0; 26 analytics-active (24 LinkedIn Pages: 21 active+3 partial UGC, Bluesky, Telegram), 3 requires permissions, 2 Facebook paused, 0 failed/stale; 4 legacy UGC warnings preserved. Verified brand mapping: `9cv9` OpenClaw allowlist 6 accounts, Unclassified 25; zero persisted explicit Brand rows.
- **Content analytics live**: 40,973 total content rows (40,971 native/historical + 2 Postify-linked; reconciles 40,973 discovered vs 40,971 imported exactly); total coverage 2,869 with metrics (7.0%); 30D scope 1,550 posts (1,124 metrics/72.5%, 426 missing; 2 Postify/1,548 native); detail snapshots, search/filter/sort/low-performing work; repeated URL performance, format/day/time/age/frequency/distribution rendered; missing metrics excluded from averages/never labelled underperforming.
- **Performance diagnosis (factual, not causal)**: impression decline -27,329 (-57.7%) with same 24/31 accounts reporting and 30/30 days both periods; engagement -10.7%; decline concentrated in four LinkedIn Pages (`9cv9` -10,952, `9cv9 Tech Hiring` -7,339, `9cv9 Indonesia` -5,762, `9cv9 Vietnam` -4,776; combined -28,829) partly offset by `9cv9 UAE` +1,224 and `AppLabx` +1,151; historical content volume current 1,550 vs previous 1,679 (-7.7%) and Postify publishing 0→3, so not explained by publishing inactivity; both periods inside 90d backfill, coverage/day completeness equal; engagement rate comparison withheld due 11 vs 12 denominator-account mismatch. UI/API show these diagnostics factually.
- **Synchronization live verified**: scheduled runs at 00:00 and 06:00 UTC healthy (20 incremental: 17 SUCCESS, 3 PARTIAL UGC warnings, 0 FAILED); queue failed count 24 preserved historical jobs all classified resolved vs later success, active unresolved 0; next repeatable sync `2026-12-24T12:00:00Z`; Bluesky new account synced automatically at 00:00 (300 posts/1,501 metrics) and manual backfill completed (9,799 records/8,166 snapshots/18 HTTP requests); scheduled queue idempotent, no repeated manual sync to maintain normal collection.
- **Performance before/after**: before KPI ready ~3.44s, warm API 620–650ms, 78KB; after SSR initial HTML (warm reload TTFB ~287–311ms, FCP ~336ms, load ~528–559ms; cold MISS TTFB ~2.6s), warm API 461–547ms 88KB decoded (~15KB gzip; <100KB target met; <400ms warm not met end-to-end; local server timing auth+data ~5ms, production network baseline ~280ms). Content API MISS ~2.2–2.6s / HIT 270–506ms; portfolio ~350–707ms; sync diagnostics 292–954ms. No new infra.
- **Verification**: tsc clean; lint gate 28/29; full regression **336/336**; webpack + worker builds pass; local Playwright production-build E2E desktop/mobile 320–390 zero overflow/no console errors; authentic production desktop acceptance and true 390/375 CSS px mobile acceptance via same-origin authenticated production srcdoc viewport in the existing browser session (no credential extraction), including account drilldown overflow defect found (14px chip) and fixed locally/verified; screenshots under `/tmp/opencode/analytics05-screenshots/`.
- **Owner actions**: confirm brands/ownership and bulk-assign the 25 Unclassified accounts (candidate names only — no inference); request provider scopes/approvals and reconnect where desired; keep Facebook paused and X paid-disabled. Incremental running cost: $0 (existing infra/provider free tiers; no new paid API/infrastructure).

## POSTIFY-ANALYTICS-04 live operational activation and real portfolio analytics (2026-12-23)

- **Authenticated acceptance**: after one owner sign-in in the Review-pane browser, production `/analytics`, `/api/analytics`, `/api/analytics/portfolio`, `/api/analytics/sync`, `/api/analytics/backfill`, `/api/analytics/provider-actions`, `/api/account-inventory` were exercised directly (no fixture banner; genuine `dataOrigin: production`).
- **Live portfolio**: 28 connected accounts — 24 LinkedIn Company Pages, 1 LinkedIn Personal (`r_member_postAnalytics` missing), 1 Threads (`threads_manage_insights` missing), 1 Telegram channel `9cv9 Official`, 1 Facebook Page inactive/paused. Effective brands: OpenClaw `9cv9` (3 accounts) + virtual Default brand (25). Persisted explicit brands 0; active inventory 0 (all 28 connected not linked). Temporary UI inventory acceptance record was added, verified excluded from KPI totals, and archived; no active inventory pollution.
- **Collector fixes deployed**: LinkedIn Rest.li 2.0 time-bound queries now send raw tuple syntax (`timeIntervals=(timeRange:(start:...,end:...),timeGranularityType:DAY)`) with raw parentheses/commas/colons while entity URNs remain encoded; raw `shares=List(...)` queried with compatibility retry; `/api/analytics/sync` exposes sanitized run warnings; `ugcPosts` batch is skipped with explicit `post_statistics_ugc_unsupported` warning because LinkedIn rejects the documented parameter with HTTP 400 (confirmed live and via Microsoft Q&A) — unsupported legacy UGC post-level metrics remain missing, not zero.
- **Activation + backfill**: 25 eligible accounts (24 LinkedIn Pages + Telegram) now have real production metrics; latest runs SUCCESS/PARTIAL, 0 failed accounts. 90-day backfill `2026-09-25 → 2026-12-23` reached 25/25 terminal (21 COMPLETED, 4 COMPLETED with warnings), 0 failed/in progress, 40,653 posts discovered / 40,651 imported, 41,924 metrics retrieved, earliest content `2018-06-25`, earliest metric `2026-09-25`. Four Pages (`9cv9 UAE`, `Invest Vietnam`, `Nghe Dev Tech Community`, `Sunny & AnhAnh Productions`) are partial-coverage only for missing legacy UGC post metrics; account-level daily metrics are present.
- **30D production totals (`2026-11-24 → 2026-12-23`, compared with `2026-10-25 → 2026-11-23`)**: FOLLOWERS 178,951 across 25 accounts (sum of snapshots, caveated not deduplicated); IMPRESSIONS 20,357 across 24 accounts (prev 48,215); ENGAGEMENTS 376 across 24 (prev 412); LIKES 329; COMMENTS 0; SHARES -3 (provider net share removals on two Pages, preserved not clamped); LINK_CLICKS 50; PROFILE_VIEWS 307; FOLLOWER_GAINS 51; ENGAGEMENT_RATE 1.85% weighted; REACH/NET_FOLLOWER_GROWTH/FOLLOWER_LOSSES null (missing/non-additive preserved); PUBLISHING_ACTIVITY 3 Postify history posts. Brand isolation: `9cv9` 13,067 followers / 2,597 impressions / 61 engagements / 3 publishing posts; Default brand 165,884 / 17,760 / 315 / 0; sums match all-brand totals exactly.
- **Reconciliation**: public LinkedIn pages confirm stored follower snapshots — `9cv9 | Vietnam Number One Career Platform` 13,065 = 13,065; `9cv9 Tech Hiring and Offshoring` 5,341 = 5,341. Lifetime post metrics (Top-performing content) remain separate from org daily aggregates; missing stats elements are never fabricated. Provider negative daily shareCount corrections are retained as provider data.
- **Control fixes deployed**: backfill summary reports terminal PARTIAL separately (`partial`, `inProgress` excludes completed-with-warnings), terminal PARTIAL rows are not cancellable/resumable, `Resume incomplete` skips COMPLETED/PARTIAL-terminal/QUEUED/RUNNING accounts (verified production: 0 queued, queue unchanged), portfolio brand filter includes virtual Default brand while `brandsTotal` excludes it, and sync/backfill brand dropdown uses dashboard brand options (includes `9cv9` + `Default brand`).
- **Verification**: tsc clean, lint gate 28/29, analytics tests 48/48, webpack production build pass. Authenticated production UI verified: 7D/30D ranges + prior comparisons, brand/platform/account filters, coverage tiles + portfolio drilldown, inventory add/archive (KPI unchanged), 12-provider activation center, sync/backfill controls with queue 0 waiting/active and 1 delayed scheduled job (24 residual historical failed queue entries from the pre-fix scheduled run; failedAccounts 0), rate limiting/isolation covered by tests and observed queue separation. Publishing history remained at 3 existing published posts; no analytics operation or live canary published content, Facebook stayed paused, X stayed disabled with no paid calls.
- **API performance samples (production, authenticated, `cache: no-store`, 3 runs)**: `/api/analytics` 30D first 3.13 s then 0.62–0.65 s (78 KB); `/api/analytics/portfolio?pageSize=100` 392–417 ms (42 KB); `/api/analytics/sync` 323–375 ms (35 KB); `/api/analytics/backfill?pageSize=10` 366–665 ms (11 KB); `/api/analytics/provider-actions` 325–652 ms (29 KB). Dashboard full-page render verified at 773 CSS px with zero horizontal overflow; mobile/desktop breakpoints remain covered by existing Playwright E2E + production CSS checks.
- **Release**: phase PR #120 (`phase-analytics/analytics-04-brands-total-fix`, merged master with concurrent Telegram tracking commit and all ANALYTICS-04 fixes); production `/api/health` verified after Coolify deploy (db/redis/queue/worker healthy, queue 0 waiting/active/failed). Concurrent unrelated Telegram prospective tracking PR #119 was preserved untouched.
- **Remaining blockers**: provider scope/approval activation (LinkedIn Personal `r_member_postAnalytics`; Threads `threads_manage_insights`; Instagram/YouTube/TikTok/Pinterest/Bluesky/Tumblr credentials/accounts/approvals), Facebook paused by policy, X paid disabled; connect/register remaining providers & inventory/brand assignment if desired; LinkedIn legacy `ugcPost` per-post metrics unavailable by provider design. Verdict: **PARTIAL** (core real LinkedIn Page + Telegram portfolio live and accepted; 3 accounts blocked by permissions/policy and 4 Pages partial due provider limitation).


## Telegram prospective channel publication tracking (2026-12-23, OpenCode/OC-SOCIAL-06)

- Implemented official Bot API prospective tracking for the dedicated 9cv9 Telegram channel using `channel_post` / `edited_channel_post` webhook updates. Additive migration `20261223190000_telegram_prospective_history`: `TelegramBotTracker` (webhook URL, secret hash, update checkpoints, health/pending/error fields), `TelegramChannelTracking` (channel binding, tracking start, owner-confirmed baseline), `TelegramChannelPost` (latest post/edit state, caption, entity/canonical link URLs, media, service-message flag) and `TelegramUpdateReceipt` (unique per bot/update_id for duplicate-safe ingestion and update-id gap detection). No posting limits, paid services, agents or infrastructure added.
- Public webhook `POST /api/oauth/telegram/webhook` (existing public OAuth prefix, no middleware/auth change) authenticates Telegram's `X-Telegram-Bot-Api-Secret-Token` against the stored SHA-256 hash; alert-free 401 on missing/wrong secret; per-update transaction records receipt, checkpoint, post create/edit; same update replay is idempotent; service/unmatched updates advance checkpoints but are excluded from publication history.
- Reused existing unified publication history contract: `POST /api/internal/history` now accepts `platform: telegram` and returns webhook posts unioned with Postify's own successful Telegram `PostTarget` publications (covers the pre-webhook canary and Postify-published posts), with `links` from Telegram text_link entities, canonical URL extraction support, pagination/offset metadata, and prospective coverage/reliability fields (`prospectiveTracking`, `trackingStartedAt`, `baselineComplete`, `trackingReliable`, `reliabilityIssues`, `webhookHealth`, `prospectivePostCount`, `seededPostifyPublications`).
- Added service-authenticated `POST /api/internal/telegram-tracking` (`enable`/`status`/`confirm-baseline`) using existing internal bearer + brand allowlist/destination binding; registers `setWebhook` with `allowed_updates=[channel_post, edited_channel_post]`, `drop_pending_updates=false`, stores only secret hash, never returns bot tokens/webhook secrets. Telegram connect route now attempts webhook registration automatically; setup failure does not block connection and leaves coverage manual/unreliable. A bot change resets baseline confirmation.
- Reliability gates: coverage is reliable only when owner-confirmed pre-tracking baseline exists, webhook URL/allowed updates match `getWebhookInfo`, pending_update_count=0, no delivery/synchronization error since activation, no confirmed missing update_id receipts (2-minute out-of-order grace), and sync is fresh/complete. Any issue or sync error makes OpenClaw hold Telegram as `insufficient_publication_history` and require explicit owner-confirmed manual history review (Stage A approval and Stage B fresh check); reliable coverage removes only the repeated manual-history confirmation while mandatory per-post owner approval remains. OpenClaw `sync_prospective_history` runs inside the existing 5-minute timer; Telegram remains subject to exact-URL, caption and 14-day semantic dedup (Stage A + refreshed Stage B).
- Verification: Postify `npx tsc --noEmit`, `npm run lint:gate` (28/29), `npm test` **331 pass, 1 pre-existing skip** (6 new Telegram tracking tests incl. DB-backed enable/ingest/edit/replay/service/unmatched/degraded-health/history E2E), `npm run build && npm run build:worker`, local `prisma migrate deploy` all pass. OpenClaw `test_social.py` **60/60** pass (4 new Telegram prospective/reliability/fallback/exact-dup tests); deployed engine + socialctl to VPS; gateway ready; timer active; SQLite integrity ok.
- Release/deploy: PR #119 merged to master `ae0be07ce4540dadddeb92a837c06b2257f0a25c`; production `/api/health` verified 2026-12-23T19:11Z: status ok, commit `ae0be07…`, fingerprint `5779acb9b5e8e14be39df35558d542cb133d828acdf476eeb83e40796a940eeb`, db/redis/queue/worker healthy, migration applied (internal history request 200). Unauthenticated webhook/internal-tracking return 401 JSON with no-store.
- Live activation: webhook registered at `https://postify.applabx.com/api/oauth/telegram/webhook`; `getWebhookInfo`: URL matches, allowed_updates `channel_post` + `edited_channel_post`, pending 0, no errors. Internal history initially seeded Postify canary `https://t.me/ninecvnineofficial/3` (1 item) with `trackingReliable:false` (no baseline) as required. Owner explicitly confirmed the pre-tracking baseline (2026-12-23T19:20:44.920Z; only canary + service messages before tracking start 2026-12-23T19:15:20.931Z); recorded via `confirm-baseline`. Post-confirmation OpenClaw sync: coverage `status: ok`, fresh/complete/usable true, `tracking_reliable: true`, `baseline_complete: true`, `reliability_issues: []`, 1 cached record. OpenClaw `check_duplication` for the canary article on Telegram returned `exact_duplicate` (reference provider id `3`); a distinct article returned `eligible_for_review` with reliable history.
- Limitations disclosed: Bot API cannot retrieve pre-tracking channel history (covered by owner-confirmed baseline + seeded Postify publication) and does not deliver deleted-channel-post updates. No live `channel_post` had been delivered at activation because no new channel post occurred; first future human/team/authorised-tool post will exercise live webhook ingestion (Postify route auth/health/dedup integration tests passed against real Postgres with mocked Telegram HTTP). Rollback: revert PR #119 code; tables are additive — drop `TelegramUpdateReceipt`, `TelegramChannelPost`, `TelegramChannelTracking`, `TelegramBotTracker` after code removal; do not delete the Telegram destination or Postify canary.

## POSTIFY-ANALYTICS-03 portfolio inventory, provider expansion, backfill/sync controls (2026-12-23)

- Started from clean worktree `/var/lib/oc-dev-agents/worktrees/postify-social-analytics` (`feature/social-analytics`) fast-forwarded to master `3dd19d9` (production verified: fingerprint `917e746c`, migration `20261222180000_analytics_foundation`, healthy). No concurrent account-activation branch/PR was present; shared OAuth/publisher files untouched.
- Added additive migration `20261223120000_analytics_inventory_backfill`: `AccountInventory` model (optional Brand/connected SocialAccount link, normalized dedupe key, archive/notes/status fields) and `AnalyticsSyncState` backfill status/window/cancel fields. Fresh-DB `prisma migrate deploy` applied 23/23 migrations.
- Implemented inventory CRUD (`/api/account-inventory`, `/api/account-inventory/[id]`), merged portfolio API (`/api/analytics/portfolio`) with summary/filter/pagination, compact `accountCoverage` in `/api/analytics`, and dashboard UI coverage tiles + lazy portfolio table/inventory add-edit-archive-filter/status drilldown. Unconnected inventory entries are excluded from KPI/metric totals; incomplete inventory notes shown; OpenClaw mapped account brand moves blocked; publishing targets unaffected.
- Implemented guarded collectors + fixtures for LinkedIn Personal, Threads, Instagram (both Facebook Login and independent Instagram Login scope sets/hosts; no independent OAuth exists in current repo), YouTube, TikTok. Updated provider matrix to implemented/guarded with missing-scope/approval blockers; Facebook paused; X paid disabled.
- Implemented resumable backfill controls/progress (`/api/analytics/backfill` GET/POST, status/windows/cancel cursor chunks in sync/queue, lazy UI panel), sync status/config/retry (`/api/analytics/sync` GET/PATCH/POST retryFailed), provider action center (`/api/analytics/provider-actions` + lazy UI), provider-latency/cadence staleness, and Postify-vs-native provider-URL content dedupe.
- Verification: tsc clean; lint gate 28/29; full regression **325/325**; webpack production build; worker build; fresh DB migration test; Playwright E2E all checks 320–1440 px zero overflow/no console/page errors (coverage tiles/status drilldown, inventory add/edit/archive/restore/filter, provider activation center 12 providers/Facebook paused/X paid/Instagram scope, sync cadence, backfill controls, brand regression, pagination, lazy account options). Performance: warm cache p50 ~1 ms/p95 1–3 ms; payload 113.4 KB; local warmed initial load 1.245–1.423 s; direct cold filtered p50 238 ms/p95 318 ms; direct cold all p50 3.89 s.
- **Not run**: authenticated production acceptance and live provider canaries — no owner production browser session/storage state/credentials available. Unauthenticated `/analytics` and `/api/*` guard checks only; no production sync/backfill/live canary was triggered and no content published. Exact blocker/minimum owner action: owner signs into production in a browser session provided securely to the agent (or exports temporary Playwright storage state/session cookie); no secrets requested in chat. Live provider permissions/identities/authoritative values/timestamps/idempotency/historical data remain unverified live; collector behavior is fixture-tested only.
- Production/deploy: released via PR #112 (`phase-analytics/analytics-03`) -> Auto Merge success / Release dispatched / Coolify. Production `/api/health` verified 2026-12-23T09:50:51Z: commit `56ebdebc8d0bf736fd6c4793e10e2790b5ec3165`, fingerprint `22a59a8386aa1d807459c7e2a02cdfcdcb5b8a4046f0daaf107a2a5cb15f5673` (288 files), uptime reset, latest migration `20261223120000_analytics_inventory_backfill` applied, db/redis/queue/worker healthy, Cloudinary configured, queue 0 waiting/active/failed/delayed 2. Migration additive; rollback before data writes = drop `AccountInventory` + backfill columns, or revert deploy commit; never destructive down migration on populated production.
- Post-deploy guards verified at 09:50:51Z: `/login` 200; `/analytics`, `/api/analytics`, `/api/analytics/portfolio`, `/api/account-inventory`, `/api/analytics/backfill`, `/api/analytics/provider-actions`, `/api/analytics/sync`, `/api/brands` redirect 307 to `/login?callbackUrl=...`; `/api/internal/analytics/overview?brandId=x` returns 401 JSON `Cache-Control: no-store`. Authenticated production acceptance/live canaries remain owner-session dependent; production fixture absence cannot be confirmed without owner session.


## POSTIFY-ANALYTICS-02 operationalization (2026-12-23)

- Worktree `/var/lib/oc-dev-agents/worktrees/postify-social-analytics`, branch `feature/social-analytics`, merged with master `78f89d5` (includes concurrent PR #109 internal-history resumable offset; shared `lib/internal-history.ts` untouched). Existing analytics foundation schema/migration `20261222180000_analytics_foundation` reused unchanged; no shared OAuth/publisher/scheduler/Prisma edits.
- Fixed self-review issues: internal analytics allowlist/options strictness, top-content aggregation across provider metrics, metric mapping correctness (`CONTENT_VIEWS`, `PIN_CLICKS`, Pinterest outbound clicks, TikTok cumulative likes, LinkedIn post metrics), day-level comparison coverage, inline follower/reach caveats.
- Performance: `lib/analytics/cache.ts` Redis versioned cache + memory L1 + stampede lock + invalidation; pagination (brands/freshness/top content) and lazy `/api/analytics/account-options`; owner-scoped SQL subqueries; compact response. Benchmark 200 brands/1,000 accounts/240k metric rows/1,000 content rows: direct cold all p50 2.66 s, filtered p50 147 ms; cache warm p50 1 ms/p95 2 ms; payload 112.3 KB; local browser load 1.33 s. 30-day fixture API warm 22–25 ms.
- LinkedIn Company Page: post-level historical discovery via shared `fetchLinkedInOrganizationHistory` (incremental `stopAtId`, BACKFILL `startOffset` cursor) + batched lifetime specific-share/UGC stats (`postShareStatistics.*`, derived engagement/rate) stored in content snapshots, no org/double counting; configurable bounds via `ANALYTICS_LINKEDIN_*`.
- Pinterest: guarded collector implemented (`pinterest` collector id, capability available when scopes/credentials present); canonical oldest board account collects token account metrics + all-board Pin discovery + bounded Pin analytics, sibling board rows skip (`pinterest_account_deduplicated`); 403 degradation; row-level tests/fixtures. No live Pinterest requests made.
- Brand management: `lib/analytics/brand-management.ts`, `/api/brands`, `/api/brands/[id]`, `/api/brands/assign`, and `/analytics` Brands & account assignment card. Analytics-only `SocialAccount.brandId`; OpenClaw-mapped accounts locked to their configured key(s), OpenClaw-key brands cannot be deleted, keys immutable, ownership enforced, cache invalidated.
- Verification: tsc clean; lint gate 28/29; full regression **317/317**; webpack production build; worker build; fresh-DB migration apply 22/22 incl. analytics migration; Playwright E2E 320–1440 px zero overflow/no console/page errors with lazy options, three pagers, brand create/assign/restore/delete, warm API/payload checks.
- Production/deploy: released via PR #110 (`phase-analytics/analytics-02`) -> Auto Merge (success) / Release (dispatched) / Coolify. Production `/api/health` verified 2026-12-23T07:54:30Z: commit `38e8be7bd9bee2297fc2a208cdf876fb8ec3ceee`, fingerprint `917e746cf373917f5e09b18a9fe3a20af0d25ec2ec3a645f798c3793a1cdfded` (273 files), latest migration `20261222180000_analytics_foundation` applied, uptime reset, db/redis/queue/worker healthy, Cloudinary configured, queue 0 waiting/active/failed/delayed 2. Migration is additive; fresh-DB deploy verified; rollback before data writes = drop new analytics tables/enum/column or revert deploy commit; never run destructive down migration on populated prod.
- Live canaries (LinkedIn Company Pages, Bluesky, Telegram, Tumblr, Pinterest) and authenticated production dashboard could NOT be run — no owner production session/credentials; implemented/fixture-tested only, not claimed live-operational. No publishing occurred; Facebook remains paused; X remains disabled/no paid calls.
- Post-deploy guards verified: `/login` 200; `/analytics`, `/api/analytics`, `/api/analytics/account-options`, `/api/brands` redirect 307 to `/login?callbackUrl=...`; `/api/internal/analytics/overview?brandId=x` returns 401 JSON `Cache-Control: no-store`. Authenticated production dashboard acceptance/live canaries remain owner-session dependent.


Update at the end of every session (keep it short).

## POSTIFY-ANALYTICS-01 analytics foundation (2026-12-22)

- Built in an isolated worktree `/var/lib/oc-dev-agents/worktrees/postify-social-analytics` on branch `feature/social-analytics`, based on remote master `f61941b4` (includes concurrent PRs #101–#103/OpenClaw internal publish + LinkedIn Company Page). Did not touch the concurrent account-activation workspace/processes or production DB.
- Added full provider capability matrix (12 providers, verified official docs vs unverified assumptions), metric normalization rules and tests, additive analytics schema/migration `20261222180000_analytics_foundation`, brand resolution reusing explicit Brand rows + `POSTIFY_INTERNAL_BRANDS` + default virtual brand, snapshots/daily aggregates/sync state+receipts/content.
- Implemented free collectors for LinkedIn Company Page (existing `rw_organization_admin` scopes), Bluesky public profile/feed, Telegram `getChatMemberCount`, Tumblr `user/info` + posts. LinkedIn Personal guarded on `r_member_postAnalytics`; Facebook paused by policy; X paid credits not approved (no calls); Instagram/Threads/YouTube/TikTok missing scopes; Pinterest verified but collector deferred to avoid board/user-account double counting.
- Separate `postify:analytics` Bull queue with incremental/backfill windows, cursor pagination, rate-limit/Retry-After handling, retries, idempotent upserts, scheduled sync-all (default every 6h, configurable), fail-soft registration from worker/instrumentation; publishing queue behavior unchanged.
- Rebuilt `/analytics` and `/api/analytics` into an executive dashboard (brand/platform/account drilldowns, UTC custom ranges, prior-period comparisons with coverage checks, KPI cards, trend charts, comparison tables, top content, freshness/blockers, publishing section, fixture banner) and added read-only `GET /api/internal/analytics/overview` + owner-only `POST /api/analytics/sync`.
- Tests: 303/303 Node tests (incl. new analytics metrics/capabilities/collectors/dashboard/sync/queue/internal API tests), tsc clean, ESLint warning gate 28/29, `npx next build --webpack` success, worker bundle success, Playwright E2E 320–1440 px with zero overflow/console errors. Isolated fixture benchmark: 200 brands/1,000 accounts/240k daily rows → filtered brand ~0.2s, all-brands ~1.6–3.8s (CPU-dependent), response ~732 KB.
- **Not deployed**: branch pushed to origin as `feature/social-analytics` (implementation `a8c43dd`) (open PR via https://github.com/applabx/postify/pull/new/feature/social-analytics); production remains `f61941b4` (health verified at session start/end: db/redis/queue/worker healthy, latest migration `20261222090000_internal_publish`, Cloudinary configured). Migration/deploy intentionally deferred until coordinated merge with the concurrent account-activation work is safe/authorized. See `docs/ANALYTICS_ARCHITECTURE.md` for full matrix/architecture/roadmap.

## Production UX/UI remediation (2026-12-12)

- Replaced the 200px emoji sidebar with a responsive shell: 248px desktop, 232px at 1024–1279, 76px icon rail at 768–1023, and a mobile topbar/drawer below 768. Labels, logo, profile and sign-out no longer clip or wrap; consistent inline SVG icons throughout navigation, composer and empty states.
- Accounts page redesigned: compact header/toolbar with connected/setup/health counts, on-demand health panel, four-column cards, platform SVG marks, clear Connect/Reconnect actions, and expandable Details/Setup. Technical env names and provider specs are inside details; setup-required is neutral, reconnect is amber, check failures red. Corrected LinkedIn's note so 500 MB is explicitly the provider limit while Postify caps uploads at 90 MiB.
- Unified page padding/alignment across Compose, Calendar, Queue, History, Analytics and Accounts; fixed analytics' 5-column mobile overflow and left-aligned secondary pages. Compose/Save/Schedule and empty-state icons are now SVG.
- Verified at 1440/1280/1024/768/430/390/375/320: no horizontal overflow, no clipped nav labels/sign-out, collapsed rail and mobile drawer work, setup-required details expand correctly. Local isolated acceptance (no production session): image preview 473 ms, replacement 334 ms, video preview/metadata 784 ms. Cold/warm accounts DCL ~87/77 ms; compose ~91 ms; mobile ~51/46 ms (local, not production network).
- Left the production owner session gap as before; no social content was published. 251 tests, tsc, lint and build pass.

## Cloudinary activation (2026-12-11)

- Corrected Cloudinary secret loaded; real Admin API authentication now succeeds (`usageStatus: 200`).
- One-shot production self-test passed through the real `storeMediaUpload` pipeline:
  - plan: **Free**; media limits: **10 MiB image / 100 MiB video / 10 MiB raw** — both Postify caps (8 MiB image, 90 MiB video) fit with no validation change.
  - image: 68-byte PNG, 1x1, delivery **HTTP 200 `image/png`**, stored and deleted.
  - video: 1,128,375-byte MP4, 960x540, delivery **HTTP 206 `video/mp4;codecs=avc1`**, stored and deleted.
  - both `cleaned: true`; no temporary assets remain.
- Upload path hardening retained: SHA-1 signatures (SDK default), trimmed credentials, actionable 401/403/413/429 messages, sanitized `/api/health` self-test receipt.
- The self-test is disabled by default after the run (`MEDIA_SELF_TEST=false` in the image); it does not repeat on restart.
- Not verified against the authenticated production UI (no owner session): visual preview/playback, in-composer removal/replacement, desktop/mobile upload interactions. Delivery URLs and codecs are browser-compatible; removal was verified via Cloudinary deletion.
- Deployment unblocked by fixing the Trivy SARIF severity scope, pinning Trivy v0.77.0 with a fresh DB, and applying Debian security updates (`util-linux` CVE-2026-53613, `libc6` CVE-2026-136270). No social content was published.

## Operational readiness pass (2026-12-08)

- Production (0cb1c50) verified healthy: db/redis/queue/worker, fingerprint match, latest migration `20261208130000_bluesky_video`.
- Production env inventory (key names only, via the existing Coolify token): only `LINKEDIN_*` provider credentials are configured. `META_*`, `THREADS_*`, `TWITTER_*`, `PINTEREST_*`, `TUMBLR_*`, `GOOGLE_*`, `TIKTOK_*` and `CLOUDINARY_*` are absent. Bluesky/Telegram/WordPress need no server credentials; accounts are connected with their own passwords/tokens. No account rows were inspected (no production owner session was available).
- Accounts page now distinguishes `Ready to connect`, `Connected`, `Reconnect required`, `Connection check failed` and `Application configuration required`, disables connect when server credentials are missing, and lists the missing env names (never values). A server-wide media banner appears when Cloudinary is missing.
- Composer disables media upload with a clear banner when Cloudinary is not configured; text-only publishing still works.
- Fixed Threads counting: 500 characters, with only emoji charged their UTF-8 byte length. Accented/Vietnamese/CJK text is no longer rejected as if every byte were a character.
- Instagram Reels now continues automatically after the initial processing timeout: the read-only status refresh reopens exactly one FINISHED container and publishes it. A write-ahead `publishAttempted` flag, plus PUBLISHED/ambiguous handling, prevents a second publish; definitive rejections stop automatic continuation.
- History shows `Processing — auto-retry` for Instagram/Bluesky (and existing LinkedIn/Threads) failed-processing targets; awaiting/processing states are still not shown as published.
- `/api/health` now includes a `statusRefresh` receipt (`completedAt`, `checked`, `refreshed`, `commit`) written by the repeatable Bull job, so production execution can be verified without log access.
- Verified: 250 tests, tsc, lint, webpack build; Bluesky desktop/mobile browser acceptance (9 checks, 836 ms preview / 1.10 s publish), plus a no-Cloudinary readiness UI check (media disabled, config-required cards disabled, connected state). No real provider publication or Cloudinary upload was performed.
- Blockers: production Cloudinary credentials are missing (real image/video uploads unverified); most provider app credentials are missing; no production owner session was available to inspect connected accounts or run real publications. Owner actions consolidated in the final report.

## Bluesky native video (2026-12-08)

- Official Bluesky video service only. `com.atproto.server.getSession` gives `emailConfirmed` + the PDS DID document; `com.atproto.server.getServiceAuth` issues short-lived service tokens. Uploads use a token whose audience is the account PDS (`did:web:<pds host>`) and scope `com.atproto.repo.uploadBlob`; limits/status use the video-service audience (`did:web:video.bsky.app`) with `app.bsky.video.getUploadLimits` / `app.bsky.video.getJobStatus`.
- Flow: `POST https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did&name` (Content-Type `video/mp4`) -> bounded `getJobStatus` polling until a BlobRef is returned -> `app.bsky.feed.post` with `app.bsky.embed.video` (`video`, optional `alt`, `aspectRatio`). BlobRefs returned with `already_exists` are reused. Current official limits: 10 minutes / 300 MB (Postify keeps its 90 MiB cap), MP4 upload, one video with no images. Bluesky-hosted accounts need a verified email; the video service enforces per-account daily video/byte limits.
- State: `providerContainerId` holds the processing job id; `providerUploadState` holds `{kind:'video', jobId, blob, state, publishAttempted, published}`. A processing timeout remains a retryable failure with `externalStatus=processing`; the existing read-only status refresh polls the job once and reopens exactly one target when the BlobRef is ready, without re-uploading. FAILED jobs clear the job for a safe retry. A write-ahead `publishAttempted` flag prevents a duplicate `createRecord` after a crash/network failure; a definitive rejection clears it, an unknown outcome keeps it.
- Composer: the Bluesky panel appears only with an attached video and a selected Bluesky account; per-account alt text (≤2,000 chars) plus browser-measured width/height for `aspectRatio`. Video must be MP4, 10 minutes max, one video and no images. Text keeps the existing 300-grapheme/3,000-byte rules and link/hashtag/mention text unchanged. Multiple Bluesky accounts are supported (schema unchanged; `supportsMultiAccount` now true; existing app-password connect upserts by DID).
- Health: Bluesky identity check also fetches upload limits and shows `Video: eligible · N videos / X GB left today`, `Video: blocked — …`, or the unverified-email/reauth message. No new credentials are requested.
- History: stores the real `at://…/app.bsky.feed.post/…` URI and a canonical `https://bsky.app/profile/<handle>/post/<rkey>` link; no links are built from processing job ids. Text/image posts keep their existing DID-based fallback links.
- Schema: additive migration `20261208130000_bluesky_video` adds `PostTarget.blueskyVideoAlt/Width/Height`; no enum or destructive change.
- Fixture seams (local only): `BLUESKY_API_ORIGIN`, `BLUESKY_VIDEO_ORIGIN`, `BLUESKY_VIDEO_POLL_ATTEMPTS`, `BLUESKY_VIDEO_POLL_INTERVAL_MS`; `scripts/fake-bluesky.mjs` implements the PDS + video service, `scripts/seed-bluesky-e2e.ts` creates the dev user.
- Verified: 248 tests (9 Bluesky + multi-destination validation), tsc, lint, `next build --webpack`; desktop + mobile Chromium acceptance (9 checks) against the Bluesky + Cloudinary fixtures: app-password connect, health eligibility, native video upload/processing/embed with alt+aspect, canonical History link, text/link and image regression, scheduled worker video (~141 s), mobile with no horizontal overflow. Measured: 860 ms upload-to-preview, 1.18 s publish against the fixture.
- Gaps: no real Bluesky account/content was used, so nothing was published to Bluesky; the live video-service shape is implemented from the current official docs and social-app limits, verified only against the fixture. Optional captions (WebVTT sidecar) are not implemented because Postify has no caption source/timing editor. The first live canary needs owner approval and a Bluesky account with a verified email.

## Threads publishing (2026-12-08)

- Official Threads API only. OAuth at `https://threads.net/oauth/authorize` with scopes `threads_basic,threads_content_publish`; code exchange and `th_exchange_token` / `th_refresh_token` live on `https://graph.threads.net` (no version), while resource calls use `https://graph.threads.net/v1.0`. Long-lived tokens (60 days) are stored encrypted and included in the daily + just-in-time refresh path (`lib/token-refresh.ts`). Multiple Threads accounts are supported per user (unique `userId/platform/externalId`).
- Publishing: create a container `POST /{user-id}/threads` (TEXT / IMAGE / VIDEO, or `is_carousel_item=true` children plus a CAROUSEL parent), poll `GET /{container-id}?fields=status,error_message`, then `POST /{user-id}/threads_publish` with `creation_id`, finally `GET /{media-id}?fields=permalink`. Text is limited to 500 UTF-8 bytes (emoji count as bytes); images JPEG/PNG ≤8 MiB; video MP4/MOV ≤5 min (Postify caps uploads at 90 MiB); carousels 2–20 mixed images/videos; `reply_control` (`everyone`, `accounts_you_follow`, `mentioned_only`) and `topic_tag` (1–50 chars, no `.`/`&`) are supported.
- State: `providerContainerId` holds the container; `providerUploadState` holds the kind, children and a `publishAttempted` write-ahead flag. A timeout stays a retryable failure with `externalStatus=processing`; the read-only status refresh reopens exactly one target when the container is FINISHED and never publishes when `published`/`publishAttempted` is set. ERROR/EXPIRED clear the container for a fresh retry. A container already `PUBLISHED` is recorded as uncertain and never republished. A definitive publish rejection clears the write-ahead flag; an unknown outcome keeps it, so a crash/network failure cannot create a duplicate.
- Composer: Threads panel appears only when a Threads account is selected; per-destination reply control + topic tag, autosave/restore and drafts carry the settings. One video can go to Threads + LinkedIn + Facebook Reel + Instagram Reel + YouTube + Telegram + TikTok, each validated against its own rules.
- History: stores the published media id and only the provider-returned permalink; "View Threads Post" appears for reliable `threads.net/@user/post/...` URLs. Processing/failed targets use the same badges as the other platforms.
- Schema: additive migration `20261208090000_threads_publishing` adds `PostTarget.threadsReplyControl` / `threadsTopicTag`; no enum or destructive change.
- Fixture seams (local only): `THREADS_APP_ID`, `THREADS_APP_SECRET`, `THREADS_AUTH_ORIGIN`, `THREADS_OAUTH_ORIGIN`, `THREADS_API_ORIGIN`, `THREADS_CONTAINER_CHECKS`, `THREADS_CONTAINER_INTERVAL_MS`, plus `APP_REDIRECT_BASE`. `scripts/fake-threads.mjs` implements OAuth + containers/publish/permalink; `scripts/seed-threads-e2e.ts` creates the dev user (dev auth returns a synthetic id but callbacks need the FK).
- Verified: 238 tests (8 Threads + a multi-destination video validation), tsc, lint, `next build --webpack`; desktop + mobile Chromium acceptance (9 checks) through the real UI and publisher against the Threads + Cloudinary fixtures: OAuth connect, health, text+link with reply control/topic tag, canonical History link, 2-image carousel, video processing poll, scheduled worker publication (~134 s), mobile.
- Gaps: no real Threads app/account or Advanced Access was available — nothing was published to Threads. The live API shape is implemented from the current official docs (JSON bodies, comma-separated `children`) but only verified against the fixture. The first live canary needs owner approval after `threads_content_publish` Advanced Access is granted.

## LinkedIn native video (2026-12-07)

- Official versioned Videos API for personal members: `/rest/videos?action=initializeUpload` (owner urn:li:person, fileSizeBytes) -> parts from `uploadInstructions` -> PUT each part (ETag) -> `action=finalizeUpload` (video, uploadToken, uploadedPartIds) -> `GET /rest/videos/{urn}` (PROCESSING/AVAILABLE/PROCESSING_FAILED) -> `POST /rest/posts` with `content.media{id,title}`. Existing `w_member_social` permission covers member video; no new scopes requested. Company Page video remains gated.
- Upload state (video URN, token, part URLs, ETags, finalized flag) is persisted in `PostTarget.providerUploadState`; retries reuse the session and skip uploaded parts. Expired upload URLs trigger a fresh session. A part-upload interruption is retryable; post creation stays behind the existing ambiguity fence.
- Processing: bounded checks inside dispatch. If still processing, the target is a retryable failure with the video kept; the background status refresh detects AVAILABLE and reopens exactly one target (conditional update) to publish, and marks PROCESSING_FAILED as failed. It never repeats a potentially successful post request.
- Composer: LinkedIn video panel only with an attached video; optional video title; MP4 / 3 s–30 min validation (90 MiB Postify cap); commentary uses Post Content or the destination override. One video publishes to LinkedIn + Facebook Reel + Instagram Reel + YouTube + Telegram + TikTok. Text/image/link LinkedIn paths unchanged.
- History: post URN persisted; View publication via the existing LinkedIn permalink; processing targets show "Processing — auto-retry".
- Also added a local-only image fixture seam (`ALLOW_MEDIA_FIXTURES`) so acceptance runs can exercise managed images without Cloudinary.
- Verified: 228 tests, tsc, lint, build; desktop + mobile Chromium acceptance (8 checks) against fixture LinkedIn + Meta/YouTube/Telegram/TikTok/Cloudinary: native video init/parts/finalize/status/post with title, canonical link, text/image regression, six-destination video, scheduled worker post, mobile.
- Gaps: no real LinkedIn app/account (fixture only; nothing published). Real video acceptance depends on the existing member token still being valid and w_member_social; tests only cover the fixture. Thumbnails/captions upload not implemented.


## TikTok Content Posting (2026-12-07)

- Feasibility: Login Kit + Content Posting API implemented. Direct Post needs TikTok approval for `video.publish`; unaudited clients are restricted to private viewing until TikTok's audit. Upload/inbox mode (`video.upload`) is implemented as the fallback and is explicitly "awaiting creator action" — never shown as published. No unofficial APIs or URL-pull assumptions; Cloudinary is not a verified TikTok domain, so delivery uses official chunked `FILE_UPLOAD`.
- OAuth: Login Kit v2 (`/v2/auth/authorize` + `/v2/oauth/token`), scopes user.info.basic/profile + video.upload/video.publish, refresh-token rotation, multiple accounts by open_id, scopes stored per account to decide which delivery modes are offered. Health/readiness use `/v2/user/info/`.
- Composer: TikTok panel only with an attached video; creator info fetched live (`creator_info/query`) to populate privacy options and disabled comment/duet/stitch flags (no hardcoded choices). Direct Post shows caption, privacy, interaction toggles, cover timestamp, paid-partnership/brand-organic/AIGC disclosures and a required consent confirmation. Inbox mode explains that the creator finishes inside TikTok. Duration validated against the creator maximum and the 10-minute API cap; 360–4096 px; MP4/MOV/WebM; 90 MiB cap.
- Publishing: one init (publish_id + upload_url persisted), sequential chunks (5–64 MB rule, <64 MB single chunk), resume from `uploaded_bytes` on interruption, bounded status polling (`PROCESSING_*`/`PUBLISH_COMPLETE`/`SEND_TO_USER_INBOX`/`FAILED`). Direct publishes store the publish id and build a View TikTok URL only from a provider-returned public post id + creator username. Inbox uploads have no public link. Provider FAILED clears the session; processing timeouts stay `processing` and the read-only status refresh resolves them (also finishes inbox posts the creator later published).
- TikTok has no native scheduled-posting field; Postify's scheduler owns timing.
- Schema: Platform.TIKTOK, SocialAccount.scopes, PostTarget TikTok settings/consent (additive).
- Verified: 221 tests, tsc, lint, build; desktop + mobile Chromium acceptance (11 checks) against a fixture TikTok OAuth/Content Posting API plus Meta/YouTube/Telegram/Cloudinary: consent denial, connect, health, creator-specific options, Direct Post with resumed upload + View TikTok, inbox awaiting creator action, provider rejection, one video to five destinations, scheduled worker post, mobile.
- Gaps: no real TikTok app/creator was used (fixture only; nothing sent to TikTok). Real Direct Post requires TikTok app review/audit and the creator's authorization. `TIKTOK_API_ORIGIN`/`TIKTOK_AUTH_ORIGIN` and APP_REDIRECT_BASE are fixture seams only.


## Facebook Reels (2026-12-07)

- Dedicated Reels API workflow: `POST /{page}/video_reels?upload_phase=start` -> binary `POST {upload_url}` with `Authorization: OAuth`, `offset`/`file_size` -> `upload_phase=finish&video_state=PUBLISHED&description` -> `GET /{video}?fields=status` (uploading/processing/publishing phases + bytes_transfered). Native Page video (`/{page}/videos`) is untouched and remains the default format.
- Specs enforced from the official Reels guide: MP4, 9:16, min 540×960 (1080×1920 recommended), 3–90 s, Postify's 90 MiB cap. Duration/dimensions come from browser video metadata; native video still accepts MP4/MOV.
- Interrupted uploads resume from the provider's `bytes_transfered` (verified in unit + browser fixture); the session id and byte offset are persisted on the target, so a retry reuses the session instead of starting a new upload. Upload acceptance is not reported as publication: the finish step is the publication request, and a still-processing Reel is stored as SUCCESS with `externalStatus=processing` and a canonical `https://www.facebook.com/reel/<id>` link.
- Processing failures clear the session and fail with the provider reason. The finish call is fenced/dispatched once; a network failure leaves the target uncertain and is never retried automatically. Background status refresh now finalizes Facebook Reels (processing -> published/failed) as well as YouTube/Instagram, without uploading or finishing.
- Composer: a per-Page Facebook Video / Facebook Reel selector appears only for an attached video, with detected duration/resolution warnings and a short explanation. One video can publish to Facebook Reel + Instagram Reel + YouTube + Telegram with independent validation. History shows Processing/Published/Failed and a View Reel link.
- Verified: 212 tests, tsc, lint, build; desktop + mobile Chromium acceptance (11 checks) against fixture Meta Graph + YouTube/Telegram/Cloudinary: resumed upload, canonical link, processing state, processing failure, FB text/image/native video regression, four-destination video, scheduled worker Reel, mobile.
- Gaps: no real Meta app/Page approval was used (fixture only; no real Reels). Reels require `pages_manage_posts`/`pages_read_engagement` and Page CREATE_CONTENT; App Review applies to production accounts. `META_GRAPH_ORIGIN` remains a fixture-only seam.


## Instagram Reels + processing-status refresh (2026-12-07)

- Reels use the current Instagram Graph API: `POST /<IG_ID>/media` with `media_type=REELS`, `video_url`, caption, optional `share_to_feed` and `cover_url`, then `GET /<container>?fields=status_code` (EXPIRED/ERROR/FINISHED/IN_PROGRESS/PUBLISHED) and `POST /<IG_ID>/media_publish`. Container ids are persisted (`providerContainerId`) before polling; publication ids remain `externalPostId`.
- Limits from the official reference: MP4/MOV, 3 s–15 min, ≤300 MB (Postify keeps 90 MiB), aspect 0.01:1–10:1 with 9:16 recommended, cover JPEG ≤8 MB. Browser-measured duration/dimensions validate the Reels rules; the API only knows structural facts. `share_to_feed` and a JPEG cover are exposed; Stories are not.
- Processing timeout is a definitive, retryable failure that keeps the container and tells the owner to retry: a retry re-checks the container and publishes it once. A container that is already PUBLISHED is never republished (recorded as uncertain). ERROR/EXPIRED clear the container so a retry creates a fresh one.
- Images and carousels are preserved (single JPEG; 2–10 image carousel re-enabled through the existing carousel code path).
- Status refresh: a slow Bull repeatable job (`*/10 * * * *`, read-only, bounded to 10 recent targets) finalizes YouTube `processing` videos to the visibility YouTube reports (or `failed`) and marks finished Instagram containers as `ready` on the failed target with a retry hint. It never uploads, creates containers or publishes.
- History shows Instagram publications with the canonical Reel permalink (existing publication route, `/reel/...` accepted), and "Ready — retry" for refreshed containers.
- Verified: 203 tests, tsc, lint, build; desktop + mobile Chromium acceptance (10 checks) against fixture Meta Graph + YouTube/Telegram/Cloudinary: Reels publish, metadata, share-to-feed, cover, canonical link, image + carousel regression, processing timeout, one video to IG+YouTube+Telegram, scheduled worker Reel, mobile.
- Gaps: no real Meta app/account (fixture only; no real posts). Eligibility/App Review note added to the Instagram account card. Real processing latency is usually longer than the fixture; the refresh job handles the remainder. `META_GRAPH_ORIGIN` is a local fixture seam only.


## YouTube + Shorts publishing (2026-12-06)

- Google OAuth (offline access, prompt=consent) with scopes `youtube.upload`, `youtube.readonly` and — for playlist assignment — `youtube.force-ssl` (disable with `YOUTUBE_PLAYLIST_WRITES=false`). The callback reads `channels.list?mine=true`, stores every returned channel with encrypted access/refresh tokens and expiry, and upserts on reconnect.
- Token refresh: YouTube is in the refresh cron/JIT path through Google's token endpoint; an invalid grant forces reconnection.
- Publishing uses the official resumable protocol: initiate `videos.insert` (snippet + status incl. `selfDeclaredMadeForKids`, `containsSyntheticMedia`), PUT bytes with `Content-Range`, resume on 308 / interrupted PUTs, and persist the session URI/offset on the target (`resumableUploadUri`/`resumableUploadOffset`) so retries continue instead of re-uploading.
- Bounded processing checks (6 reads, ~24s) report the status YouTube actually granted. A video still processing is stored with `externalStatus=processing`; private/unlisted/public are shown as such and are never upgraded to "Published". Processing rejection (codec/policy) fails definitively with the provider reason; quota/rate-limit/401 errors have dedicated messages.
- Metadata: title (≤100, no angle brackets), description (≤5000, defaults to the shared caption), tags (≤500 chars), assignable category, privacy, made-for-kids declaration, synthetic-content disclosure, optional thumbnail (JPEG/PNG ≤2 MiB) and playlist. Shorts have no separate API: guidance is ≤3 minutes and vertical/square, `#Shorts` can be added to the title, and YouTube owns classification.
- Composer: YouTube fields only for selected channels, per-channel metadata, existing video preview/removal; a single video can go to YouTube + Facebook + Telegram with per-destination validation (YouTube 90 MiB, Telegram 20 MB URL cap, etc.). History shows Private/Unlisted/Public/Processing and a View video link only for real 11-char ids (never dry-run ids).
- Schema: `Platform.YOUTUBE` plus additive PostTarget columns for YouTube metadata, `externalStatus` and resumable session state.
- Docs-grounded: uploads use a dedicated quota bucket (default 100 uploads/day, 1 unit each) with 10,000 units/day for other calls; OAuth verification is separate from the YouTube API compliance audit (current docs: default-quota uploads are not forced private, but public publishing should be confirmed against the project's verification/audit state). We report the provider's real visibility rather than assuming.
- Verified: 195 tests, tsc, lint, build; Chromium desktop + mobile acceptance (17 checks) against fixture Google OAuth/YouTube API + Cloudinary/Telegram fixtures: consent denial, multi-channel connect, health, metadata validation, private/unlisted/public publishes, resumable resume after 308, playlist insertion, processing-not-published, quota failure, thumbnail UI, mixed YouTube+Telegram, scheduled worker execution, History links, mobile.
- Gaps: no real Google project/channel was available (fixture only, no real uploads or paid quota used); thumbnail *delivery* is unit-tested with an injected downloader (browser verified upload/preview/removal); real Cloudinary video download uses the fixture seam locally. Owner must enable the YouTube Data API v3, register the callback URI, add credentials to Coolify, and decide on verification/audit for public uploads.


## WordPress publishing (2026-12-05)

- Self-hosted WordPress via Application Passwords (no OAuth): `POST /api/oauth/wordpress/connect` verifies site `/wp-json/`, identity (`users/me?context=edit`), the REST namespace and `publish_posts` before storing an encrypted `user:app-password` pair. Reconnecting upserts per site; multiple sites supported.
- Site URLs are normalized and private/loopback/link-local hosts are refused (`WORDPRESS_ALLOW_PRIVATE_HOSTS` is a local fixture switch only). Redirects are not followed.
- Articles: title, long-form content, excerpt, slug, featured image, existing categories/tags (read-only, never created), draft or publish status. Content accepts Markdown-lite (headings, lists, quotes, bold/italic, links, images, code) or pasted HTML (tables/embeds preserved).
- Featured images are uploaded to the site media library through `/wp/v2/media` using the managed Cloudinary pipeline; the post then references `featured_media`.
- Composer shows article fields only when a WordPress site is selected; social caption and article stay separate, so an article is never sent to a short-form destination. Per-site article fields allow multiple WordPress destinations with different titles/categories/tags.
- History stores the provider post id and canonical `link` (`PostTarget.externalUrl`), shows "Draft" for draft articles (never "Published", no public link), and a "View article" action for published ones. Queue/calendar/History fall back to the article title when there is no social caption.
- Schema: `Platform.WORDPRESS` + additive `PostTarget` article columns (`articleTitle/Excerpt/Slug/Status/Categories/Tags`, `featuredImageUrl`, `externalUrl`).
- Verified: 179 tests, tsc, lint, build; Chromium desktop + mobile acceptance (22 checks) against a fixture WordPress REST API and Telegram/Cloudinary fixtures: bad credentials, insufficient role, REST disabled, health, category/tag retrieval, formatting, immediate publish, draft, two sites, mixed social + article, featured-image preview/removal, provider 403 in History, scheduled worker execution, canonical links, mobile.
- Gaps: no real WordPress site/Application Password was available, so real delivery is unverified; the featured-image *delivery* path is unit-tested with an injected downloader (the browser run verified upload/preview/removal only). Mixed-destination browser run used the local Telegram fixture.


## Telegram publishing (2026-12-05)

- Telegram Bot API integration: bot-token + channel connection (no OAuth), `getMe` / `getChat` / `getChatMember` verification before storing, multiple channels per user, upsert-based reconnection and configuration updates.
- Publishing methods: `sendMessage` (text and links), `sendPhoto`, `sendVideo`, `sendMediaGroup` (2–10 photos, caption on the first item). Provider message id is stored; `t.me/<username>/<message_id>` links are generated only for public channels (private channels and dry-run ids get no link).
- Limits verified against core.telegram.org/bots/api: text 1–4096, captions 0–1024, albums 2–10, URL-fetched media 5 MB photos / 20 MB video (Postify's 8 MiB image and 90 MiB video upload caps are not assumed). The validator enforces all of them and the composer shows the caption limit once media is attached.
- `getManagedImageSize` now accepts digit-bearing extensions, so video byte sizes are enforced from the signed upload id.
- Connection Health verifies the bot token, channel access and posting rights; `/api/posts` now returns `socialAccount.handle` so Telegram links resolve in History.
- Verified: 166 tests, tsc, lint, build; Chromium desktop + mobile acceptance (20 checks) against a fixture Bot API — connect failures (bad token, revoked token, non-admin, bad channel), health, text/photo/album/video publishes, caption and text limits, public vs private links, provider 403 in History, scheduled publish executed by the worker, mobile publish. No real Telegram content was published (placeholder bot token and local fixture API).
- Owner action: create a bot with @BotFather, add it as a channel administrator with "Post Messages", then connect the token + channel in Accounts. Real Cloudinary and real Telegram delivery remain unverified in this environment.


## Facebook native video + shared video uploads (2026-12-05)

- Release PR #70 merged as `6b56cf6a85eeaf94232e10f547f4585f65b2c353`; live `/api/health` reports that commit and fingerprint `de9f42bb1db5d2c7…`, all components healthy (`check-health.py` SMOKE PASS).
- Shared media pipeline: `lib/upload-limits.ts` (8 MiB images / 90 MiB videos), `detectVideoMime()` ISO-BMFF sniffing, and `lib/cloudinary-upload.ts` (one signed upload path for `image` and `video`, canonical `postify/<owner>` URL re-validated before trust). `app/api/upload/route.ts` is now a thin session/rate-limit/size wrapper.
- Publishing: API create/edit routes use the type-aware `validateManagedMedia`, so video posts survive validation; Facebook Page video posts to `POST /{pageId}/videos` with `file_url` + `description`. Reels, and every other platform video, remain out of scope.
- Composer: single picker for images/videos, upload progress bar, playable video preview, removal/replacement, refusal of video+image mixes, and a per-platform "video ✓ / no video" badge; unsupported destinations block Publish/Schedule before submit.
- CSP now allows `media-src` (Cloudinary video previews were blocked by `default-src 'self'` — a real defect found during browser acceptance).
- Verified locally (154 tests, tsc, build) and in Chromium at 1440 px and 390 px: upload, preview playback, immediate dry-run publish, History target detail, removal/replacement, image regression, scheduled publish executed by the worker (queue + calendar updated). Upload→preview ≈0.9 s, publish round-trip ≈0.5 s on a local fixture.
- NOT verified: a real Cloudinary account upload (local credentials are empty; the E2E used `CLOUDINARY_UPLOAD_ORIGIN` against `scripts/fake-cloudinary.mjs`) and a real Facebook publish (dry-run only, no owner approval). The upload route still buffers the file in memory (≤90 MiB per request) — streaming would be the next hardening step.


## Production remediation checkpoint (2026-12-04)

- Baseline production and GitHub master matched `98f8381976ce52c44e1b96abc4222115f39db12d` with fingerprint `72c6b9dd1ca5fa5754f438964bbc0c83098b0d56be03e28b10f919413a4f8aa9`. PR #50 deployed dispatch gate `fb17712`. Release run `47168987641` succeeded, but its manifest failed JSON parsing.
- Integrated media ownership, dispatch fencing and recovery, capabilities, token refresh, Meta picker, draft editing, and manifest serialization. Existing migration upgrade rehearsal verified on local PostgreSQL and Redis. No application schema change in this release.
- Production PR #51 merged as `26e18884bf1ecb9ae12f3611cffd5e9178fd3a62` and Release `47184439245` passed. Live fingerprint `5dd11f8a078cd0bc5a6f2c9a59b0246d7030dd32dbd9691324d508f7ea6e5523` matched. The worker wrote a successful recovery receipt for this SHA and the downloaded release manifest parsed with the same SHA.
- Follow-up adds Instagram publication links, X weighted text, draft navigation and queue feedback. Local standalone Chromium passed at 1280 and 375 px. Full local suite passed 130 tests with zero skips. Live provider permission checks and real canaries still require an authorized account session.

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















## Phase 3A takeover (2026-12-04)

- **Certified baseline verified**: `master` = production = `1993d835ba91b7cdf30e99162d58d4b659c3db22`, fingerprint `0bd7ec809c2e2e03…`, db/redis/queue/worker healthy. Codex's remediation (PRs #51/#52) is preserved; no safety protection was weakened.
- **Local suite discrepancy**: this workspace runs 127 tests with 32 failures, while CI certified 131/131. Root causes found locally: `CLOUDINARY_CLOUD_NAME` is not set in the dev `.env` (managed-media policy rejects the test fixtures) and the dev Redis requires AUTH for ad-hoc probes. Migrations are already applied. **Do not treat the local result as a code regression until the dev env is aligned with the CI env.**
- Real-publishing canaries are specified in `PHASE-3A-CANARY-APPROVAL.md` and require explicit owner approval per canary.

# HANDOFF — Phase 2F coding handoff to Claude Code (2026-12-03)

## Read this first

Postify is **live and healthy** in production. All committed work is deployed; there are
**no pending commits or uncommitted changes**. Feature development is **paused** by owner
decision so the same-day real multi-platform publishing launch can proceed.

| Item | Value |
|---|---|
| Repository | `applabx/postify` (public), default branch `master` |
| Coding workspace | `/home/ocdev-agent/projects/postify` (owned by `ocdev-agent`; git author `DeepSeek via OpenCode (ocdev-agent)`) |
| Latest `master` / production SHA | `9cb7b869e5f0cf2c16121e39bdd1eb9fb56cac31` |
| Production URL | https://postify.applabx.com |
| Build fingerprint (live) | `1eb4c0a4dcc18b38…` — matches the checkout (verified by the release smoke gate) |
| Health | db / redis / queue / worker healthy, queue 0 failed |
| Working tree | clean; local branch `phase-2f2/queue-engine` (already merged) |
| Active Postify processes | none (local dev servers and the SMTP sink were stopped; a `next start` on :3988 and Playwright processes belong to **other** projects — do not touch) |

## Git access and deploy pipeline

- SSH deploy key: `~/.ssh/id_ed25519_postify_github`, host alias `github-postify`; `origin` is `git@github-postify:applabx/postify.git`. The key can push branches but **cannot** merge.
- Pipeline: push to a `phase-*` branch → CI + Container Scan + Verify Coolify Access on that SHA → `Auto Merge` creates the PR, enables native auto-merge, merges when `build` + `build-scan` pass, dispatches CI for the merge commit, then Release → Coolify deploy → smoke gate.
- Branch protection (`protect-master`): required `build` + `build-scan`, strict sync, no deletion/non-FF. Never bypass.
- If `actions/runs` lists zero runs, check `commits/{sha}/check-runs` before concluding the pipeline is stuck (this happened once).
- GitHub Actions secret `COOLIFY_API_KEY` (verified; read+deploy) is used by the Release `deploy-coolify` job (`POST /api/v1/deploy?uuid=<app>&cancel_previous=queued`).

## Environment and credentials (locations only — never print values)

| What | Where |
|---|---|
| App runtime env (DATABASE_URL, REDIS_URL, NEXTAUTH_*, LINKEDIN_*, META_*, TWITTER_*, PINTEREST_*, TUMBLR_*, CLOUDINARY_*, CRON_SECRET, METRICS_TOKEN…) | **Coolify** → application `postify-v2` → Environment (Coolify DB injects them; the on-disk `.env` under `/data/coolify/applications/eehzi4dz98bay175wko3wqut/` is regenerated and must not be edited) |
| Template of all required vars (no values) | `env.example` in the repo |
| Dev env for this workspace | `~/.ssh`-adjacent `/home/ocdevadmin/postify-agent/agent.env` was used to seed the local `.env` (chmod 600, loopback DB/Redis only) |
| Dev PostgreSQL | `127.0.0.1:55450`, DBs `postify_agent_dev` / `postify_agent_test`, role `postify_agent` (isolated; **not** production) |
| Dev Redis | `127.0.0.1:56391` (isolated; **not** production) |
| Production PostgreSQL | Coolify managed service `mokffvpqs75w6cg3ixyxxzuq` (`postify-db`) |
| Production Redis | Coolify managed service `xxe3cwi6zi2y7o21xtg09xrk` (`postify-redis`) |
| OAuth client credentials | Coolify environment only (LinkedIn/Meta/X/Pinterest/Tumblr/Google/Cloudinary). App IDs are public; secrets are not in the repo. |
| GitHub credentials | deploy key above; `COOLIFY_API_KEY` in repo Actions secrets |

## Publishing integration status (real acceptance is NOT claimed for any provider)

| Platform | Connect | Text | Image | Video | Notes / blockers |
|---|---|---|---|---|---|
| LinkedIn personal | ✅ | ✅ | ✅ (1) | ✖ | `openid profile email w_member_social` only; pages need **Community Management API** |
| LinkedIn page | ⚠ | ⚠ | ⚠ | ✖ | blocked by LinkedIn approval |
| Facebook Page | ✅ | ✅ | ✅ | ✖ publisher sends images | needs Meta App Review (`pages_*`) |
| Instagram | ✅ | ✅ | ✅ carousel | ✅ path (Reels unverified) | needs `instagram_content_publish` review |
| X | ✅ | ✅ | ✖ media dropped | ✖ | X paid tier / media scope |
| Bluesky | ✅ | ✅ | ✅ | ✅ native video (unverified live) | Verified email + daily video limits; video-service canary pending |
| Pinterest | ✅ | ✅ | ✅ (required) | ✖ | Standard access review |
| Tumblr | ✅ | ✅ | ✅ | ✖ | keys/approval |
| Threads | ✖ | code only | ✖ | ✖ | dedicated OAuth not built |
| TikTok / YouTube | ✖ | ✖ | ✖ | ✖ | not implemented (2F.4) |

**External approval dependencies (owner):** Meta App Review, LinkedIn Community Management API, X paid tier/media, Pinterest Standard, Tumblr keys, TikTok content audit, Google OAuth verification + YouTube API audit/quota.

## Immediate launch guidance

1. Connect real accounts via `/accounts` (OAuth callback URLs must point at `https://postify.applabx.com`).
2. Compose at `/compose`, select accounts, publish now or schedule (workspace timezone `Asia/Ho_Chi_Minh` by default, `NEXT_PUBLIC_APP_TZ`).
3. Verify results in `/history`; failed targets can be retried via **Retry failed destinations** — **uncertain outcomes are refused by design** (`[UNCERTAIN]`) and must be verified on the platform first.
4. Do not set `PUBLISH_DRY_RUN` in production (it is a dev-only switch).

## Known gaps (feature development paused here)

Recurring queues (engine + tests only, no schema/API/UI), bulk CSV import, per-user timezone preferences, DB-side calendar aggregation, week/day/list views, saved templates, per-platform media selection, first comments, media library, X/FB/LinkedIn multi-image/video, Threads OAuth, TikTok, YouTube, authenticated performance suite. `TODO.md` tracks each item.

## Session log (most recent first)

- `9cb7b86` — queue-engine foundation (`lib/queue-engine.ts` + 5 tests); merged and deployed automatically.
- `6f62c2a` — calendar drag/accessible reschedule, cancel, day pagination.
- `e771dbb` — calendar summary API, draft deletion, optimistic draft locking, per-user autosave.
- `48b6fb1` — per-destination overrides, drafts, autosave/duplicate, mobile drawer navigation.

## Phase 2F.2 increment 2b (foundation) — queue engine (2026-12-03)

- `lib/queue-engine.ts`: DST-safe **next-available-slot** calculation for recurring queues (timezone, weekday set, multiple daily slots, reserved-slot skipping, paused queues return no slot). 5 tests cover weekday rollover, reservations, pause and the New York spring-forward boundary.
- **This is the engine only.** The queue schema, API, assignment/transactional slot reservation, ordering/pause UI and CSV import are **not** implemented yet — no user-facing queue workflow exists. Do not treat queues as available.

Still outstanding (unchanged): DB-side aggregation, per-user timezone preferences, week/day/list views, queue schema+API+UI, bulk CSV, templates, per-platform media selection, first comment, media library, X/FB/LinkedIn media, Threads, TikTok, YouTube, authenticated performance suite.

## Phase 2F.2 increment 2a — calendar rescheduling, cancel, pagination (2026-12-03)

- **Reschedule**: drag a scheduled post onto another day (HTML5 drag, desktop) or use the accessible “Move to date” control; time-of-day is preserved in the workspace timezone and the change is persisted through `PATCH /api/posts/{id}`.
- **Cancel** from the day panel (`DELETE`), with optimistic UI and automatic rollback to the previous state if the mutation fails.
- **Day details paginate** (“Load more”, 100/page) — the previous single page can no longer hide posts.
- Tests 83/83, lint 29/29, build OK; deployed via the certified pipeline.

**Still outstanding for 2F.2**: database-side aggregation (replacing the 20k application cap), per-user timezone preferences, recurring queues, CSV bulk import, saved templates, per-platform media selection, first-comment scheduling, week/day/list views.

## Phase 2F.2 increment 1 — calendar scalability + draft safety (2026-12-03)

- **Calendar counts are now accurate and bounded**: new `GET /api/posts/summary` aggregates per-status and per-day counts from a narrow projection (no text/media), returns `truncated` explicitly (20k cap, never silent), and day details are fetched on demand (`limit=100`). The 200-row cap can no longer hide scheduled content in day counts.
- **Drafts**: deletion (owner-scoped; drafts only), optimistic concurrency on `PATCH` (`expectedUpdatedAt` → 409 `conflict` with a reload message), and autosave is now stored per authenticated user (`postify:composer-autosave:<userId>`), so logout/account switching cannot leak another user's draft.
- Tests: **83/83**, incl. calendar aggregation (10,000-row fixture: exact counts, <2s) and draft/override guards.

**Explicitly not delivered in this increment** (tracked): week/day/list calendar views, drag-and-drop rescheduling, per-user timezone preferences, recurring queues, bulk CSV import, saved templates, per-platform media selection, first-comment scheduling.

## Phase 2F.1-R — pipeline recovery and composer acceptance (2026-12-03)

**Pipeline recovery (evidence):**
- All workflows `active`; GitHub status operational; repo public, not archived/disabled; `actions/permissions` endpoints return 401 (not readable without a token).
- The **actions-runs list API under-reported** new pushes (`total_count=0` for the branch and SHAs) while `/commits/{sha}/check-runs` for the same head showed CI, Container Scan, Verify Coolify Access and Auto Merge executing — so "no runs" was a listing artefact, not suppressed execution.
- Two `pull_request` runs on the bot-created PR were `action_required` (GitHub requires approval for runs triggered by `github-actions[bot]` PR events). Harmless: the required contexts (`build`, `build-scan`) were satisfied by the push-triggered runs.
- Recovery action: re-registering the workflow files (touch `ci.yml`) plus a fresh push produced a full green run set. **PR #33 was created and merged automatically → `master` `48b6fb1`; Release → Coolify deployed it; smoke gate PASS (fingerprint `6561b168…`).**
- Cleanup: diagnostic branches `phase-2fr-diag` / `phase-2fr/with-slash` deleted; their PRs #34/#35 auto-closed; no duplicate merges or deployments.

**2F.1 acceptance evidence:**
- Authenticated multi-width E2E (local production build, isolated DB): 320/375/390/430 px show the mobile top bar, hide the sidebar, open a 6-link drawer, no horizontal overflow and no page errors; 768/1024/1440 px show the sidebar and no top bar. `/calendar` 200 at every width.
- 80/80 tests, build OK, migration applied on dev+test DBs; production `48b6fb1`, db/redis/queue/worker healthy.

**Still outstanding for 2F.1 (explicit):** saved content templates, per-platform media selection, first-comment scheduling (FB/LinkedIn where supported), draft deletion UI/API, and per-platform preview polish beyond shared-text previews.

## Phase 2F.1 — composer completion + mobile UX (2026-12-03)

Delivered:
- **Per-destination overrides**: `PostTarget.content` (additive migration `20261203000000_target_content_override`), composer editor per selected account, publisher uses override ?? shared text, per-platform limit validation in the UI.
- **Drafts**: create/edit/reschedule via API (`isDraft`, `PATCH /api/posts/{id}`), DRAFT filter in history, worker refuses to publish drafts (tested).
- **Autosave**: debounced localStorage snapshot + “Recovered an autosaved draft” restore/discard banner.
- **Duplicate**: history action → `/compose?duplicate=<id>` pre-fills text, media, accounts and overrides.
- **Mobile navigation**: sidebar hidden <768 px with a 44 px top bar + drawer; 768–1023 px collapses to an icon rail; main padding reduced on phones.
- Tests: 80/80 (override publishing, draft guard, time/DST, retry guards, Meta/LinkedIn publishing).

**Not accepted yet (explicit, not silently carried):** templates, first-comment scheduling, per-platform *media* selection, week/day/list calendar, drag-and-drop, CSV bulk import, queue slots, media library, X/LinkedIn/FB video, Threads OAuth, TikTok, YouTube. These are the remaining Phase 2F packages (2F.2–2F.4) and require their own implementation + acceptance runs.

## Phase 2E — composer, scheduling, calendar, recovery (2026-12-03)

- **Timezone-correct scheduling**: `lib/time.ts` (no dependency) converts workspace wall time → UTC with a two-pass offset that survives DST (verified for HCMC, New York and Berlin). The composer no longer hardcodes `+07:00`; it uses `NEXT_PUBLIC_APP_TZ` (default `Asia/Ho_Chi_Minh`), validates future dates and shows the zone label. `?date=` deep links from the calendar prefill the schedule date.
- **Visual calendar** (`/calendar`): month grid (42 cells), status + platform filters, prev/next/Today, per-day post counts and status colours, day panel, quick-create deep link, loading/empty/error states. Backed by new `from`/`to`/`platform`/`accountId` filters on `GET /api/posts`, so only the visible window is fetched (200-row cap), not the full history.
- **Recovery**: `POST /api/posts/{id}/retry` retries only cleanly-failed targets — uncertain outcomes and disconnected accounts are refused server-side (`classifyRetryable`), with a “Retry failed destinations” action in history. `[UNCERTAIN]` is enforced in the API, not just the UI.
- **Benchmark**: `PRODUCT_BENCHMARK.md` compares Postify with Zernio (retrieved 2026-12-03) feature by feature, with implemented/mocked/live/blocked status and the Phase 2F gap list.
- **Browser E2E (authenticated, local production build)**: calendar renders 42 cells, filters, month navigation, Today, day panel, composer prefill (`2026-12-20`), zero console/page errors; mobile 375 px has no horizontal overflow but the 200 px sidebar still squeezes the grid — mobile layout remains a Phase 2F item.
- **Not done (tracked for 2F)**: per-platform overrides, drafts/autosave/templates/duplicate, week/day views, drag-and-drop, CSV bulk import, queue-slot engine, X media, FB/LinkedIn multi-image + video, TikTok/YouTube.

## Phase 2D — platform matrix and publishing reliability (2026-12-03)

### Capability matrix (code-verified; "real acceptance" = tested against the live provider)

| Platform | Connect | Discover/select | Text | Link | Image | Multi-image | Video | Schedule | Token refresh | Dedupe | Mocked tests | Real acceptance | Blocker |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LinkedIn personal | ✅ OAuth (openid/profile/email + `w_member_social`) | ✅ profile | ✅ `/rest/posts` | ✅ | ✅ (1) | ✖ | ✖ | ✅ | ✖ not refreshable (no `offline_access`) → reconnect prompt | ✅ claim + `externalPostId` | ✅ 7 tests | ⛔ no live credentials used | LinkedIn app: no refresh scope |
| LinkedIn page | ⚠ OAuth ok, page list needs org scopes | ⚠ | ⚠ `/v2/ugcPosts` | ⚠ | ⚠ | ⚠ | ✖ | ✅ | n/a | ✅ | ⚠ code path tested (endpoint) | ⛔ | **Community Management API not approved** |
| Facebook Page | ✅ | ✅ pages | ✅ `/feed` | ✅ | ✅ `/photos` | ✅ staged batch | ✖ publisher sends images only | ✅ | ✅ long-lived exchange | ✅ | ✅ 4 tests | ⛔ | Meta App Review (pages_*) |
| Instagram | ✅ via FB page | ✅ linked IG account | ✅ | ✅ | ✅ container→publish | ✅ carousel | ✅ `VIDEO` (REELS not verified) | ✅ | ✅ | ✅ | ✅ 2 tests | ⛔ | `instagram_content_publish` review |
| X | ✅ OAuth2 PKCE | ✅ | ✅ | ✅ | ✖ media dropped | ✖ | ✖ | ✅ | ✅ refresh | ✅ | ✅ existing test | ⛔ never exercised live | X paid tier; media needs v2 media scope |
| Threads | ✖ no separate OAuth flow | ✖ | ⚠ code exists | ⚠ | ⚠ | ✖ | ✖ | ✅ | ⚠ | ✅ | ✖ | ⛔ | Threads OAuth not built; scopes removed from Meta dialog |
| Bluesky | ✅ app password | ✅ | ✅ | ✅ | ✅ blob upload | ✅ | ✅ native video | ✅ | ✅ refresh session | ✅ | ✅ 9 tests | ⛔ | live video canary pending |
| Pinterest | ✅ OAuth | ✅ boards | ✅ pin title/desc | ✅ | ✅ (required) | ✖ | ✖ | ✅ | ✅ refresh | ✅ | ✅ existing test | ⛔ | Standard access review |
| Tumblr | ✅ OAuth1 | ✅ blogs | ✅ | ✅ | ✅ (urls) | ✅ | ✖ | ✅ | ✖ (OAuth1 secret) | ✅ | ✅ existing test | ⛔ | keys/approval |
| TikTok | ✖ | ✖ | ✖ | ✖ | ✖ | ✖ | ✖ | — | — | — | ✖ | ✖ | not implemented |
| YouTube | ✖ | ✖ | ✖ | ✖ | ✖ | ✖ | ✖ | — | — | — | ✖ | ✖ | not implemented |

Legend: ✅ implemented/verified · ⚠ partial or approval-blocked · ✖ unsupported · ⛔ not exercised against the live provider.

### Publishing reliability added

- `lib/publishing-outcome.ts`: explicit `[UNCERTAIN]` marker + `isRetrySafe()`; ambiguous provider outcomes (5xx, timeout, worker crash mid-publish) are **never** ordinary retryable failures. The reconciler marks interrupted targets uncertain instead of a plain failure, and the history UI renders “Needs verification”.
- Duplicate prevention: Bull claim (`PENDING → PUBLISHING` updateMany) guarantees one provider call per target even with concurrent workers; `externalPostId` + `SUCCESS` short-circuit re-runs; `jobId` dedupe for repeatable jobs; `cancel_previous=queued` for deploys.
- Token lifecycle: distributed Redis lock around rotation (one holder), auth errors (`invalid_grant`/401/403) **deactivate** the account for reconnection, transient errors (429/5xx/network) leave it active for the next run. Verified by tests including lock contention.

### Remaining gaps (honest)

X media upload, Threads OAuth flow, TikTok/YouTube, LinkedIn page publishing and Instagram live validation — all documented above with the external approval or implementation reason.

## Pipeline certified + fingerprint resolved (2026-12-02, final)

- **Autonomous pipeline works end to end**: push to a `phase-*` branch → CI + Container Scan on that SHA → Auto Merge creates the PR, enables native auto-merge, merges, dispatches CI for the merge commit and then Release → Coolify deploy → smoke. Evidence: PRs #27/#28 auto-created and merged; `master` `79ad9b3`; production serves exactly that commit.
- **Fingerprint root cause**: per-file digests showed every source/config/dependency file identical between checkout and image **except `Dockerfile`** — Coolify injects directives into the build recipe it hands to Docker. The fingerprint now excludes the Dockerfile (128 files; recipe changes are covered by the release container scan + OCI labels). Live == expected, smoke gate PASSES; the gate was never weakened for anything else.
- **Cron**: legacy `?secret=` support deleted from the application; `CRON_ALLOW_LEGACY_QUERY` is inert (no owner edit needed). Daily refresh runs in-process via a Bull repeatable job (`0 3 * * *`, container TZ = UTC); verified *execution* (handler ran, `refreshExpiringTokens()` called, `jobId` dedupe collapses duplicates).
- **Publishing safety**: LinkedIn retries only on 429; 5xx/timeouts are ambiguous → FAILED with an explicit “verify before retrying” message. Concurrent `publishPost` calls call the provider exactly once (claim protection test).
- **Phase 2C**: Facebook page text + single-image publishing and Instagram container→publish are covered by mocked integration tests; provider 403s surface as FAILED with status; Meta scopes no longer include the retired Groups/Threads permissions and the Graph version is configurable (`v23.0`).

## Autonomous pipeline (2026-12-02, later session)

- **Implemented** `.github/workflows/auto-merge.yml` + `scripts/auto-merge-*.py`: wait for `build`/`build-scan` on the pushed SHA → create/reuse one PR per `phase-*` branch → GitHub native auto-merge → after merge dispatch CI for the merge commit (GITHUB_TOKEN merges raise no push event) and then Release when it has no run. Restricted to `applabx/postify` and `phase-*`; branch protection untouched.
- **Acceptance run 1 succeeded** on PR #26: merge commit `beec628`, Release build+scan green, Coolify deployed, production healthy (`/api/metrics` 404, token-refresh job queued).
- **Acceptance run 2 blocked**: `GITHUB_TOKEN` may not create pull requests (repo setting). No GitHub App/PAT secret exists (probed). One owner toggle required — see `OWNER_ACTIONS.md`.
- **Release deploy bug fixed**: Coolify v4.7.x has no `/applications/{uuid}/deploy`; the workflow now uses `POST /api/v1/deploy?uuid=…&cancel_previous=queued` and treats 409 as “already deploying”.
- **Fingerprint**: canonical git-tracked mode + `mode`/`fileCount` telemetry; live≠master mismatch is open and blocks certification (guard behaving correctly).

## Phase 2A-R completion + 2B retry safety + 2C start (2026-12-02, later session)

- **`COOLIFY_API_KEY` proven.** New workflow `.github/workflows/verify-coolify-access.yml` checks presence, Coolify reachability, application UUID readability and deploy ability with a non-destructive probe (deploy against a non-existent uuid → 404 = authorised). Run 46847585564: all steps green, value never printed. The earlier `deploy-coolify` skip happened because the secret was empty at that run's time.
- **Token refresh now in-app.** Coolify Scheduled Tasks are empty and no host cron exists, so tokens were never refreshed. `lib/scheduler.ts` registers a Bull repeatable job `token-refresh` (`0 3 * * *`) processed in-process via `refreshExpiringTokens()`; verified locally (registered and cleaned up). `CRON_ALLOW_LEGACY_QUERY` is therefore unnecessary and can be removed.
- **LinkedIn retry safety.** Post creation retries only on 429 (request rejected before a post exists). 5xx/timeouts are ambiguous: no retry, target marked FAILED with "outcome unknown — verify on LinkedIn before retrying". Image init/upload keep full retries (idempotent). Tests: 7 LinkedIn cases incl. 5xx, timeout, 429, 401, expired token, ambiguous 201.
- **Phase 2C started — Meta:** OAuth no longer requests retired Groups scopes or Threads scopes (both made the whole dialog fail), the callback no longer calls the removed `/me/groups` API, and the Graph version is configurable (`META_GRAPH_VERSION`, default `v23.0` instead of the sunset v19.0).
- **Metrics** protected (token / ADMIN / IP allowlist; 404 when unconfigured).
- Branch `phase-2b/linkedin-publishing` (head includes `phase-2a2/build-fingerprint`) is ready to merge; see `OWNER_ACTIONS.md`.

## Phase 2A-R + Phase 2B (2026-12-02)

### 2A-R
- **Production certified on `eda6720`** (deployed 07:37Z): commit matches `master`, `uptimeSec` reset, db/redis/queue/worker healthy, `workers: []`, queue 0/0/0, `publish.published24h=0`. Domain 200 via Cloudflare and origin.
- **Container removal is expected, not data loss.** The switch from Compose → Dockerfile made Coolify retire the three containers the *dev compose* created (`db`, `redis`, `app`). They were never the production data store: production uses the managed `postify-db` / `postify-redis` resources reached through the injected `DATABASE_URL`/`REDIS_URL`, which are separate containers with their own persistent volumes and were not removed. Corroborated by: app healthy against the managed DB, host ports **5432/6379/3000 closed**, queue empty-but-reachable (Bull keys live in managed Redis). Historical rows cannot be counted without DB credentials; nothing in the deploy path drops tables (`prisma migrate deploy` only).
- **Stale-code protection:** `scripts/source-fingerprint.mjs` (deterministic allowlist: app/lib/prisma/public/scripts/types/worker + package.json, package-lock.json, next.config.ts, tsconfig.json, middleware.ts, instrumentation.ts, Dockerfile, entrypoint/start scripts, eslint/postcss config) is baked into the image and compared by `check-health.py` + the release smoke. Committed on this branch — not yet deployed, so the live build still reports `buildFingerprint: null`.
- **Metrics endpoint protected:** `/api/metrics` now requires `METRICS_TOKEN` (Bearer), an ADMIN session, or an IP listed in `METRICS_ALLOW_IPS`; unset both ⇒ 404 (no public exposure). Tests cover 404/401/200 and header-spoof rejection with proxy trust off.
- **Scans:** `npm audit --omit=dev` = 0 vulnerabilities; container scan workflow runs on every PR (HIGH/CRITICAL, ignore-unfixed).

### 2B — LinkedIn publishing
- **Verified capability, not assumed:** the production app is approved for *Sign In with LinkedIn using OpenID Connect* (`openid profile email`) plus **Share on LinkedIn** (`w_member_social`). Organization scopes (`r_organization_admin`, `w_organization_social`) and `offline_access` are **not** approved — requesting them makes LinkedIn reject the whole flow (probed 2026-08-05). Personal-profile publishing is therefore the supported path; page publishing stays implemented but requires Community Management API approval.
- **Implemented:** versioned REST member publishing (`POST /rest/posts` with `urn:li:person:{sub}`, `LinkedIn-Version` configurable via `LINKEDIN_API_VERSION`), image flow (`/rest/images?action=initializeUpload` → PUT bytes → post with `content.media.id`), SSRF re-validation of media at publish time, retry with `Retry-After` for 429/5xx/network, fail-fast on 401 and on expired tokens, ambiguous-outcome handling (201 without post id ⇒ FAILED), and `externalPostId` persisted for audit/dedupe.
- **OAuth/account handling:** personal-only org-denial no longer dead-ends the user (personal account is saved), and the connect page offers “Connect my personal profile” alongside pages so member publishing is available even when LinkedIn org scopes are refused.
- **Scheduling:** unchanged path — scheduled posts enqueue through Bull and call the same `publishPost`; no new infrastructure.
- **Tests:** 6 new LinkedIn tests (member text, image upload contract, 401 no-retry, 429 retry, expired token, ambiguous 201, page endpoint) + 4 metrics tests; suite is **59/59 green**, builds (app + worker) pass.

### Next
- Merge this branch to ship the fingerprint guard, metrics protection and LinkedIn member publishing, then deploy and verify.

## Phase 2A.2 — deployed and certified (2026-12-02, DeepSeek/OC-Dev agent)

- **Production live on `eda6720f2236290292a08b3abfdaa9ec0c3957c6`** (merge of PR #25): `/api/health` reports that commit with `uptimeSec` reset (real redeploy), db/redis/queue/worker healthy, queue 0 waiting/active/failed, `workers: []` (queue runs in the web process), `publish.published24h=0`.
- **GHCR artifact:** `ghcr.io/applabx/postify@sha256:e3cfc35b84cc10661bbf5eb40c50fb00bb892111f3ba58ddd7f773d6010a6051` (Trivy pass, cosign, SBOM, release manifest `release-eda6720f22…`).
- **Routing:** `postify.applabx.com` 200 via Cloudflare and direct origin; DNS 104.21.58.250 / 172.67.166.131. Only 80/443 reachable from the internet — **5432/6379/3000 closed**, so no dev-DB exposure and no compose leftovers listening.
- **Live security:** `/api/oauth/pending` 401, `/api/cron/refresh-tokens` 401 with no header and with `?secret=`, `/api/accounts` 307, CSP + `X-Frame-Options: DENY` + `nosniff` + referrer policy present. `/api/metrics` public (pre-existing P2).
- **Smoke:** `scripts/check-health.py` against live health with `DEPLOY_MODE=source` → SMOKE PASS. The Release run for `eda6720` predates the deploy and stays failed; re-running it now should pass.
- **Performance (live):** `/login` via Cloudflare p50 127 ms / p95 173 ms; `/api/health` p50 120 ms / p95 200 ms (origin p50 71 ms). Desktop 1280×800 and mobile 375×812 unauthenticated pages all 200, no horizontal overflow; the only console error is Cloudflare's analytics beacon blocked by our CSP.
- **Stale-code protection (this branch):** `scripts/source-fingerprint.mjs` hashes a deterministic source allowlist, the Dockerfile bakes it into the image, `/api/health` exposes `buildFingerprint`, and `check-health.py` + the Release smoke compare it with the checkout (mismatch/missing → fail). `buildSha` is null by Coolify design (runtime-only `SOURCE_COMMIT`), so `stale=false` is no longer the sole evidence. Verified locally: matching fingerprint passes, wrong/missing fails.
- **Owner-gated remainder:** locate the token-refresh caller (Coolify → postify-v2 → Scheduled Tasks) and switch it to `Authorization: Bearer`, then remove `CRON_ALLOW_LEGACY_QUERY=true`; add `COOLIFY_API_KEY` (read+deploy) so the Release workflow owns deployment before the GitHub App auto-deploy is disabled.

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
