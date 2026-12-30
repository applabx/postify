## POSTIFY-ANALYTICS-08 — Executive reporting, briefing, alert hygiene, OpenClaw read-only reports, test DB guard (2026-12-30)

- [x] Verified production baseline `47aa08535aa425f66f97eb80f7315f8744f162cb` healthy; existing analytics dashboard/portfolio/content/freshness/read-only internal overview capabilities reused; no prior reporting implementation.
- [x] Added executive report builder (`lib/analytics/reports.ts`): daily/weekly/monthly complete UTC windows with equal previous-period comparisons; multi-brand/platform comparisons; headline KPIs/coverage; diagnostics/top content/freshness/account coverage/publishing/alerts/caveats. No schema migration, no publishing/credential/brand/OpenClaw mapping changes, $0 incremental cost.
- [x] Added analytics Bull repeatable report schedules (daily/weekly/monthly) with deterministic job ids and Redis-backed report storage; one consolidated daily briefing email via existing SMTP to explicit `ANALYTICS_REPORT_EMAIL_TO`; weekly/monthly stored/readable without extra email; aggregated Telegram time-sensitive alerts via dedicated ops bot env with fingerprint/cooldown dedupe and per-period delivery claims (missing store fails closed). No outbound delivery occurred during tests.
- [x] Added read-only `GET /api/internal/analytics/reports` (service bearer + OpenClaw brand allowlist, no side effects/secrets/sibling accounts) and owner `GET /api/analytics/reports` (report + delivery config booleans only). Existing `/api/internal/analytics/overview` unchanged.
- [x] Added `lib/test-db-guard.ts` wired into `lib/prisma.ts`: test-runner Prisma connections reject non-local `TEST_DATABASE_URL`/`DATABASE_URL` hosts by default (targeted guard for direct `tsx --test` runs bypassing `scripts/check-dev-env.cjs`), explicit `POSTIFY_ALLOW_REMOTE_TEST_DB=1` override only for isolated remote fixtures; CI/local loopback DBs unaffected.
- [x] Validation: `tsc --noEmit` clean; `npm run lint:gate` 27/29; full local regression **389/389 pass, 0 fail, 0 skipped**; webpack production build and worker build pass. GA4 remains permission-blocked (not retried); existing daily local PostgreSQL backups preserved, S3 off-site/restore gaps unchanged (no restore/deletion).
- [ ] Owner action for external delivery: configure `ANALYTICS_REPORT_EMAIL_TO` (+ existing SMTP) and/or `ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN` + `ANALYTICS_ALERT_TELEGRAM_CHAT_ID` in Coolify, restart, and optionally verify first daily briefing/alert. No unauthorized recipients.
- [x] Merged via PR #141 (`f5f6ce3dcd5d0f127841cea4a44a05b2059d1693`) and deployed; production `/api/health` verified healthy on `f5f6ce3`, fingerprint `fc25accf931faabc22bd7f171f4e1169eb996f2d65bc3903c1442dfa95806ff4`, latest migration `20261227090000_brand_assignment_audit`, db/redis/queue/worker healthy. Public checks: owner `/api/analytics/reports` redirects to login (307); internal `/api/internal/analytics/reports` fails closed 401 `no-store` without service bearer. No live publication, outbound email, Telegram message, restore or backup deletion.

# TODO.md

## POSTIFY-BRAND-UX-01 hardening (2026-12-26)

- [x] Branch `feat/postify-hardening-01` from production baseline `b8384f4`; production preserved read-only until release.
- [x] Additive `BrandAssignmentAudit` migration (`20261227090000_brand_assignment_audit`) with no foreign keys and DB append-only triggers (`UPDATE`/`DELETE`/`TRUNCATE` rejected); applied locally to `postify`, `postify_test`, `postify_e2e`; Prisma validate clean.
- [x] Server-enforced identity verification (`identityVerified: true` + 8–500 char evidence) and atomic audit persistence for single/bulk `/api/brands/assign`, linked inventory create/update, and brand-suggestion approvals; rejected attempts write nothing; OpenClaw locks, credentials and history preserved. Unlinked inventory-only changes remain evidence-free.
- [x] Archived brands rejected with `409 brand_archived` on single/bulk/inventory assignment paths and excluded from `assignableBrands`.
- [x] Read-only owner-scoped `GET /api/brands/assignments` (`accountId`, `brandId`, `limit`); no OAuth fields returned. Updated Unassigned admin, Brand Manager and inventory Edit UIs to collect evidence; entrypoint fails fast if `POSTIFY_INTERNAL_BRANDS` is set and backfill script is missing; runbook updated.
- [x] Tests/gates: `tsc --noEmit` clean; lint gate 27/29; **377/377** local tests; webpack production build; worker build; local production-build Playwright E2E **108/108** checks, 0 console errors. Independent Sentinel retest **READY** (N1–N6 closed, 0 blockers; 4 nonblocking Low notes documented in HANDOFF/report).
- [x] Fresh pre-deploy Coolify backup `wd3ycamia1euqftxxf7oyyr3` (7,815,294 bytes, 2026-12-26T10:09:49Z). Corrected pre-deploy production snapshot + hashes captured (accounts/credentials/inventory-link/publications) for post-deploy comparison.
- [ ] Isolated backup restore blocked by infrastructure access: dump exists only on Coolify host internal volume; API cannot download dump; R2 backup disabled/empty; app server lacks `/data`, sudo, Docker. Owner action: provide authorised dump copy/read-only access + isolated Postgres target, then restore/verify. No production restore attempted.
- [ ] Release/deploy via `phase-postify-hardening-01` auto-merge/CI/Container Scan/Release/Coolify; verify `/api/health` commit, migration applied, production hashes match baseline, audit endpoint `total:0`, no new publications; write consolidated closure report.
- [ ] Nonblocking follow-ups (Low): brand deletion FK SetNull clears explicit brand without audit (owner-only; OpenClaw-key brands protected; production explicit assignments 0); hide archived brands in Brand Manager select; concurrency-safe previous-brand snapshot; blank-brand inventory Edit evidence field edge.

## POSTIFY-ANALYTICS-07 — Live GA4 activation, attribution reconciliation and conversion outcomes (2026-12-25)

- [x] Verified actual production baseline: `60f264a589677fcd4160e0403f76975fc12be865`, fingerprint `969d37b6102111f8a32163e544a79ee7f76609312bea27d020a6ff9e5ac353eb`, latest migration `20261224091536_ga4_compat_columns_real`; db/redis/queue/worker healthy. Live state unchanged: 32 connected accounts, 27 analytics-active, 32/32 inventory, 10 OpenClaw effective brands covering 29 accounts, 3 Unclassified, 0 persisted explicit Brand rows, 0 websites, 0 authorized GA4 properties, 0 genuine GA4 rows; queue diagnostics raw 20 / resolved 20 / active unresolved 0; schedules active (social sync 00:00Z, GA4 sync 02:00Z, prewarm every 5 min).
- [x] GA4 authorization investigation: production has **no usable Google authorization** — `oauthClientConfigured:false` (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` missing), `serviceAccountConfigured:false`, `refreshTokenEnvConfigured:false`, `connectionStored:false`, `configured:false`; no connected Google/YouTube accounts; no existing authorized read-only Google integration can be reused without owner configuration/consent. Production redirect URI is `https://postify.applabx.com/api/oauth/ga4/callback` (not usable until Google client credentials exist). Live property discovery returns `configured:false`, 0 properties; no property inventory or website suggestions could be generated. **GA4 remains permission-blocked; operational verdict BLOCKED (no live claims).**
- [x] Live production UI/API verification of permission-blocked state: Traffic & Conversions workspace renders explicit GA4 owner-action empty state with KPI nulls/reasons; Operations GA4/website registry shows permission-blocked diagnostics and 0 websites; UTM config disabled by default and read-only preview still works; fresh sanitized desktop/mobile production screenshots saved under `/tmp/opencode/analytics07-screenshots/`. Existing website registry/manual validation/conversion mapping remain deployed but no websites were fabricated. No historical posts/publishing destinations/credentials/OpenClaw locks changed.
- [x] Remaining unclassified accounts inspected: `Gilbert Neo` LinkedIn Page (id `cmxyye4yx0017f8hfsg0m6rbp`, handle `gilbertneopage`, active, analytics-active), `Gilbert Neo` LinkedIn Personal (id `cmxyye4vv0001f8hfl0iktfqf`, requires `r_member_postAnalytics`), `9cv9 Vietnam` Facebook Page (id `cmxynp7n60001c47ysvteqo97`, inactive/policy-paused, preserved paused). Suggestions API returns 3 pending unresolved with `requiresOwnerConfirmation:true`, no name-based inference, no production decisions applied. One consolidated owner confirmation request prepared (personal brand for Gilbert Neo optional; 9cv9 Vietnam assignment optional; leave Unclassified if not confirmed).
- [x] Database backup readiness verified via temporary read-only GitHub Actions diagnostic using existing `COOLIFY_API_KEY` secret (sanitized metadata only; token never exposed; diagnostic branch/workflow removed): Coolify database `postify-db` (`mokffvpqs75w6cg3ixyxxzuq`) is standalone PostgreSQL running healthy/private (ssl_mode require). Automated backup config `oxcve7mtxn5l0evfa0j8clwx` is enabled with cron `0 3 * * *` (daily 03:00 UTC, timeout 3600s), scope database `postify` (`dump_all:false`), local backup enabled, **S3 off-site disabled (`save_s3:false`)**. Latest successful backup execution `dgxdybonmbbzu8u3zuajn7fx` at `2026-12-25T03:00:07Z`, 7,218,332 bytes (~7.2MB), stored locally at `/data/coolify/backups/databases/root-team-0/postify-db-mokffvpqs75w6cg3ixyxxzuq/pg-dump-postify-1798167607-dgxdybonmbbzu8u3zuajn7fx.dmp`; 113 executions retained, daily successes Dec 16–25. Retention fields (amount/days/max storage locally & S3) are all `0` (no explicit retention cap configured), `missing_backup_notification_days=0` (no explicit missing-backup alert threshold configured), no explicit backup encryption setting exposed. **Restore verification not performed** (no host/backup-file access or isolated DB credentials authorized; production untouched). Owner actions: enable off-site S3 + explicit retention + monitoring/encryption as desired and perform isolated restore test.
- [x] QA gap resolved: the single skipped regression test (`tests/token-lifecycle.test.ts` — concurrent token refresh rotation + disconnect-wins-over-late-refresh, material publishing reliability workflow) was skipped because it only read `TEST_DATABASE_URL` while CI/local runs set `DATABASE_URL`; test now falls back to `DATABASE_URL`, passes (2/2 in file), and full regression is **369/369 pass, 0 skipped, 0 failed** locally with PostgreSQL+Redis. tsc clean; lint gate 28/29; plain `npm run build` pass; worker build pass; webpack build verified after build lock cleared. Test/docs-only release deployed via standard pipeline; production revision verified below.
- [x] UTM readiness: existing deterministic UTM module/config/preview verified; automatic insertion remains disabled (`enabled:false`), no production config/link saved, canonical duplicate protection tests pass; recommended brand/platform conventions documented in HANDOFF/report; no historical posts modified and no social publication performed. $0 incremental cost; no code feature development substituted for blocked live GA4 acceptance.

## POSTIFY-ANALYTICS-06 — Social attribution, GA4 integration, website registry, UTM and business outcomes (2026-12-24)

- [x] Inspected existing analytics architecture and verified current production baseline (`3f2ec8b` docs merge, 32 connected accounts after concurrent OC06 Tumblr activation, 27 analytics-active, 32/32 inventory, 7 accounts OpenClaw `9cv9`, 25 Unclassified, 0 persisted Brand rows, latest migration `20261223190000_telegram_prospective_history`). No publishing destinations, credentials, OpenClaw config or Facebook/X policy changed.
- [x] Brand classification: added evidence-based suggestions (`lib/analytics/brand-suggestions.ts`) inspecting OpenClaw allowlist locks, Postify internal publishing ledger brand keys, owner-configured website domains, inventory profile URLs and recent linked public domains (account name/handle never sole basis); suggestions include account identity, proposed brand, evidence, confidence, conflicts and `requiresOwnerConfirmation: true`; consolidated bulk review UI (`app/analytics/brand-suggestions.tsx`) and `/api/brands/suggestions` + `/api/brands/suggestions/review` support approve/correct/reject together, persist decisions, create/reuse verified brands only on owner action, preserve OpenClaw locks, update historical grouping via existing dynamic brand resolution and invalidate analytics caches. Newly connected accounts auto-register in inventory via authoritative provider identity in sync + portfolio read + periodic sync-all (idempotent, no duplicates).
- [x] Website registry: additive Prisma models `Website`, `WebsiteConversionEvent` with owner/brand mapping (verified/OpenClaw brand required, Unclassified rejected), name/domain/canonical hostname, optional GA4 property ID/name/account, reporting timezone/currency, connection status, discovered existing key events, conversion objective mappings, blockers, last sync/error; unique owner+hostname and owner+GA4 property prevent duplicate property aggregation/double counting; multiple websites per brand supported; CRUD/validation routes `/api/websites`, `/api/websites/[id]`, `/api/websites/[id]/validate`.
- [x] GA4 connector (read-only, FREE_ONLY): `lib/analytics/ga4/{schema,auth,client,sync}.ts`; supports encrypted stored OAuth refresh token (`/api/oauth/ga4/start` + callback, analytics.readonly scope only), `GA4_REFRESH_TOKEN` env OAuth, and read-only service account JSON/fields; token refresh/caching; property discovery via Admin API accountSummaries; property metadata/data streams/keyEvents read-only; Data API report requests validated locally and via `checkCompatibility`; rate-limit/5xx retry with Retry-After; sanitized permission diagnostics; quota notes; no paid Google services/Admin writes.
- [x] GA4 synchronization: daily incremental cron (`GA4_SYNC_CRON` default 02:00 UTC), manual sync and resumable chunked historical backfill via Bull queue `analytics-ga4-sync-website`/`analytics-ga4-sync-all`; idempotent replace/upsert rows by reportType/date/dimension hash/metric; preserves property timezone/currency; metadata captures warnings/thresholding/quota; resumable cursor and cancellation; freshness monitoring; sync runs/states APIs `/api/analytics/ga4/sync`, `/api/analytics/ga4/properties`, `/api/analytics/ga4/connection`.
- [x] Website traffic analytics + attribution: additive `Ga4DailyMetric` normalized rows for date totals, traffic_source, campaign, landing_page, content (utm_content via sessionManualAdContent), device, country, configured conversion_events; `lib/analytics/traffic.ts` + `/api/analytics/traffic` (cached) exposes KPI comparisons, social sessions/engaged/engagement rate, configured conversion event counts, exact GA4 session key event rate (live single-property aggregate only), revenue per currency (mixed currencies never combined), active/new users only via single-property live aggregate and never summed across days/properties, trends, platform/website/campaign/landing/device/country comparisons, content-level attribution, attribution coverage, freshness, thresholding/incomplete-day caveats; `lib/analytics/attribution.ts` deterministic exact UTM vs inferred referral/paid classification and reliable account/content resolution only via saved UtmLink or unique deterministic token; no provider-click=sessions assumption; no fabricated attribution.
- [x] Conversion tracking: read-only existing GA4 key event discovery (`properties.keyEvents.list`), owner-selected event mappings with objective labels; event counts preserved as counts; converting sessions and unique converting users explicitly unavailable from the Data API report; GA4 session key event rate kept separate; no GA4 key events created/modified; currencies preserved.
- [x] UTM tracking: pure `lib/analytics/utm.ts` deterministic platform/account/content identifiers, preserves original canonical URL/query/fragment, replaces duplicate utm_* params, optional term, canonical article identity ignoring UTM tags/fragments; opt-in `UtmConfiguration` disabled by default; `/api/analytics/utm/config`, `/preview`, `/links` (saved tracked links only; no publishing); UI preview/configuration in Operations; tests prove differently tagged versions of same article share canonical key and cannot bypass internal publish approval/destination duplicate safeguard; no historical posts modified and no silent insertion into existing publishing workflows.
- [x] Traffic & conversions workspace: new lazy `Traffic & conversions` tab (`app/analytics/traffic-workspace.tsx`) with brand/date global filters + website/platform local filters, KPI cards, attribution coverage, trend, deterministic Social-to-website analysis, platform/website/campaign/landing/configured conversion/content/device/country tables and freshness/caveat disclosure; GA4/website registry/conversion mapping/UTM preview UI in Operations (`app/analytics/ga4-settings.tsx`); Overview kept compact.
- [x] Performance: dashboard cache v3 with stale-while-revalidate (fresh TTL 60s + stale 300s), background single-flight refresh, versioned invalidation, freshness headers/UI chip, cache stats (`/api/analytics/sync.cacheStats`), analytics queue prewarm every 5 minutes + startup warm job; flow totals query rewritten to per-day hash aggregation (reduced cold query cost); no new infra/dependencies; benchmark rerun with 200 brands/1,000 accounts/240,000 metric rows (see HANDOFF for actual p50/p95).
- [x] Testing: `tsc --noEmit` clean; ESLint gate 28/29; full regression **353 pass, 0 fail, 8 skipped** (new UTM, GA4 schema/auth/client/sync/traffic, website registry, brand suggestions/auto-inventory, cache SWR/prewarm, internal publish tagged-duplicate tests); webpack production build pass; worker build pass; local migration deploy + fresh schema verified; local production-build Playwright E2E desktop + mobile 390/375/320 passed (traffic workspace/filters, suggestions approve, GA4 website registry, UTM preview/save, accounts, cache stats, zero overflow/no console errors); local DB seeded fixture website/GA4/UTM/suggestion data.
- [ ] Live GA4 authorization: production has no configured GA4 read-only credential/property (permission-blocked); connector and UI deployed and fixture-tested, but genuine GA4 property coverage/historical website imports/reconciliation remain owner-authorization blocked. Do not claim live GA4.
- [ ] Owner actions: verify brands and review/approve/correct/reject the 25 Unclassified accounts via consolidated suggestions UI (no automatic name-based assignment); connect GA4 via Google OAuth (read-only) or add read-only service account/refresh token env + grant Viewer to GA4 property(s), then create websites, validate properties, map existing key events and run backfill; optional provider scopes/approvals unchanged; Facebook paused; X paid-disabled. $0 incremental running cost.
- [x] Production deployment/live acceptance (2026-12-24 ~20:00 UTC): merged via PR #131 (merge `06ed5bfc5ff6ece9a31dc6bc51aeddc444a258c8`, source from `30b59f0`/`64bb58f`); production `/api/health` healthy on `06ed5bfc`, db/redis/queue/worker healthy, additive migration applied `20261224091536_ga4_compat_columns_real`; concurrent OpenClaw activation changed authoritative `POSTIFY_INTERNAL_BRANDS` mappings (actual live state now 10 OpenClaw brands covering 29 accounts: `9cv9` 18, `jobsrefer` 3, `ao-dai-store` 1, `applabx` 1, `gils-product-studio` 1, `invest-vietnam` 1, `nghe-dev` 1, `postify` 1, `sunnyanhanh` 1, `urbancv` 1; Unclassified 3: `Gilbert Neo` LinkedIn Page, `Gilbert Neo` LinkedIn Personal, `9cv9 Vietnam` Facebook Page; persisted Brand rows 0; inventory 32/32; 27 analytics-active, 3 partial UGC, 3 requires permissions, 2 Facebook paused, 0 failed/stale). Suggestions API returns pending 3 unresolved with `requiresOwnerConfirmation`, no auto-assignment and no production decisions applied. GA4 live connector is **permission-blocked** (`configured:false`, 0 websites); Traffic workspace renders explicit permission-blocked state with KPI nulls (`no_websites_configured`, `no_configured_conversion_events`); UTM preview verified live preserving `?ref=...#section`, one UTM set, auto insertion disabled. Production desktop/mobile (390/375 embedded viewport using owner session) screenshots captured under `/tmp/opencode/analytics06-screenshots/`.
- [x] Follow-up fix PR #132 (merge `6c55217d14137a6c2aa476ab84ab4554c6ef94be`, deployed live): classify failed maintenance jobs as resolved when a later completed run of same job exists; unique 5-minute prewarm job slots (avoid collision with failed boot job id); align Tumblr expected account metrics to `FOLLOWERS` (content-level engagement only) removing dashboard/portfolio partial-count mismatch; explicit account IDs for all-owner dashboard queries. Final live verification on `6c55217`: health healthy; migration `20261224091536_ga4_compat_columns_real`; queue diagnostics raw 20/resolved 20/active 0; Redis prewarm 3, schedules active (sync 00:00Z, GA4 02:00Z, prewarm every 5 min); dashboard partial 3 matching portfolio; warm SSR TTFB 352–579ms, cold all-brands server data 649ms, warm API server 3–8ms (107,663B), benchmark p50 direct all 1,601ms/cache cold 1,631ms; local tests 368 pass/1 skipped/0 fail; screenshots under `/tmp/opencode/analytics06-screenshots/`. Detailed numbers in HANDOFF.md.

## OC-SOCIAL-06 platform onboarding wave (2026-12-24)

- [x] Connected new existing official destinations with existing Postify connectors: Bluesky `9cv9recruitment.bsky.social`, Instagram `@9cv9official`, Facebook `9cv9 Singapore` Page (`1782279662065630`, owner-approved existing Page in portfolio `9cv9`), Tumblr new blog `9cv9recruitmentagency.tumblr.com`; restricted `9cv9.official` Page untouched/owner-manual.
- [x] Safeguards implemented and deployed for new destinations: Meta `business_management` OAuth scope; Facebook/Instagram/Bluesky/Tumblr unified internal history; Bluesky/Tumblr internal publishing; Tumblr OAuth1 RFC5849 fix + request-secret persistence; Bluesky facet links + Facebook attachment links for canonical URL extraction; OpenClaw allowlists/limits/URL validation/bindings.
- [x] Verification: Postify PRs #123/#124/#126 merged; production health ok at `fdb82fdb216d2f0052566c522a1238b1407091ae`; Postify tests/build/lint pass; OpenClaw 64/64 tests pass; live sync Bluesky 1,633 / Facebook 61 / Instagram 3,548 / Tumblr 0 records complete/usable; exact-URL + semantic dedup verified on new destinations; Telegram stale-lastError reliability defect fixed and `usable:true` restored.
- [x] Status matrix written: `/Users/gilbertneo/Developer/Openclaw/OC-SOCIAL-06-STATUS.md`.
- [ ] Pending: first genuine native Telegram channel post observation (webhook registered/healthy; no test post created); Pinterest provider Trial access approval; Google Business Profile owner review (owner marked not eligible/needs review); optional Tumblr blog title rename; restricted Facebook Page remains owner-manual.
- [ ] Separate observation: Postify `/accounts` Check connections reported HTTP 403 LinkedIn identity probes; not changed by this work; review separately if persistent.

## POSTIFY-ANALYTICS-05 — Multi-brand organization, executive dashboard, advanced content analytics, performance & mobile acceptance (2026-12-24)

- [x] Preserved existing owner session; no credentials/cookies requested or extracted; verified actual production revision (started `cb12d49`, deployed ANALYTICS-05 through phase PR/auto-merge/Coolify; concurrent OC06 accounts subsequently present — actual state verified live with 31 connected accounts).
- [x] Multi-brand architecture: virtual Default renamed **Unclassified** (not treated as a business); effective brand listing includes persisted + OpenClaw allowlist + Unclassified; `/api/brands` now returns `effectiveBrands`/per-account effective brand; consolidated Brand mapping review UI with Unclassified Accounts view, create/delete verified brands, multi-select bulk assign; `/api/brands/assign` supports bulk `accountIds`/`inventoryIds`, preserves OpenClaw locks server-side, syncs linked inventory brand, invalidates analytics cache once. No publishing destination/credential/auth changes and no name-based brand inference.
- [x] Live verified mapping: OpenClaw `9cv9` allowlist = 6 accounts (`9cv9 | Vietnam Number One Career Platform`, Threads `9cv9`, Telegram `9cv9 Official`, Bluesky `9cv9recruitment.bsky.social`, Facebook `9cv9 Singapore` paused, Instagram `9cv9` needs scope). Unclassified = 25 accounts (23 LinkedIn Pages not explicitly mapped + LinkedIn Personal `Gilbert Neo` + Facebook `9cv9 Vietnam`). Persisted explicit Brand rows remain 0; no unverified assignments made.
- [x] Account inventory completion: added `POST /api/account-inventory/bulk`, automatic linking by authoritative `postifyAccountId`/provider identity, dedupe preservation, archived-row preservation; manual create now auto-links unique owned account by platform+providerAccountId. Production bulk registration executed live: 31 registered, 0 linked-existing, 0 skipped, 0 errors; active inventory 0→31; `connectedAccountsWithoutInventory` 31→0; inventory coverage complete 31/31; no duplicate `SocialAccount` rows; metrics/follower totals unchanged; Unclassified/inventory UI shows connected/disconnected/archived/filter controls.
- [x] Executive dashboard redesign: `/analytics` now a server component that loads `getDashboardDataCached` on the server and passes initial data to client (no initial `/api/analytics` client fetch); compact Overview with global brand/platform/account/date selectors, 7/30/90 presets, KPI cards, three trend charts, factual Performance Change Diagnostics, compact engagement/audience grid, side-by-side brand/platform comparison, top content preview, coverage/freshness strip and links; technical Freshness, Sync/Backfill, Provider Activation Center and Publishing moved to Operations; inventory to Accounts & Inventory; brand mapping to Brands. Existing `brandId`/`platform`/`accountId`/`from`/`to` deep links preserved; new `view=overview|brands|content|accounts|operations` links and back/forward support.
- [x] Brand performance workspace: `view=brands` shows verified brand cards + separate Unclassified account bucket (not a business) + mapping review; selected brand workspace shows 12 KPI cards (followers, net growth, gains/losses, impressions, engagements, weighted rate, link clicks, profile views, publishing activity, video/content views), trends, diagnostics, paginated account-level comparison table (drilldown to account detail via `accountId`), platform comparison, coverage/freshness and brand top content. Combined followers explicitly labelled sums, not unique people; missing metrics remain —.
- [x] Advanced content analytics: `/api/analytics/content` + `/api/analytics/content/[id]` and `view=content` workspace over `AnalyticsContent`/`ContentMetricSnapshot`: paginated table (25 default, 10–100), search captions/URLs/provider ids, brand/platform/account/date/format/metric-coverage filters, sort by engagements/impressions/likes/comments/shares/clicks/reach/rate/newest with nulls last, persisted query pagination, original publication links, Postify vs native/historical origin, lifetime snapshot labels, individual post detail modal with provider metric snapshots; Top performing and Low performing (metrics-only; missing metrics never classified as underperforming) quick views. Deterministic analyses: publishing frequency/avg per week, format, UTC day-of-week, UTC time-of-day, engagement distribution, content age, repeated article URL performance; all with explicit descriptive-not-causal caveats and no AI recommendations. Production scope verified: 40,973 total content rows (40,971 native/historical + 2 Postify-linked), 2,869 with metrics (7.0%); default 30-day view 1,550 posts (1,124 with metrics / 72.5%; 426 missing).
- [x] Live performance-change investigation (30D `2026-11-25→2026-12-24` vs prior `2026-10-26→2026-11-24`; same pattern as earlier report's one-day-earlier windows): impressions 20,068 vs 47,397 (-27,329 / -57.7%); engagements 369 vs 413 (-44 / -10.7%); likes 325 vs 238 (+87 / +36.5%); link clicks 47 vs 171 (-124 / -72.5%); comments 0 vs 4; shares -3 vs 0; profile views 304 vs 355; publishing activity 3 vs 0. Reporting completeness identical: 24/31 accounts with data in both periods; 30/30 reporting days each for top decliners; both windows inside 90-day backfill; rate comparison withheld due coverage mismatch (11 vs 12 accounts with positive denominator). Historical content volume current 1,550 vs previous 1,679 (-7.7%) and Postify publishing rose 0→3, so decline is not explained by publishing inactivity. Decline concentrated in 4 large LinkedIn Pages: `9cv9` -10,952 (17,632→6,680), `9cv9 Tech Hiring` -7,339 (9,576→2,237), `9cv9 Indonesia` -5,762 (10,541→4,779), `9cv9 | Vietnam...` -4,776 (7,331→2,555), sum -28,829, partly offset by `9cv9 UAE` +1,224 (1→1,225) and `AppLabx` +1,151 (1,356→2,507). Reported factually as descriptive association, not causal; provider reporting-latency/day coverage/history did not explain the headline delta.
- [x] Production performance before/after: before — client fetch waterfall, KPI data ready ~3.44s, warm `/api/analytics` 620–650ms, decoded payload 78,212B. After — SSR initial dashboard (warm reload TTFB 287–311ms, first-contentful-paint ~336ms, load event 528–559ms; KPI data present in SSR HTML; cold first request after restart/MISS TTFB ~2.6s); warm `/api/analytics` measured 461–547ms (88,263B decoded, gzip ~15KB, under 100KB payload target) with client network baseline ~280ms; server-side auth+data on HIT ~5ms; target warm <400ms not reached end-to-end due network/transfer, documented. Content API cache MISS ~2.2–2.6s then HIT 270–506ms (53KB for 30-day scope); portfolio ~350–707ms (46KB); sync diagnostics ~292–954ms. Dashboard queries consolidated into one parallel wave; duplicate per-request owner DB lookup removed; cache prefix bumped to v2 and content cache added; no new migration/infrastructure.
- [x] Synchronization/operations cleanup: 24 historical failed Bull jobs retained (not deleted); `/api/analytics/sync` now returns `queueDiagnostics` classifying 24/24 resolved historical failures (failed 2026-12-23T12:00Z, resolved by later success 2026-12-24T06:00Z), 0 active unresolved, oldest/newest, sample receipts, repeatable schedule next run and delayed job; UI shows separate active/historical/raw chips + diagnostics disclosure. Live scheduled sync verified: 00:00 and 06:00 UTC runs completed 20 incremental jobs (17 SUCCESS + 3 PARTIAL UGC warnings, 0 failed); queue completed 45, failed 24 preserved, delayed 1 next `2026-12-24T12:00:00Z` (`0 */6 * * *`); Bluesky newly connected account synced automatically at 00:00 (300 posts/1,501 metrics) and manual 90-day backfill completed (9,799 records, 8,166 snapshots, 18 requests); 4 legacy UGC accounts retain supported metrics + `post_statistics_ugc_unsupported` warnings; discovered 40,973 vs imported 40,971 reconciled exactly as 2 Postify-linked `AnalyticsContent` rows.
- [x] Live provider coverage current: 31 connected accounts — 24 LinkedIn Company Pages (21 active + 3 partial UGC), 1 Bluesky active, 1 Telegram active = 26 analytics-active; 3 requires permissions (LinkedIn Personal `r_member_postAnalytics`, Threads `threads_manage_insights`, Instagram `instagram_manage_insights`); 2 Facebook Pages policy-paused; 0 failed accounts; 0 stale. No paid X calls, Facebook stays paused, no unnecessary reconnects, no publication.
- [x] True production mobile acceptance: authenticated browser session reused; beyond the 773px desktop pane, a same-origin authenticated production srcdoc viewport technique rendered the live `/analytics` SSR HTML/CSS/JS at genuine 390 and 375 CSS px (mobile media queries active) and exercised real authenticated APIs without extracting cookies/secrets. Verified Overview, Brands, brand workspace, account drilldown, Content table/analysis/detail modal, low-performing filter, Accounts & Inventory filters/bulk control, Operations freshness/sync diagnostics/provider center, global brand/date filters, zero page overflow after fixing a 14px chip overflow on mobile account detail; standard buttons/selects/tap target sizes checked; local Playwright mobile contexts (320/375/390/430 with isMobile+hasTouch) also passed. Desktop and mobile production screenshots saved under `/tmp/opencode/analytics05-screenshots/` (sanitized).
- [x] Testing: `tsc --noEmit` clean; ESLint gate 28/29; full regression **336/336 pass**; analytics suite 55+ tests incl. new content analytics, org bulk assignment/inventory, dashboard v2; webpack production build pass; worker build pass; fresh migration not needed (no new schema migration; production latest migration stays `20261223190000_telegram_prospective_history`); local Playwright production-build E2E desktop 1280 + mobile 390/375/320 passed zero overflow/no console errors; performance/latency benchmarks recorded.
- [x] Release: phase PR `phase-analytics/analytics-05` auto-merged to master (`56045c9`) then concurrent OC06 PR #123 merged (`0a880f6`); production verified healthy on `0a880f6` (db/redis/queue/worker healthy, migration unchanged, scheduled sync/backfill/UI flows live-verified). Follow-up fix commit adds mobile chip wrap, provider account-coverage expectation alignment (Bluesky/TikTok follow-only), repeated URL backslash normalization and `Server-Timing` diagnostics; docs updated with live results.
- [ ] Unavoidable owner actions: verify/create explicit analytics Brand rows and assign the 25 Unclassified accounts only after business ownership is confirmed (e.g. candidate brands AppLabx/Invest Vietnam/UrbanCV/Viet Property Partners exist only as candidates; no name-based inference was made); request missing provider scopes/approvals & reconnect affected accounts (LinkedIn Personal, Threads, Instagram, YouTube/TikTok/Pinterest/Bluesky/Tumblr as desired); Facebook remains paused; X remains paid-disabled. No new paid APIs/services or infrastructure introduced.

## POSTIFY-ANALYTICS-04 — Live operational activation and real portfolio analytics (2026-12-23)

- [x] Authenticated production acceptance completed on `https://postify.applabx.com` with the owner's single interactive sign-in (no credentials/cookies requested or extracted); dashboard desktop/tablet (773 CSS px) and responsive CSS/mobile rules verified, fixture banner absent, zero horizontal overflow.
- [x] Live portfolio inspected from production APIs: 28 connected accounts — 24 LinkedIn Company Pages, 1 LinkedIn Personal (missing `r_member_postAnalytics`), 1 Threads (missing `threads_manage_insights`), 1 Telegram channel (`9cv9 Official`), 1 Facebook Page (inactive/policy paused). Effective brands: OpenClaw `9cv9` (3 accounts: Vietnam Page, Telegram, Threads) and virtual Default brand (25); 0 persisted explicit Brand rows; 0 active inventory records (28 connected accounts not yet linked to inventory).
- [x] Fixed confirmed live LinkedIn collector defects: Rest.li 2.0 raw `timeIntervals` tuple/encoded URNs and raw `shares=List(...)` query; exposed sanitized run warnings in `/api/analytics/sync`; stopped sending unsupported `ugcPosts` query (LinkedIn returns HTTP 400 param validation) and recorded explicit `post_statistics_ugc_unsupported` warnings instead of doomed calls/fabricated zeroes.
- [x] Activation result: all 25 eligible accounts (24 LinkedIn Pages + Telegram) synced live with latest run SUCCESS/PARTIAL and 0 failed accounts; 25/28 analytics-active collectors with genuine production data; 4 LinkedIn Pages (`9cv9 UAE`, `Invest Vietnam`, `Nghe Dev Tech Community`, `Sunny & AnhAnh Productions`) have partial metric coverage only because legacy `ugcPost` lifetime metrics are unsupported by LinkedIn's share-statistics API (org-level daily metrics are complete; unavailable post metrics remain missing, not zero).
- [x] 90-day historical backfill (`2026-09-25` → `2026-12-23`) completed for all 25 eligible accounts: 25/25 terminal, 21 COMPLETED + 4 COMPLETED with warnings, 0 failed/in-progress; 40,653 posts discovered / 40,651 imported, 41,924 metric rows retrieved; earliest rounded content `2018-06-25`, earliest metric `2026-09-25`; resumable chunk/cursor chain verified (~8 chunks for first page, idempotent re-sync).
- [x] Fixed confirmed operational control defects: terminal PARTIAL backfills are no longer reported as in progress/cancellable/resumable (`Resume incomplete` now queues 0 jobs for completed/partial-terminal accounts), backfill summary separates completed-with-warnings, portfolio brand filter includes the virtual Default brand while `brandsTotal` excludes it, and backfill brand options use dashboard brands instead of only the current 10-row page.
- [x] Metric reconciliation: brand sum equals total (OpenClaw `9cv9` + Default = all metrics); unconnected inventory record added via production UI left KPI totals unchanged and was archived (`Awaiting connection` 1→0); sample LinkedIn followers reconciled against authoritative public LinkedIn pages — `9cv9 | Vietnam Number One Career Platform` 13,065 stored = 13,065 public; `9cv9 Tech Hiring and Offshoring` 5,341 stored = 5,341 public. Lifetime content snapshots stay separate from org daily aggregates (no double counting); REACH/NET_FOLLOWER_GROWTH/null-metric semantics preserved; provider negative daily `shareCount` net-removal corrections preserved rather than clamped.
- [x] Verified production dashboard controls: 7D/30D ranges + previous-period comparisons, brand (`9cv9` vs all) and platform/account filters and isolation, coverage status tiles + portfolio drilldown, inventory add/archive flow, provider activation center (12 providers, Facebook paused, X paid disabled, missing scopes surfaced), sync/backfill panel (queue 0 waiting/active, 1 delayed scheduled job, 0 current failed accounts; 24 residual pre-fix failed queue entries retained, no active failure), per-account sync frequency/auto-sync controls, and authenticated API latency/payload samples.
- [x] Verification/release: tsc clean, lint gate 28/29, analytics regression suite **48/48**, webpack production build pass; released via phase `auto-merge`/CI/Container Scan/Release/Coolify PR #120 (merged `master`, production commit verified via `/api/health` with db/redis/queue/worker healthy).
- [ ] Remaining owner/provider blockers: LinkedIn Personal `r_member_postAnalytics` + reconnect; Threads `threads_manage_insights` + reconnect; Instagram/YouTube/TikTok/Pinterest/Bluesky/Tumblr missing app credentials/accounts/approvals; Facebook remains paused; X paid disabled (no paid calls); register connected accounts in inventory/assign explicit brands if desired; legacy `ugcPost` post-level metrics remain a LinkedIn provider limitation (org metrics unaffected).


## OC-SOCIAL-06 Telegram prospective channel publication tracking (2026-12-23)

- [x] Official Bot API webhook intake for `channel_post` / `edited_channel_post` at `/api/oauth/telegram/webhook`, authenticated by `X-Telegram-Bot-Api-Secret-Token` (hash only stored); persistent per-bot/channel/update schemas via additive migration `20261223190000_telegram_prospective_history`; duplicate-safe update receipts, checkpoints, post edits, service/malformed/unmatched handling.
- [x] Unified publication history reuse: `/api/internal/history` `platform: telegram` unions webhook-captured posts with Postify's own successful Telegram publications; canonical URL extraction (visible + text_link entity links), pagination offsets, exact/caption/14-day semantic dedup preserved through OpenClaw Stage A + fresh Stage B; no posting limits/costs/agents/infra.
- [x] Reliability/coverage detection: webhook URL/allowed-updates mismatch, pending updates, delivery/sync errors since activation, confirmed update-id receipt gaps (2-min grace), missing baseline, sync errors/staleness; owner-confirmed manual history review retained whenever coverage is unreliable; reliable baseline removes only repeated manual confirmation, never per-post owner approval.
- [x] Service-auth `/api/internal/telegram-tracking` enable/status/confirm-baseline and automatic webhook registration on Telegram connect; bot change resets baseline; personal OpenClaw Telegram and @NineCVNine untouched.
- [x] Verification: Postify tsc, lint gate 28/29, tests **331 pass/1 pre-existing skip** (6 new Telegram tests incl. DB E2E), webpack + worker build, local migration deploy; OpenClaw 60/60 tests, VPS engine/socialctl deployed, gateway ready, timer tick syncs prospective history, SQLite integrity ok.
- [x] Production deploy: PR #119 merged `ae0be07ce4540dadddeb92a837c06b2257f0a25c`; health ok + fingerprint `5779acb9…`; webhook registered and healthy (`getWebhookInfo` URL match, allowed updates, pending 0, no errors); seeded canary `https://t.me/ninecvnineofficial/3` visible in internal history. Owner confirmed baseline 2026-12-23T19:20:44.920Z; OpenClaw sync coverage usable/complete, `tracking_reliable: true`, `baseline_complete: true`; canary dedup = exact_duplicate; distinct article = eligible_for_review.
- [ ] Live webhook delivery observation pending first new channel post after activation (no artificial post was made); pre-tracking history is not available via Bot API (owner-confirmed baseline + Postify canary seed) and deleted channel posts are not reported by Bot API.

## POSTIFY-ANALYTICS-03 — Live activation, complete portfolio inventory, provider expansion, backfill/sync controls (2026-12-23)

- [x] Verified baseline: master/production `3dd19d9` (fingerprint `917e746c`, migration `20261222180000_analytics_foundation`), no concurrent account-activation code or open non-dependabot PRs; preserved separate analytics worktree and reused shared `internal-history.ts` untouched.
- [x] Account inventory: additive migration `20261223120000_analytics_inventory_backfill` (`AccountInventory` + `AnalyticsSyncState` backfill fields), CRUD `/api/account-inventory` / `[id]`, portfolio `/api/analytics/portfolio`; duplicate consumer/provider IDs rejected; owner isolation; linking to existing connected SocialAccount preserves metrics/publishing; OpenClaw mapping locks preserved; archive/edit/filter/assign UI.
- [x] Executive coverage dashboard: compact `accountCoverage` summary in `/api/analytics` built from scoped loaded data; coverage tiles, status drilldown, brand/platform/status filters, inventory management form. Unconnected inventory records excluded from performance totals and incomplete-inventory notes shown.
- [x] New guarded collectors with fixtures/tests: LinkedIn Personal (`r_member_postAnalytics`), Threads (`threads_manage_insights`), Instagram (both Facebook Login and independent Instagram Login scope sets/hosts), YouTube (`yt-analytics.readonly` + `youtube.readonly`), TikTok (`user.info.stats` + `video.list`). No live requests claimed; no independent Instagram OAuth implementation exists in current master, collector is prepared for it.
- [x] Historical backfill + sync controls: resumable cursor chunks, backfill status/window/cancel fields, start/resume/cancel API `/api/analytics/backfill`, progress counts/dates/retention, lazy dashboard controls, per-account cadence/auto-sync PATCH, sync status GET, retry failed/account sync, queue isolation preserved, Postify-vs-native URL dedupe. (Backfill progress now includes provider retention; tests cover cancellation/safe restart/partial cursor.)
- [x] Provider permission & activation center API/UI (`/api/analytics/provider-actions`), no secrets; Facebook paused policy, X paid disabled, provider-specific missing scopes/approval/reconnect/costs/historical limits/next action displayed.
- [x] Metric correctness preserved/extended: missing ≠ zero; range totals not fabricated into daily rows; lifetime content metrics marked `metricScope: lifetime`; engagedViews not conflated with views; TikTok cumulative likes not daily; Web sessions/total values handled conservatively; comp coverage/staleness uses provider latency + cadence.
- [x] Verification: tsc, lint gate 28/29, full regression **325/325**, production webpack build, worker build, fresh-DB migration **23/23** (allOk, AccountInventory + backfill columns present; fresh DB dropped), Playwright E2E desktop/mobile 320–1440 px all checks pass; performance re-benchmarked (warm 1 ms/p95 1–3 ms; payload 113.4 KB; local warmed page load 1.245–1.423 s).
- [x] Release/deploy via PR #112 (`phase-analytics/analytics-03`) auto-merge/Release/Coolify: merged master `56ebdebc8d0bf736fd6c4793e10e2790b5ec3165`; production health verified 2026-12-23T09:50:51Z: commit `56ebdeb`, fingerprint `22a59a83…` (288 files), migration `20261223120000_analytics_inventory_backfill` applied, db/redis/queue/worker healthy, Cloudinary configured, queue 0 waiting/active/failed/delayed 2; unauthenticated guards + internal API 401 verified.
- [ ] **Authenticated production acceptance blocked**: no authorized owner production session/storage state/credentials in this environment. Minimum unavoidable owner action: sign in to production as owner and provide an authenticated browser session/storage state securely so agent can verify dashboard/inventory/sync UI and run read-only live canaries; no secrets in chat.
- [ ] Live analytics canaries (LinkedIn Company Pages, Pinterest, Bluesky, Telegram, Tumblr, plus scope-approved LinkedIn Personal/Threads/Instagram/YouTube/TikTok) blocked on owner session + actual authorized accounts; no live requests/vs authoritative comparison performed, no publishing. Facebook stays paused; X paid stays disabled.
- [ ] Owner provider actions if expansion is wanted: approve/request missing scopes and reconnect affected accounts; confirm Pinterest Standard access; configure missing app credentials in Coolify if desired. No new mandatory env vars; optional tuning in `env.example`.


## POSTIFY-ANALYTICS-02 — Operationalization, performance, LinkedIn posts, Pinterest, brand management (2026-12-23)

- [x] Synced with master `78f89d5` (concurrent PR #109 `internal-history-resumable-offset` merged/deployed; no conflicts), preserved concurrent `lib/internal-history.ts` and reused it without edits.
- [x] Focused self-review fixes: strict internal brand allowlist/options isolation; top-content providerMetric aggregation; Pinterest/TikTok/Meta/Threads/LinkedIn post metric mapping corrections; inline follower/reach caveats; day-level comparison coverage including engagement-rate denominator.
- [x] Performance: Redis versioned short-TTL dashboard cache + memory L1 + stampede lock + sync/brand invalidation; lazy `/api/analytics/account-options`; server pagination for brands/freshness/top content; owner-scoped SQL subqueries; compact response. 200-brand/1,000-account/240k-row benchmark: direct cold all p50 2.66 s / filtered p50 147 ms; cache warm p50 1–2 ms (local HTTP API 22–25 ms); payload 112.3 KB; local browser load 1.33 s.
- [x] LinkedIn Company Page post-level analytics + historical posts via existing posts finder (`stopAtId` incremental, `startOffset`/`nextStart` backfill cursor) and batched lifetime specific-share/UGC statistics stored as content snapshots, separate from org daily aggregates; fixture tests.
- [x] Guarded Pinterest collector: canonical oldest board row collects token-account follower + daily analytics once; sibling board rows skipped with `pinterest_account_deduplicated`; historical Pin discovery across boards + bounded Pin analytics (impressions/saves/pin clicks/outbound clicks/video/followers); 403 warnings; capability matrix updated to implemented; no live requests made this session.
- [x] Lightweight analytics-only brand management API/UI (`/api/brands`, `/api/brands/[id]`, `/api/brands/assign`; `/analytics` card): ownership isolation, immutable keys, OpenClaw mapping locks, mapped-brand deletion block, cache invalidation; publishing destinations unchanged.
- [x] Verification: tsc, lint gate 28/29, full regression 317/317 (analytics subset 39/39), webpack production build, worker build, fresh-DB `prisma migrate deploy` (22 migrations incl. `20261222180000_analytics_foundation`, 7 analytics tables + nullable brandId; fresh DB dropped), Playwright E2E 320–1440 px with lazy options/pagers/brand CRUD/zero overflow/no console errors.
- [x] Release/deploy via PR #110 (`phase-analytics/analytics-02`) auto-merge/Release/Coolify: merged master `38e8be7bd9bee2297fc2a208cdf876fb8ec3ceee`; production health verified at 2026-12-23T07:54:30Z: commit `38e8be7`, fingerprint `917e746c…`, migration `20261222180000_analytics_foundation` applied, db/redis/queue/worker healthy, Cloudinary configured, queue 0 waiting/active/failed/delayed 2; unauthenticated `/analytics`/`/api/*` auth guards and internal API 401 verified.
- [ ] Authenticated production `/analytics` acceptance + live provider canaries (LinkedIn Company Pages, Bluesky, Telegram, Tumblr, Pinterest) remain blocked on an owner production session; no publishing canary was run; Facebook remains paused, X remains disabled/no paid calls.
- [ ] Owner actions: provider scope/approval activation if richer providers are wanted (LinkedIn `r_member_postAnalytics`; Instagram `instagram_manage_insights` + review; Threads `threads_manage_insights`; YouTube `yt-analytics.readonly` + API enablement; TikTok `user.info.stats`/`video.list`; Pinterest Standard access confirmation; X paid credits only with explicit approval). No new mandatory env vars for analytics.


## POSTIFY-ANALYTICS-01 — Social Intelligence and Analytics Foundation (2026-12-22)

- [x] Worktree/branch isolation: `feature/social-analytics` at `/var/lib/oc-dev-agents/worktrees/postify-social-analytics`, based on remote master `f61941b4` (after concurrent PRs #101–#103); existing workspace/processes untouched.
- [x] Existing analytics assessed: `/api/analytics` + `/analytics` only reported Postify publish volume, no provider metrics/snapshots/brand model.
- [x] Verified provider analytics matrix for all 12 requested providers from official docs; scopes, approvals, quotas/costs, retention and blockers recorded in `lib/analytics/providers.ts` and `docs/ANALYTICS_ARCHITECTURE.md`.
- [x] Additive Prisma schema + migration `20261222180000_analytics_foundation`: Brand grouping, account/content metric snapshots, daily aggregates, sync state/runs, canonical metric definitions; no existing column/OAuth change (SocialAccount gets optional nullable `brandId`).
- [x] Metric normalization rules enforced in code/tests: missing ≠ 0, reach/non-additive never summed as period total or deduped people, follower snapshots never summed as period totals, weighted engagement rate, comparisons blocked on mismatched period length/coverage, provider metric name preserved.
- [x] Free verified collectors implemented with fixtures/tests: LinkedIn Company Page (existing scopes), Bluesky public AppView, Telegram bot member count, Tumblr user-info/posts. LinkedIn Personal guarded (missing `r_member_postAnalytics`); Facebook paused; X paid not approved; Instagram/Threads/YouTube/TikTok missing scopes; Pinterest verified but dedupe deferred (board-vs-user account model).
- [x] Synchronization: separate `postify:analytics` Bull queue, incremental/backfill windows with retention clamps, cursor pagination, rate-limit/Retry-After errors, retries/backoff, idempotent upserts, sync receipts, fail-soft worker registration; publishing queue/flow unchanged.
- [x] Executive dashboard `/analytics` + `/api/analytics`: brand/platform/account drilldowns, UTC custom ranges, previous-period comparisons, KPI cards, charts, brand/platform tables, top content (Postify + historical), engagement/audience tiles, freshness/coverage + capability blockers, publishing section, fixture banner; responsive 320–1440 verified in browser.
- [x] Read-only internal API `GET /api/internal/analytics/overview` (service bearer + brand allowlist, fail-closed, no tokens). Manual sync API `POST /api/analytics/sync` (owner only, reviewer read-only, rate-limited).
- [x] Isolated fixture seeder `scripts/seed-analytics-fixtures.ts` (refuses production/remote DB; fixture credentials local-only).
- [x] Tests: tsc, ESLint warning gate (28/29), 303 Node tests, production webpack build, worker build, Playwright browser E2E (all widths, drilldowns, filters, no console/page errors), 200-brand/1,000-account benchmark.
- [ ] **Coordinated merge/deploy pending**: `feature/social-analytics` pushed (implementation `a8c43dd`) (PR: https://github.com/applabx/postify/pull/new/feature/social-analytics) but not merged to master/deployed; production remains `f61941b4` and migration is NOT applied in production while the concurrent social-account activation session is active (explicit instruction: no production DB changes during that work).
- [ ] Post-merge: coordinated PR/merge + graceful container migration (`prisma migrate deploy` runs at start), verify `/analytics`, `/api/analytics`, `/api/internal/analytics/overview` on production with an authorized session; no owner terminal commands needed.
- [ ] Provider approvals/reauth for richer analytics: LinkedIn `r_member_postAnalytics`; Meta `instagram_manage_insights` + App Review/Business Verification; Threads `threads_manage_insights`; YouTube `yt-analytics.readonly` + enable API; TikTok `user.info.stats` + `video.list`; Pinterest Standard access + board-account dedupe design; X paid credits owner approval (collector intentionally disabled); Facebook stays paused.
- [ ] Roadmap next: per-post LinkedIn Page collector/live canaries, provider adapters for scope-gated providers, GA4/UTM connector, CSV/Excel/PDF exports, recommendation rules (FREE_ONLY), cache/rollup optimization for all-brands >200.

## Production UX/UI remediation (2026-12-12)

- [x] Responsive app shell (248/232/76px + mobile drawer), SVG navigation, unclipped labels/profile/sign-out.
- [x] Compact Accounts redesign with header health summary, neutral setup states, expandable setup/capability details, correct provider-vs-Postify limits.
- [x] App-wide spacing/overflow fixes: analytics grid, aligned pages, SVG icons, composer/save/schedule icons.
- [x] Responsive browser acceptance at 1440/1280/1024/768/430/390/375/320; no overflow.
- [ ] Authenticated production UI acceptance remains pending an owner session (not a code blocker).

## Cloudinary activation (2026-12-11)

- [x] Corrected secret authenticated; real Admin API `usage` returns 200.
- [x] Real PNG and MP4 uploaded through `storeMediaUpload`, delivery URLs fetched, assets deleted.
- [x] Verified account plan/limits: Free; 10 MiB image / 100 MiB video, compatible with Postify's 8 MiB / 90 MiB caps.
- [x] One-shot self-test disabled after completion.
- [ ] Authenticated production UI check for visual preview/playback, composer removal/replacement, and desktop/mobile uploads (requires an owner session; not a credential request).

## Operational readiness (2026-12-08)

- [x] Verify production revision/fingerprint/health and dependency components.
- [x] Inventory production configuration (names only): only LinkedIn provider keys are present; Cloudinary and most provider credentials are missing.
- [x] Accounts onboarding: configuration-required states, missing env names, disabled connect, media-upload banner.
- [x] Composer: disable media upload with a clear banner when Cloudinary is absent.
- [x] Threads character counting corrected (500 characters; emoji charged UTF-8 bytes; accented/CJK count one).
- [x] Instagram Reels automatic continuation after processing timeout, with write-ahead duplicate-publish protection.
- [x] History badges for failed-processing Instagram/Bluesky targets; health `statusRefresh` receipt.
- [ ] Owner: add `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` in Coolify, then verify real image/video uploads.
- [ ] Owner: add missing provider credentials / approvals (Meta, Threads, X, Pinterest, Tumblr, Google/YouTube, TikTok) as needed.
- [ ] Owner: run Connection Health in production and approve one real publication per text-only destination (LinkedIn, Bluesky, Telegram, WordPress) with exact content.

## Bluesky native video (2026-12-08)

- [x] Official video service: PDS/video service auth, `uploadVideo`, bounded `getJobStatus` BlobRef polling, `app.bsky.embed.video` with alt + aspect ratio, canonical post URI/link.
- [x] Eligibility + limits: verified-email check, `getUploadLimits` (`canUpload`, daily videos/bytes) before upload, MP4/10-minute/90-MiB validation, one video with no images.
- [x] Durable job/blob state, processing-failure cleanup, timeout continuation through the status refresh without re-upload, write-ahead duplicate-publication guard, multiple Bluesky accounts, per-account alt text.
- [x] Composer video panel/preview/removal, text/image regression, scheduled worker publishing, History "View Bluesky Post", Connection Health video eligibility, fixture API + 9 browser checks.
- [ ] Owner-approved live canary with a verified-email Bluesky account; confirm the real video service responses (nothing has been published to Bluesky).
- [ ] Optional WebVTT captions remain unimplemented (no caption source/timing editor in Postify).

## Threads publishing (2026-12-08)

- [x] Official Threads OAuth (`threads_basic`, `threads_content_publish`): authorize -> short-lived code exchange -> 60-day long-lived token, refresh endpoint wired into the daily/JIT refresh path, multiple accounts per user.
- [x] Text/links, single image, single video, and 2–20 item mixed carousels through media containers; text 500 UTF-8 bytes, JPEG/PNG ≤8 MiB, MP4/MOV ≤5 min (90 MiB Postify cap), reply control + topic tag.
- [x] Container ids persisted before processing; bounded status polling; processing timeouts continue through the read-only status refresh; publish id + provider permalink stored; write-ahead flag prevents any duplicate publication after a crash/network failure.
- [x] Composer Threads panel only when a Threads account is selected; History "View Threads Post" link only from the provider permalink; accurate processing/failed states.
- [x] Tests (8 Threads + multi-destination video + full suite), tsc, lint, webpack build, and desktop+mobile Chromium acceptance (9 checks) against a Threads fixture.
- [ ] Owner: create/authorize a Threads app and request Advanced Access for `threads_content_publish`; then run one approved live canary (nothing has been sent to Threads).
- [ ] Verify the first live container/publish shape (JSON bodies, comma-separated `children`) against the real API before enabling for operators.

Prioritised. Each item = one small OC-Dev task with tests (mock platform APIs). Detail and file:line refs: `QA/Phase-14-VPS-Migration-and-Recovery-Audit.md`.

## Launch remediation acceptance (2026-12-04)

- [x] Integrate the media, publishing, scheduling, capability, account and composer remediation on top of dispatch-gate release `98f8381`.
- [x] Rehearse existing migrations and legacy delayed jobs on isolated PostgreSQL and Redis.
- [x] Verify PR #51 production SHA, source fingerprint, manifest and actual worker recovery.
- [ ] Verify the follow-up SHA, logical schema version, source fingerprint, manifest and worker recovery on production.
- [ ] Verify production provider permissions with an authorized account session, then obtain explicit authorization for each real publishing canary.

## Owner actions (blocking)

- [ ] Merge PR `recovery/phase-0-1` → master, then verify `/api/health.commit`
- [ ] OC-Dev UI: Postify → Pull + Approve setup (after merge)
- [ ] Create Coolify API token (read+deploy) → GitHub secret `COOLIFY_API_KEY` only — unblocks digest pin, worker, Redis AOF
- [ ] Rotate LinkedIn client secret; confirm Community Management API status for the production app
- [ ] Platform approvals: Meta App Review, X paid tier, Pinterest Standard, Tumblr keys

## P0 — security first

- [ ] Production hardening via Coolify (runbook `QA/Phase-13-Operator-Cutover-Guide.md`): Redis AOF, worker container, digest pin — needs a write-scoped token or one owner UI session; until then the Release smoke gate stays red
- [x] `/api/oauth/pending`: return ids/names only; bind temp-store entries to `userId` (Phase 2A)
- [x] Login rate-limit uses real client IP (lockout DoS); rate-limit forgot-password/register (Phase 2A)
- [x] Release workflow: require CI success before `deploy-coolify` (Phase 2A `ci-gate`)
- [x] Stop logging axios errors that contain tokens (meta save, upload, cron); cron secret via header + timing-safe compare (Phase 2A)
- [ ] **Owner:** locate the token-refresh caller (Coolify → postify-v2 → Scheduled Tasks), switch it to `Authorization: Bearer $CRON_SECRET`, then remove `CRON_ALLOW_LEGACY_QUERY=true` and redeploy
- [x] Required checks (`build`, `build-scan`, strict sync) active on master
- [x] `COOLIFY_API_KEY` verified working (read + deploy) via workflow 46847585564
- [x] Autonomous auto-merge pipeline implemented; one end-to-end acceptance run succeeded (merge `beec628`)
- [x] Owner enabled Actions PR creation; PRs #27/#28 auto-created and merged
- [x] Fingerprint mismatch resolved (Dockerfile excluded: Coolify rewrites the recipe); live == master, smoke passes
- [ ] **Owner:** disable Coolify GitHub App auto-deploy once the gated Release deploy is proven
- [ ] Stale-code fingerprint guard: merge `phase-2b/linkedin-publishing` (contains `phase-2a2/build-fingerprint`)
- [x] Phase 2B: LinkedIn personal-profile publishing (text + image, retries, expiry, ambiguous outcomes)
- [x] LinkedIn retry safety (429-only retry, ambiguous 5xx/timeout marked for manual verification)
- [x] In-app daily token refresh via Bull (no external cron needed)
- [ ] Phase 2B follow-up: organization-page publishing once LinkedIn Community Management API is approved
- [x] Phase 2C code+tests: FB page text/photo, IG container→publish, provider errors, scopes fixed
- [x] Phase 2D: uncertain-outcome state, token-refresh lock + reconnect on invalid grants, capability matrix
- [x] Phase 2D gaps: Threads OAuth flow (2026-12-08). Remaining: X media upload, Instagram live validation.
- [x] Phase 2E: timezone-correct scheduling, calendar view + range API, guarded retry endpoint, Zernio benchmark
- [x] Phase 2F.1: per-destination overrides, drafts (create/edit/delete), autosave+recovery, duplicate, mobile drawer navigation
- [ ] Phase 2F.1 remainder: templates, first-comment scheduling, per-platform media selection, draft deletion
- [x] 2F.1-R pipeline recovery verified (PR #33 auto-merged, master 48b6fb1 deployed, smoke PASS)
- [x] Phase 2F.2 inc.1: accurate calendar counts (summary API, 20k explicit cap), on-demand day details, draft deletion, optimistic draft locking, per-user autosave
- [x] Phase 2F.2 inc.2a: drag-and-drop + accessible reschedule, cancel from calendar, paginated day details
- [x] Phase 2F.2 inc.2b (foundation): DST-safe next-available-slot queue engine + 5 tests
- [ ] Phase 2F.2 inc.2c: queue schema/API/UI (assign, ordering, pause, reservation), DB-side aggregation, week/day/list views, timezone prefs, CSV bulk import, templates, media selection, first comment
- [ ] Phase 2F.3: media library (upload progress, metadata, MIME/signature validation, lifecycle), X media, FB/LinkedIn multi-image+video, IG Reels verification
- [ ] Phase 2F.4: TikTok Content Posting API, YouTube resumable upload + channel OAuth (BlogReel synergy)
- [ ] Phase 2C live validation once Meta App Review grants pages/Instagram permissions
- [ ] Set `METRICS_TOKEN` (or `METRICS_ALLOW_IPS`) in Coolify before the metrics endpoint is scraped
- [x] Pre-merge container build + Trivy scan workflow (Phase 2A.1)
- [x] Digest gate: `DEPLOY_MODE=source|digest` + build-time SHA stale guard (Phase 2A.1)

## P0 — publishing works on main platforms

- [ ] LinkedIn: publish as member (`urn:li:person:{sub}`, `w_member_social`) via `POST /rest/posts` + current `LinkedIn-Version`; text + image (`lib/oauth/linkedin.ts`, `lib/publisher.ts:160`)
- [ ] Meta connect: drop Groups + Threads scopes and the `/me/groups` fetch; pages-only; pin current Graph version (`lib/oauth/meta.ts`, `app/api/oauth/meta/callback/route.ts`)

## P1

- [ ] Just-in-time token refresh in `publishToTarget` when `tokenExpiry` < 5 min (X, Bluesky); set Meta `tokenExpiry`
- [ ] `finalizePostStatus(postId)` from DB target counts; call on every publisher/reconciler/failed path; include overdue SCHEDULED in reconciliation
- [ ] Skip inactive (disconnected) accounts in publisher; clear tokens on disconnect
- [ ] X: implement media upload (v2) or reject posts with media; Instagram: poll container status, use `REELS`
- [ ] Timezone helper `lib/time.ts` (APP_TZ) for compose/queue/history; fix analytics `AT TIME ZONE`
- [ ] **Phase 2F** — mobile layout (collapsible sidebar, single-column compose < 768 px); Phase 2A.1 could not measure mobile viewports on the VPS (no Chromium system libs, no viewport emulation in the in-app browser)
- [ ] Tumblr: fix OAuth1 signing (keep request-token secret)

## P2

- [ ] API routes return 401 JSON (not 307) when unauthenticated (`middleware.ts`)
- [ ] Publish Now via queue (202) to avoid proxy-timeout duplicates; cancel uses conditional status update
- [ ] Retry 429/5xx with backoff; keep target PUBLISHING ("verify") if finalize DB write fails
- [ ] Rate-limit forgot-password/register; cron secret via header + timing-safe compare; stop logging axios errors with tokens
- [ ] Protect `/api/metrics`; add HSTS; tighten CSP
- [x] Upload: check Content-Length before buffering (image + video caps, `lib/upload-limits.ts`)
- [ ] Upload: stream large videos to Cloudinary instead of buffering up to 90 MiB in the web process
- [ ] Production `postify_redis_up 0` while health says healthy — investigate metric
- [ ] CI: run `build:worker`; dependabot action bumps

## Facebook video (2026-12-05)

- [x] Shared video upload (MP4/QuickTime), canonical managed-video URLs, Cloudinary `resource_type: video`
- [x] Composer video preview/removal/replacement + per-platform media compatibility feedback
- [x] Facebook Page native video (`/{pageId}/videos`, `file_url` + `description`) with single-video validation
- [ ] Verify one real Cloudinary video upload against the production account, then one authorized Facebook video publish
- [ ] Facebook Reels (separate endpoint/unlock) — out of scope for now
- [ ] Other platform video (YouTube, TikTok, Instagram, LinkedIn) can reuse `lib/cloudinary-upload.ts` + managed-video validation

## Telegram (2026-12-05)

- [x] Bot-token + channel connection with token/channel/posting-right verification and upsert reconnection
- [x] Text, link, photo, multi-photo album and native video publishing; immediate and scheduled
- [x] Caption (1024), text (4096), album (10) and URL-fetch media limits (5 MB photo / 20 MB video)
- [x] Connection health, provider message ids, public-channel t.me links (private channels show the id only)
- [ ] Verify one real bot token + channel publish on production (owner action)
- [ ] Optional: stream media to Telegram (multipart) to lift the 5/20 MB URL limits

## WordPress (2026-12-05)

- [x] Application Password connection with site/identity/`publish_posts` verification, multiple sites, reconnection
- [x] Articles: title, long-form content (Markdown-lite/HTML), excerpt, slug, featured image, existing categories/tags, draft/publish
- [x] Immediate + scheduled publishing, provider id and canonical URL in History, draft never shown as public
- [x] Composer article fields only for WordPress; social caption and article content stay separate; per-site overrides
- [x] Connection health and actionable provider/permission errors
- [ ] Verify one real site + Application Password on production (owner action)
- [ ] Optional: verify featured-image delivery against a real Cloudinary account/site

## YouTube (2026-12-06)

- [x] Google OAuth, channel identity, multiple channels, reconnect, token refresh, health
- [x] Resumable uploads with 308/network resume and persisted session state
- [x] Metadata: title/description/tags/category/privacy/made-for-kids/synthetic, thumbnail, playlist
- [x] Bounded processing states (processing vs private/unlisted/public), quota/permission errors
- [x] Composer per-channel fields, mixed video destination, scheduling, History links
- [ ] Owner: create the Google project, enable YouTube Data API v3, add callback URI + credentials, decide OAuth verification/API audit for public uploads
- [ ] Optional: real end-to-end upload with an authorized channel (not run here; no paid quota used)

## Instagram Reels (2026-12-07)

- [x] Reels container -> bounded processing poll -> publish, with persisted container ids
- [x] share_to_feed, JPEG cover, caption, duration/aspect/format/size validation
- [x] Processing timeout retry that reuses the container; duplicate-publication guard
- [x] Image and image-carousel regression preserved
- [x] Slow status-refresh job for YouTube processing and Instagram containers (read-only)
- [ ] Owner: confirm Instagram professional account + Page link, instagram_content_publish, and Meta App Review before real Reels
- [ ] Optional: real Reels publish with an authorized account (not run here)

## Facebook Reels (2026-12-07)

- [x] Reels start -> resumable binary upload (bytes_transfered resume) -> finish -> bounded status
- [x] Persisted session/video ids, processing vs published, duplicate-finish guard
- [x] 9:16 / 540×960 / 3–90 s validation; per-Page Video vs Reel selector; View Reel links
- [x] Background status refresh finalizes processing Facebook Reels (read-only)
- [x] FB text/image/native video + multi-destination video regression
- [ ] Owner: confirm Page eligibility, pages_manage_posts/read_engagement, App Review; publish a real test Reel
- [ ] Optional: expose Reel thumb/audio settings if Meta adds them to the finish phase

## TikTok (2026-12-07)

- [x] Login Kit OAuth, creator identity, scopes, multiple accounts, refresh, health
- [x] Direct Post (video.publish) + Upload/inbox (video.upload) with consent and creator options
- [x] Chunked FILE_UPLOAD with resume, bounded status polling, publish id persistence, duplicate guards
- [x] Processing/inbox/published/failed states, read-only status refresh, View TikTok only with a real post id
- [x] Composer per-account delivery/privacy/interaction/cover/brand/AIGC settings; five-destination video
- [ ] Owner: create TikTok app, add Login Kit + Content Posting products, request video.upload/video.publish, pass TikTok audit for public Direct Post, add TIKTOK_CLIENT_KEY/SECRET and callback URI
- [ ] Optional: real Direct Post/inbox verification with an authorized creator (not run here)

## LinkedIn native video (2026-12-07)

- [x] Videos API init -> multipart upload (ETag parts) -> finalize -> status -> Posts API with video URN/title
- [x] Persisted upload state, part retry/continuation, processing timeout auto-retry via status refresh
- [x] Composer video title and validation; six-destination video distribution; text/image/link regression
- [x] History publication links and auto-retry badge
- [ ] Owner: reconnect a LinkedIn member if needed (w_member_social); publish one real MP4 test video
- [ ] Optional: thumbnails/captions upload if LinkedIn adds practical support

## P3 / features

- [ ] Drafts, edit/reschedule, retry failed targets, content calendar
- [ ] Schema: PostTarget→SocialAccount RESTRICT blocks user deletion; add indexes `Post(status,scheduledAt)`, `PostTarget(socialAccountId)` (needs approval)
- [ ] OAuth start routes: fail clearly when client id is unset
- [ ] Accessibility: buttons instead of clickable divs, labels, aria-current
- [ ] Remove dead weight: ecosystem.config.js, QA/*.mjs, root report .md files
