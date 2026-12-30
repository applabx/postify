# POSTIFY-ANALYTICS-10 — Final Production Certification

Certification window: **2026-12-30 (UTC)**. All times below are UTC unless marked ICT (Asia/Ho_Chi_Minh = UTC+7).

Evidence labels used throughout:

| Label | Meaning |
|---|---|
| **Implemented** | Code exists in the repository and is part of the release source. |
| **Fixture-tested** | Exercised by automated tests or local fixtures (including DB-backed integration tests). |
| **Deployed** | Served by the production revision verified via `/api/health`. |
| **Live-verified** | Observed directly on production through the authorized owner session or production APIs during this certification. |

Scope and safeguards: FREE_ONLY, $0 incremental cost, no new infrastructure/dependencies/paid APIs, no real social publishing or scheduling, no unauthorized notifications, no production data mutation, no destructive production testing, no credential extraction, no new OpenClaw agents, and preservation of brand mappings/OpenClaw locks, GA4 permission-blocked state, Facebook paused policy, and X paid-disabled policy.

---

## 1. Actual production revision

- **Certification baseline (live-verified 2026-12-30T07:14:37Z)**: production `/api/health` `status: ok`; `commit: ea6947d724570e4d1c1ecf217287081f1845a61e` (ANALYTICS-09 docs merge); application implementation `b73ae05572ca55f562bc8a19a67c1fa466470cf1`; `buildFingerprint: fde2a9b92ee74e7e61ff5858b8ec5d2519c94f0ee5c21b81945f098e7336693a` (368 files, `stale: false`); latest migration `20261230090000_intelligence_engine`; components `db`/`redis`/`queue` healthy and `worker` running; `scheduleRecovery.completedAt 2026-12-30T07:14:22.986Z`; `statusRefresh.completedAt 2026-12-30T07:10:00.095Z`; media Cloudinary configured; provider API versions LinkedIn `202611`, Meta `v23.0`; publishing queue waiting 0 / active 0 / completed 20 / failed 0 / delayed 2; `publish24h` 0 published / 0 failed.
- **Material defect fixed in ANALYTICS-10**: monthly report metadata declared a full previous calendar month (`period.previous` 30 days, e.g. Nov 1–30) while the dashboard metrics already compared the equal-length 29-day preceding window (Nov 2–30). This made API/email period labels inconsistent with the actual compared days. `resolveReportPeriod('monthly')` now computes an equal-length preceding UTC window for all month lengths/leap-year boundaries, and report period tests assert the corrected ranges. **Implemented + fixture-tested; deployed with the ANALYTICS-10 release (see §18 post-deploy record).**
- The deployed ANALYTICS-10 release commit, fingerprint and migration re-verification are recorded in §18 and the post-deploy addendum at the end of this document.

## 2. Actual brand and account inventory

**Live-verified** via authenticated production APIs; no brands/accounts were created, renamed or inferred from names.

- Connected social accounts: **35** — LinkedIn 25, Facebook 2, Instagram 1, Threads 2, Bluesky 2, Tumblr 1, Telegram 2.
- Registered inventory records: **46** (35 connected + 11 unconnected); connected accounts without an inventory record: **0**.
- Effective brands: **10 OpenClaw-mapped/persisted brands + Unclassified** (3 accounts). Persisted `Brand` rows: **10** (all `isActive: true`, `openclawBrand: true`). Persisted `accountCount` is only AppLabx 3 and 0 for the others because most mappings remain authoritative through the OpenClaw allowlist, not fictional reassignment; effective mappings resolve 32 classified accounts + 3 Unclassified.

| Brand (persisted ID) | Connected accounts | Inventory records incl. unconnected |
|---|---:|---:|
| 9cv9 (`cmy3luugo00019uzmkotuczf0`) | 18 | 21 |
| AppLabx (`cmy3luuhp00039uzmgo4itk34`) | 4 | 12 |
| Jobsrefer (`cmy3luui500099uzmueq3v98j`) | 3 | 3 |
| Ao Dai Store (`cmy3luuj7000h9uzm1vhoklyb`) | 1 | 1 |
| Gil's Product Studio (`cmy3luuio000b9uzm523s44bb`) | 1 | 1 |
| Invest Vietnam (`cmy3luuhu00059uzmi0drszo3`) | 1 | 1 |
| Nghe Dev (`cmy3luuj0000f9uzmey3wqcnz`) | 1 | 1 |
| Postify (`cmy3luujd000j9uzmuczlkeim`) | 1 | 1 |
| Sunny & AnhAnh (`cmy3luuit000d9uzmvrhbjmpf`) | 1 | 1 |
| UrbanCV (`cmy3luuhz00079uzm8ybebt91`) | 1 | 1 |
| Unclassified (not a business brand) | 3 | 3 |
| **Total** | **35** | **46** |

- Portfolio entry status breakdown (46 inventory records): `analytics_active` 26, `partial_coverage` 3, `requires_permissions` 4, `policy_paused` 2, `awaiting_connection` 11; stale 0, failed 0, unsupported 0. Connected-account analytics: **29 analytics-active** (including 3 partial metric coverage), **4 requires permissions**, **2 Facebook policy-paused**, **0 stale/error**.
- Effective connected counts by brand preserve all existing OpenClaw locks (9cv9 18, AppLabx 4, Jobsrefer 3, seven other brands 1 each, Unclassified 3). No fictional accounts/brands were created.

## 3. Genuine analytics coverage

**Live-verified** production coverage and freshness:

- Account freshness: 35 total, **29 available**, **6 blocked**, 0 never-synced, 0 stale, 0 error; 29 with data; last success `2026-12-30T06:00:20.219Z`. Blockers: `missing_scope:threads_manage_insights` 2, `missing_scope:r_member_postAnalytics` 1, `missing_scope:instagram_manage_insights` 1, `facebook_integration_paused` 1, `account_inactive` 1.
- Historical content inventory: **42,961** records — 4,856 with metrics (**11.3%**) and 38,105 without; origin `postifyCount 17`, `historicalCount 42,944`; earliest `2018-06-25T07:46:52.410Z`, latest `2026-12-30T04:59:57.669Z`.
- Recent 30-day bounded intelligence content window: **2,000** items (`2026-11-25T19:16:39.373Z`–`2026-12-30T04:59:57.669Z`), 1,599 with metrics / 401 without (**80.0%** coverage). This is the bounded window used by the live intelligence snapshot, not the full historical table.
- Date-scoped Content workspace `2026-12-01`–`2026-12-30`: **1,573** items in scope, 1,420 with provider metrics (**90.3%**), 153 missing; origin 17 Postify / 1,556 native historical & provider.
- Publishing summary: 22 total posts; 21 published in the 30-day period; 0 scheduled now; 21 successful targets / 1 failed target across 22 destinations (95% success). Publishing activity is Postify-only and kept separate from provider lifetime content metrics.
- Metric rules preserved: missing metrics remain `null`/absent (never zero); combined followers are snapshot sums across accounts (not deduplicated people); reach period totals are non-additive and remain null; lifetime content metrics are not mixed with daily org flows; incompatible engagement denominators are withheld.

## 4. Genuine production intelligence results

**Live-verified** deterministic production snapshot `GET /api/analytics/intelligence?from=2026-12-01&to=2026-12-30` (portfolio, `dataOrigin: production`; generated `2026-12-30T06:59:10Z`, refreshed `07:00:03Z`), plus representative live brand-specific snapshots.

### Portfolio snapshot

- Total opportunities: **29** — `GROWTH_ACTION` **8**, `ANOMALY_REVIEW` **1**, `COVERAGE_ACTION` **20**; no `REPURPOSE_HIGH_PERFORMER`/topic/timing/distribution opportunities in this snapshot because 0 repurposing candidates were eligible.
- Priority distribution: critical **9**, high **4**, medium **16** (13 high/critical). All 29 are `NEW`; `suppressedOpportunityCount: 0`; `insufficientEvidenceCount: 0`; review history and outcomes are empty because no production review mutations were performed.
- Coverage scope: 35 accounts total, 29 available, 6 blocked, 0 stale/error, 6 never-synced; content window 2,000 items / 1,599 with metrics (80%); GA4 `included: false` with permission-blocked reason; scope 11 brand buckets / 7 platforms.
- Opportunity distribution: by brand bucket 9cv9 4, AppLabx 4, Jobsrefer 3, Unclassified 10 (brandName null presentation gap documented in §19), Invest Vietnam 2, Postify 1, Sunny & AnhAnh 1, Nghe Dev 1, UrbanCV 1, Ao Dai Store 1, Gil's Product Studio 1; by platform LINKEDIN 20, FACEBOOK 2, THREADS 2, INSTAGRAM 1, BLUESKY 1, TELEGRAM 1, null 2.
- **Growth intelligence**: 155 observations (account 107, brand 44, portfolio 4; IMPRESSIONS 36, ENGAGEMENTS 36, LINK_CLICKS 36, PUBLISHING_ACTIVITY 47; decline 34, increase 33, flat 88); 35 account signals (healthy 15, underutilized 14, permission_blocked 6); combined followers 178,949 across 29/35 accounts (summed, not deduplicated).
- **Topic intelligence**: 100 deterministic cohorts (`topics-v1`), 0 underrepresented, 2 brands with categories. 9cv9 leading cohorts: technology/data 1,589, marketing/growth 1,142, finance/investment 1,057, leadership/workplace 578, education/insights 390; AppLabx leading: marketing/growth 288, technology/data 203, education/insights 185, product/service 139, #topseoagencies2027 41. These are internal topic cohorts, explicitly not external search demand/market research.
- **Publishing-time and format cohorts (descriptive UTC associations only, not causal/optimal-time claims)**: min sample 5, min coverage 60%.
  - Day of week: 7/7 eligible (Sunday n=340 avg 0.1846, Monday 201/0.1709, Tuesday 394/0.1657, Wednesday 148/0.1714, Thursday 245/0.1751, Friday 203/0.1421, Saturday 42/0.3030; medians 0).
  - Time of day: 5/6 eligible (00–03 UTC n=0 ineligible; 04–07 n=122 avg 0.3365; 08–11 n=285 avg 0.1753; 12–15 n=323 avg 0.1767; 16–19 n=821 avg 0.1454; 20–23 n=22 avg 0.2273; medians 0).
  - Formats: 3/4 eligible (text n=708 avg 0.1197; image n=661 avg 0.2220; link n=203 avg 0.1921; Unknown n=1 ineligible).
  - Platforms: 2 eligible (LINKEDIN n=1,228; BLUESKY n=342); TELEGRAM n=2 and TUMBLR n=1 ineligible. Brands: 9cv9 n=1,326 and AppLabx n=247 eligible; accounts 8/17 eligible. Publishing frequency: 1,573 items with publishedAt, average 367.03/week over 4.29 weeks observed (`truncated: true`).
- **Repurposing**: 80 candidates, 79 with metrics, 50 duplicate groups, **0 eligible**; 80/80 failed cooldown eligibility; ineligible reasons not_high_performer 79 and missing_metrics 1; cross-platform gap distribution 3 gaps ×51 / 5 gaps ×29; time-sensitive flagged candidate present; portfolio brand names 9cv9 ×29, AppLabx ×51. See §6.
- **Anomaly review**: 7 active — 6 `coverage_gap` (9cv9 Vietnam FACEBOOK, Gilbert Neo LINKEDIN, 9cv9 THREADS, 9cv9 Singapore FACEBOOK, 9cv9 INSTAGRAM, AppLabx THREADS; confidence 0.9) and 1 `impression_anomaly` (9cv9 UAE LINKEDIN spike: observed 39.57 vs robust median baseline 5, +691.4%, baseline `2026-11-25..2026-12-22`, recent `2026-12-23..12-29`, 28 baseline samples, method median_mad threshold 3.5); 0 suppressed. Thresholds: robustZ 3.5, relativeChange 0.5, minBaselineSamples 10, minAbsoluteValue 10; descriptive only; stale/incomplete data suppresses anomaly classification.
- **Scoring transparency**: weights engagement 0.30, relevance 0.25, freshness 0.15, distribution 0.15, confidence 0.15 (5 components assessed); caveats state these are proposed defaults, not predictive coefficients, and scores are not probabilities or forecasts.
- **AI status**: `disabled_deterministic_fallback`; provider/model null; `freeOnly: true`; `deterministicAuthoritative: true`; `used: false`; `cached: false`; tokens 0/0/0; `estimatedCostUsd: 0`; fallback reason `ai_not_enabled`. No inference calls were made.

### Representative brand-specific snapshots (live-verified, HTTP 200, deterministic AI disabled, $0)

| Brand | Accounts | Content / metrics coverage | Opportunities | Growth / topics / repurposing / anomalies |
|---|---|---|---|---|
| 9cv9 | 18 (15 available, 3 blocked) | 2,000 / 1,334 (66.7%) | 12 (GROWTH 8, ANOMALY 1, COVERAGE 3; critical 8, high 4) | 62 growth obs; 100 topics; 80 repurposing candidates all 9cv9, 0 eligible; 4 anomalies |
| Jobsrefer | 3 (3 available) | 1,197 / 75 (6.3%) | 5 (GROWTH 2, COVERAGE 3; critical 1, high 1, medium 3) | 20 growth obs / 3 signals; 56 topics all Jobsrefer; 0 anomalies; 80 repurposing candidates all Jobsrefer, 0 eligible |
| Ao Dai Store | 1 | 0 / 0 | 1 COVERAGE medium | 12 growth obs / 1 signal; 0 topics/anomalies/repurposing |
| AppLabx | 4 (3 available, 1 blocked) | 2,000 / 603 (30.2%) | 4 COVERAGE (1 high Threads permission blocker + 3 medium underutilized) | 15 growth obs / 4 signals; 100 topics; 80 repurposing candidates all AppLabx, 0 eligible; 1 anomaly coverage_gap THREADS |
| Invest Vietnam | 1 | 205 / 131 (63.9%) | 3 (GROWTH 2 critical, COVERAGE 1 medium) | 12 growth obs / 1 signal; 36 topics; 0 anomalies |

All brand IDs resolved correctly; no cross-brand data leakage observed.

## 5. Representative validated recommendations

**Live-verified** sample from the production portfolio snapshot. Recommendations are deterministic, evidence-based advisory actions; none publishes or schedules content.

| # | Type / priority | Score | Confidence | Brand / account | Evidence | Recommended action / expiry |
|---|---|---|---:|---|---|---|---|
| 1 | GROWTH_ACTION critical | 0.857 | 0.95 | 9cv9 / `9cv9 Indonesia` (LINKEDIN) | Link clicks 5 vs previous 31 (−26, −83.9%); current `2026-12-01..2026-12-30`, previous `2026-11-01..2026-11-30` UTC | Manual review only; no automatic publishing. Review `2027-01-06T06:59:10Z`, expires `2027-01-13T06:59:10Z` |
| 2 | GROWTH_ACTION critical | 0.857 | — | 9cv9 / `9cv9 \| Vietnam Number One Career Platform` | Link clicks 23 → 3 (−87.0%) | Manual review; evidence hash/period/freshness recorded |
| 3 | GROWTH_ACTION critical | 0.857 | — | 9cv9 / `9cv9 Tech Hiring and Offshoring` | Impressions 9,133 → 1,611 (−82.4%) | Manual review; descriptive only |
| 4 | GROWTH_ACTION critical | 0.857 | — | 9cv9 | Link clicks 56 → 13 (−76.8%) | Manual review; descriptive only |
| 5 | GROWTH_ACTION critical | 0.857 | — | Invest Vietnam | Impressions 390 → 36 (−90.8%) | Manual review; descriptive only |
| 6 | ANOMALY_REVIEW critical | 0.835 | 0.90 | 9cv9 / `9cv9 UAE` (LINKEDIN) | Impression spike observed 39.57 vs robust median baseline 5 (+691.4%); baseline 28 samples `2026-11-25..2026-12-22`, recent `2026-12-23..2026-12-29`; median/MAD threshold 3.5 | Manual review; anomaly classification suppressed automatically when data stale/incomplete |
| 7 | COVERAGE_ACTION high | 0.682 | 0.85 | AppLabx / THREADS | Missing scope `threads_manage_insights`; recovery action is permission/reconnect, not publishing | Manual owner permission action; coverage underutilized accounts medium (0.61, confidence 0.62) also present |

Validation checks:
- Supporting identity/metrics/evidence: each sampled opportunity carries `supportingMetrics`, `evidencePeriod`, `limitations`, `expiresAt`, `reviewDate`, `evidenceHash`, `brandId`/account/platform scope; #1 score components sum to 0.857: engagement 1×0.30 + relevance 0.7×0.25 + freshness 1×0.15 + distribution 0.6×0.15 + confidence 0.95×0.15.
- Brand/account relevance: all sampled rows resolve to the owning brand/account; no sibling brand data; `brandName`/`brandKey` are null for some GROWTH_ACTION/ANOMALY_REVIEW objects (presentation gap, IDs correct, no leakage).
- No sampled recommendation was misleading, duplicated, stale or unsupported; no opportunity was suppressed in this snapshot (`suppressedOpportunityCount: 0`) and none failed the sufficient-evidence gate (`insufficientEvidenceCount: 0`). No causal impact or predicted uplift is claimed.

## 6. Historical repurposing acceptance

**Live-verified** production repurposing payload and **fixture-tested** deterministic safeguards:

- Configuration: cooldown 90 days, minimum evergreen age 90 days, high-performer multiplier 1.5.
- Result: 80 candidates; 79 have metrics; 50 duplicate groups; **0 eligible**. All 80 fail the 90-day redistribution cooldown; ineligibility reasons are `not_high_performer` 79 and `missing_metrics` 1. Cross-platform gaps: 51 candidates show 3 gaps, 29 show 5 gaps. A time-sensitive flagged candidate is present and flagged candidates can be excluded when expired.
- Duplicate/URL identity sample: duplicate group `lnkd.in/gyu97FaT` count 15, latest publication `2026-12-30T04:59:57.669Z`, raw URL `https://lnkd.in/gyu97FaT`. Canonical candidate sample `repurpose:cmy9q7btr0d5po5kof6zway7l` (brand 9cv9, account `9cv9 Indonesia` LinkedIn, provider content id `urn:li:share:7543903685102276609`, canonical URL `lnkd.in/gyu97FaT`, published `2026-12-30T04:59:57.669Z`) has 8 metric snapshots (COMMENTS 0, ENGAGEMENTS 0, ENGAGEMENT_RATE 0, IMPRESSIONS 10, LIKES 0, LINK_CLICKS 0, REACH 8, SHARES 0), `eligible: false`, reason `not_high_performer`.
- Safeguards verified: canonical URL identity strips UTM/tracking parameters, fragments and trailing slashes; duplicate groups preserve original raw URL while normalizing canonical identity; brand isolation is enforced in fixture DB tests; cooldown is measured from the latest observed publication; missing metrics never imply underperformance; expired time-sensitive content is excluded; recommendations cannot bypass existing internal publish approval or destination duplicate safeguards; no publishing/scheduling was performed.

## 7. Recommendation lifecycle acceptance

- **Implemented + deployed**: states `NEW`, `REVIEWED`, `ACCEPTED`, `REJECTED`, `DISMISSED`, `EXPIRED`, `COMPLETED`; append-only `IntelligenceReviewEvent` history; owner review API/UI; suppression of dismissed/completed unchanged evidence and resurfacing on material evidence-hash change; descriptive outcomes linked to subsequent content/post metrics with explicit non-causal wording.
- **Fixture-tested**: `tests/analytics-intelligence-service.test.ts` (isolated local PostgreSQL) covers all seven states. New assertions in ANALYTICS-10 verify `NEW → REVIEWED → REJECTED → COMPLETED`, `EXPIRED` via system refresh (`actorType: SYSTEM`), ordered append-only history, and that `Post`/`PostTarget` counts remain unchanged. `tests/analytics-intelligence-engine.test.ts` covers dismissal/resurface and no-publishing behavior.
- **Live-verified read-only**: production snapshot shows 29 NEW opportunities, no review history/outcomes (no production review mutations were performed, preserving production integrity). Review controls/evidence panel render live in the Intelligence workspace; live review latency was not measured because clicking would mutate production.
- **Result**: lifecycle contract accepted on isolated DB fixtures; live production actions intentionally not exercised.

## 8. Desktop and mobile UX acceptance

**Live-verified** authenticated production UX at viewport 729×764 CSS px (dpr 2, narrow desktop) across all seven workspaces: Overview, Brands, Content, Accounts & Inventory, Operations, Traffic & Conversions, Intelligence.

- Layout: no horizontal overflow on any workspace (`scrollWidth 725` = `clientWidth 725`); all seven nav tabs clickable with `aria-current=page` on the active tab; accessible-name audit found 0 unnamed interactive controls and 0 images missing alt; primary selects/search inputs have labels.
- Workflows exercised read-only: Overview platform/account filters (URL updates, account options reduced 35→26 for LinkedIn), Reset, Refresh (`Refreshing…` → `Cached view · 1s old`); Brands 10 brand cards, 12 brand options (incl. All), 8 platforms, 36 accounts, mapping search/bulk controls; Content search `hiring` → 48 items, sort, pagination Next/Reset, global 9cv9 → 1,326 items / 1,174 metrics / 54 pages, 7D range → 295/293, brand scope preserved on reset by design; Accounts & Inventory Requires-permissions filter → 4 rows, pagination, inline Edit form (not saved); Operations 20 rows, sync/backfill panel, provider activation panel, empty website state; Traffic permission-blocked GA4 state and local filters; Intelligence all tabs (Overview/Opportunities 29/Repurposing/Topics/Timing & format/Growth/Anomalies/Review history), evidence & review panel opens with note/action controls, not submitted.
- Missing-data/permission states verified: GA4 explicit owner-action state with 0/0 websites/data and `—` KPIs; account permission blockers; empty review history/outcomes; missing metrics shown `—`.
- Loading/error handling: initial load has a full-page error + Retry; loading indicators exist (`Loading analytics…`, `Refreshing…`, `Loading content…`, etc.). A simulated refresh failure with cached data sets the error state but displays no visible banner/toast (`if (error && !data)` only) — minor non-blocking UX gap documented in §19.
- Reports interfaces: **no dedicated Reports UI or CSV/PDF export exists**; reporting is delivered via owner API (`/api/analytics/reports`), internal read-only API, generated email and Telegram alert path. Documented as optional missing functionality, not expanded in this certification.
- **Mobile limitation**: production sends `X-Frame-Options: DENY` and CSP `frame-src 'none'`, blocking the prior same-origin iframe viewport technique; the available browser has no device emulation/resize and Lighthouse was unavailable. Responsive CSS was source-reviewed (`@media max-width: 700px/520px/900px`, table `overflow-x:auto`, workspace tab horizontal scroll). Actual physical-mobile/mobile-browser verification remains **unverified** and is not claimed as completed mobile acceptance. Sanitized screenshots: `/tmp/opencode/analytics10-screenshots/` (`overview-full.png`, `brands.jpg`, `accounts.jpg`, `operations.jpg`, `content.jpg`, `traffic.jpg`, `intelligence.jpg`).

## 9. Analytics and reporting reconciliation

- Cross-surface reconciliation verified live for Overview, Brand, Account, Content, daily/weekly/monthly reports, and Intelligence evidence using `2026-12-01`–`2026-12-29`/`30` and exact daily/weekly windows:
  - 30-day headline `2026-12-01..12-29` vs equal-length `2026-11-02..11-30`: followers 178,953 (29/35 coverage 83%, summed not deduped); impressions 16,435 vs 45,848 (−29,413/−64.2%); engagements 234 vs 519 (−285/−54.9%); link clicks 34 vs 162; profile views 260 vs 370; reach null/non-additive; publishing 0 in this window (publishing summary separately shows 21 in its 30-day period).
  - Daily report (`2026-12-29` vs `2026-12-28`): impressions 371 vs 535 (−30.7%), engagements 4 vs 7 (−42.9%), publishing 0; equal 1-day windows.
  - Weekly report (`2026-12-23..29` vs `2026-12-16..22`): impressions 3,986 vs 4,950 (−19.5%), engagements 48 vs 41 (+17.1%), publishing 20; equal 7-day windows.
  - Monthly report (`2026-12-01..29`; baseline metadata labeled Nov 1–30/30 days while metrics compared Nov 2–30/29 days): impressions 16,435 vs 45,848, engagements 234 vs 519, publishing 21, link clicks 34 vs 162, profile views 260 vs 370; after ANALYTICS-10 fix metadata and metrics both use the 29-day Nov 2–30 previous window (fixture-tested; deployment verified in §18). Missing metrics remain null; reach unavailable `non_additive`; coverage/caveats present.
  - Brand/account totals reconcile with the all-brand dashboard; Unclassified remains separate from business brands; Content scope includes origin split and metric coverage; Intelligence coverage/freshness matches account/content coverage and shows GA4 permission-blocked caveat.
- All three reports returned `ok: true`, `dataOrigin: production`, 35 accounts, caveats present; no incompatible aggregation or lifetime/daily conflation observed.

## 10. Scheduled job execution evidence

**Live-verified** production `/api/analytics/sync` and `/api/health` around 07:01–07:14 UTC.

- Analytics queue: waiting 0 / active 0 / completed 11 / failed 21 / delayed 7 / paused 0. Publishing queue: waiting 0 / active 0 / completed 20 / failed 0 / delayed 2; `publish24h` 0/0. Analytics and publishing queues are separate.
- Historical failure diagnostics preserved: raw failed jobs 21, inspected 21, resolved by later success 21, **active unresolved 0**; oldest `2026-12-23T12:00:33.144Z`, newest `2026-12-28T18:01:44.676Z`; categories include Bluesky timeout, `Missing process handler for job type analytics-warm-dashboard` (Dec 24 rolling deploy), LinkedIn HTTP 400 param validation (Dec 23). No failed job records were deleted.
- Recent analytics runs (last 50): SUCCESS 44, PARTIAL 6, INCREMENTAL; no FAILED. Latest 06:00 UTC sync: 29 enabled accounts success, last successes `06:00:04`–`06:00:20Z`, `failedAccounts: 0`.
- Cache prewarm evidence: accumulated production cache counters include `prewarm 1570` (Redis) and `backgroundRefresh 10`/`stale 14`; `/api/health` `statusRefresh` completed `07:00:00.098Z` (baseline) and `07:10:00.095Z` (live check). Process cache stats after tests: hitMemory 13, hitRedis 1, stale 1, miss 10, bypass 0, backgroundRefresh 1, prewarm 0, total 26.
- **Daily report actually executed**: job started `2026-12-30T07:00:00.025Z`, completed `07:00:01.441Z`, owner `Ace`, periodKey `2026-12-29`, `reportStored: true`, email `skipped_unconfigured` recipients 0, Telegram `skipped_not_applicable` alerts `[]`. Weekly/monthly latest stored reports remain null as expected (first upcoming runs below).
- **Historical backfill**: portfolio state shows COMPLETED 22, PARTIAL 4, null 20 across 46 inventory records; no new backfill was launched during certification to avoid production mutation. Earlier live backfill execution evidence remains valid (ANALYTICS-04 90-day backfill 25/25 terminal: 21 COMPLETED + 4 COMPLETED with warnings, 40,651 posts imported, 41,924 metric rows; ANALYTICS-05 Bluesky backfill 9,799 records / 8,166 snapshots / 18 HTTP requests). Backfill controls are fixture-tested.
- **Intelligence refresh**: live production snapshot generated `06:59:10Z`, refreshed `07:00:03Z` (deterministic, 29 opportunities); refresh job is registered on the analytics queue only. Actual scheduled 06:30 UTC run and next-repeatable registration are present as below; no AI or publishing job involved.
- **GA4 sync**: cron registered at 02:00 UTC on the analytics queue, next run below; no GA4 data/sync occurred because the connector remains permission-blocked/unconfigured.

| Schedule (UTC cron) | Next run UTC | Next run ICT (UTC+7) |
|---|---|---|
| `analytics-sync-all` `0 */6 * * *` | 2026-12-30T12:00Z | 2026-12-30 19:00 ICT |
| `analytics-warm-all` `*/5 * * * *` | 2026-12-30T07:05Z, then every 5 min | 2026-12-30 14:05 ICT, then every 5 min |
| `analytics-report` daily `0 7 * * *` | 2026-12-31T07:00Z | 2026-12-31 14:00 ICT |
| `analytics-report` weekly `0 7 * * 1` | 2027-01-04T07:00Z | 2027-01-04 14:00 ICT |
| `analytics-report` monthly `0 7 1 * *` | 2027-01-01T07:00Z | 2027-01-01 14:00 ICT |
| `analytics-intelligence-refresh` `30 6 * * *` | 2026-12-31T06:30Z | 2026-12-31 13:30 ICT |
| `analytics-ga4-sync-all` `0 2 * * *` | 2026-12-31T02:00Z | 2026-12-31 09:00 ICT |

All seven repeatables are also present in the delayed queue; existing schedules were not changed.

## 11. OpenClaw integration acceptance

- **Implemented + deployed**: read-only `GET /api/internal/analytics/overview`, `GET /api/internal/analytics/intelligence`, and `GET /api/internal/analytics/reports` using existing service bearer `POSTIFY_INTERNAL_SERVICE_SECRET` and `POSTIFY_INTERNAL_BRANDS` allowlist; fail-closed 503 when unset, 401 invalid bearer, 403 non-allowlisted brand, 404 out-of-scope account; strict owner/brand/account isolation; no credentials/tokens; `Cache-Control: no-store`; `readOnly: true`/`publishingGranted: false` views for existing Sunny/Friday/Pulse/Relay consumers; no agent created/modified.
- **Live-verified guards**: unauthenticated `/api/internal/analytics/intelligence?brandId=9cv9` and `/api/internal/analytics/overview?brandId=9cv9` return **401** JSON `{"ok":false,"error":"unauthorized"}` with `content-type: application/json` and `cache-control: no-store`; owner `/api/analytics*` and `/analytics` redirect 307 to login when unauthenticated.
- **Fixture-tested**: valid brand-scoped requests, invalid bearer, cross-brand/account rejection, no credential exposure, no publish side effects, read-only contract, internal reports and intelligence views are covered by `tests/analytics-intelligence-service.test.ts`, `tests/analytics-internal-api.test.ts`, and `tests/analytics-reports.test.ts`.
- **Unavailable live check**: actual OpenClaw agent-side consumption could not be invoked (no agent runtime access; service-bearer value is redacted/not readable from Coolify metadata). Exact dependency: existing OpenClaw agents need the service bearer and allowlisted brand key; no publishing grant is returned. Verdict: **PARTIAL** for live agent-side consumption only.

## 12. Email and Telegram delivery status

- **Live-verified configuration (values redacted)**: `reportEnabled: true`, `alertsEnabled: true`, `emailConfigured: false`, `emailRecipientCount: 0`, `telegramConfigured: false`. Coolify env key list contains `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`/`SMTP_FROM` but **no `ANALYTICS_REPORT_EMAIL_TO`**, and no `ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN`/`ANALYTICS_ALERT_TELEGRAM_CHAT_ID`.
- **Live-verified report execution**: daily report generated/stored at 07:00 UTC; delivery receipt `email: skipped_unconfigured` with 0 recipients; `telegram: skipped_not_applicable` with empty alerts.
- **Implemented + fixture-tested hygiene**: one consolidated daily briefing email per owner/period; weekly/monthly stored/readable without extra email flooding; aggregated time-sensitive Telegram alerts with critical 24h / warning 7d dedupe cooldowns, per-period delivery claims/locks, fail-closed when store missing, no secrets/recipients exposed in API. No outbound email/Telegram message was sent; disabled state preserved.
- **Exact missing configuration**: `ANALYTICS_REPORT_EMAIL_TO` (with existing SMTP) for email; `ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN` + `ANALYTICS_ALERT_TELEGRAM_CHAT_ID` for operational alerts. Verdict: **BLOCKED** for live delivery; no unauthorized recipients contacted.

## 13. Redis persistence and durability

- **Live metadata limitation**: Coolify API metadata exposes no `redis_conf`, `appendonly`, or eviction setting; `redisPersistenceEnv` is empty. Host/file access is unavailable, so production Redis persistence/eviction settings and restart recovery remain **unverified**. No production restart was performed.
- **Implemented** repository durability behavior: report retention 60 days; delivery markers 45 days; email lock 10 minutes; Telegram lock 10 minutes; Telegram alert state 30 days; intelligence/dashboard caches are short-lived (intelligence snapshot cache TTL default 300s, dashboard fresh 60s + stale 300s) and safely rebuild from PostgreSQL; missing delivery store fails closed (prevents duplicate sends); reports regenerate from PostgreSQL; cache invalidation uses data/review version bumps.
- **Fixture-tested**: report storage/delivery claims/dedupe/fail-closed behavior and duplicated-send protection are covered by `tests/analytics-reports.test.ts`; cache/invalidation and intelligence cache tests exist in the analytics suite. No destructive production recovery simulation was run; isolated-environment Redis restart simulation was not executed in this session.
- **Operational note**: if Redis is configured without persistence (not verifiable via available API), stored reports/delivery markers/cache can be lost on Redis restart; reports can be regenerated from PostgreSQL, but duplicate-send claims may reset. Owner should verify/configure Redis persistence/eviction in Coolify consistent with the existing operational backlog item.

## 14. Backup and restore readiness

**Live-verified metadata (read-only; no restore/deletion/new infrastructure):**

- PostgreSQL `postify-db` (`mokffvpqs75w6cg3ixyxxzuq`) is `running:healthy`; backup config `oxcve7mtxn5l0evfa0j8clwx` enabled, cron `0 3 * * *` (daily 03:00 UTC), timeout 3600, database `postify`, local backup enabled, **`save_s3: false`** (local server disk only), execution count 120, latest successful execution `2026-12-30T03:00:08Z` size 8,975,945 bytes (latest five listed executions successful).
- Retention fields (local/S3 amount/days/max storage) are all `0` (no explicit cap configured); `missing_backup_notification_days: 0` (no explicit missing-backup alert threshold); backup encryption not exposed/configured; DB connection uses `ssl_mode require`.
- **Unverified / blocked**: off-site S3 copy disabled; explicit retention missing; missing-backup monitoring disabled; encryption unverified; isolated restore not performed (dump exists only on Coolify host internal volume, API cannot download, app server lacks `/data`/sudo/Docker access). No production restore was attempted. Verdict: **PARTIAL** — local daily PostgreSQL backup execution is verified, but off-site/retention/monitoring/encryption/isolated restore are not operationally verified.

## 15. Production performance measurements

Measured in the authenticated production browser session during 07:00–07:14 UTC, using the certification browser/server network path (**not a Vietnam-network client**); client durations include browser/network overhead, server timings come from response headers. Sample counts are small (n=5 where noted); p50/p95 are descriptive order statistics, not statistically robust benchmarks. Earlier 200-brand/1,000-account/240,000-row local scalability benchmark remains valid (ANALYTICS-06); no workload change required rerunning it.

| Workflow | Samples | Client ms | p50 / p95 ms | Payload / server evidence |
|---|---|---:|---:|---|
| Analytics Overview warm | 5 | 368, 642, 780, 735, 767 | 735 / 780 | 108,123 B; cache HIT-redis then HIT-memory; server `total` 2–3 ms |
| Analytics Overview cold (unique windows) | 5 | 1,078, 984, 883, 802, 692 | 883 / 1,078 | 89.5–108.3 KB; cache MISS; server `data` 36–347 ms; immediate warm mostly HIT-memory 625–952 ms (one 1,123 ms) |
| Intelligence API cold (`refresh=1`) | 5 | 3,281, 2,301, 1,918, 2,051, 2,173 | 2,173 / 3,281 | 604,187–604,188 B; header BYPASS; build 1,158–1,799 ms, query 551–787 ms, analysis 588–1,001 ms; contentScanned 2,000 / dailyRows 12,912 |
| Intelligence API warm | 5 | 914, 656, 629, 628, 1,354 | 656 / 1,354 | 604,188 B; cache HIT-memory; server timing 1,201 ms (cached build 1,201 / query 550 / analysis 642 ms); generated 06:59:10Z |
| Content workspace API | 5 | 1,484, 448, 623, 341, 330 | 448 / 1,484 | 54,477 B; first MISS then HIT-memory |
| Traffic API | 1 | 988 | n/a | 13,820 B; first MISS; server `auth` 2 / `data` 20 / `total` 22 ms |
| Sync/status API | 1 | 390 | n/a | 44,613 B |
| Reports fetch/generate (first batch) | 1 each | daily 1,268; weekly 4,295; monthly 1,669 | n/a | 54,690 / 58,101 / 58,827 B |
| Reports fetch (second batch ~07:02Z) | 1 each | daily 1,412; weekly 989; monthly 1,049 | n/a | cached/read-back |
| Recommendation review latency | — | — | — | Not measured live to avoid production mutation; lifecycle path fixture-tested only |

Queue backlog was zero (analytics/publishing waiting 0/active 0), Redis cache counters showed hit memory/redis, stale/background refresh, and prewarm activity, and initial payloads are bounded (largest observed intelligence ~604 KB; dashboard ~108 KB). Worker CPU/memory resource usage could not be measured because host/cAdvisor access is unavailable (worker health reported `running`).

## 16. FREE_ONLY and cost verification

- **Live-verified**: production intelligence returns `aiStatus: disabled_deterministic_fallback`, provider/model null, `freeOnly: true`, `deterministicAuthoritative: true`, `used: false`, tokens 0/0/0, `estimatedCostUsd: 0`, fallback reason `ai_not_enabled`. No external AI inference calls, no paid API calls, no new paid services/infrastructure/dependencies were introduced. Incremental running cost: **$0**.
- **Fixture-tested**: optional AI adapter requires explicit enablement + allowlisted free/local provider (`opencode-free`, `openclaw-free`, `local`) + endpoint/model; known paid hosts/providers are rejected before network; input sanitization, bounded token budgets, structured-output validation (rejects invented numbers/causal claims/publishing actions), evidence-hash cache reuse, brand isolation, and deterministic fallback are covered by `tests/analytics-intelligence-engine.test.ts`.
- No paid fallback exists; deterministic intelligence works independently and remains authoritative with AI disabled.

## 17. Regression and E2E results

- **Local final QA after ANALYTICS-10 fixes** (run 2026-12-30 UTC in the isolated analytics worktree with local PostgreSQL+Redis; test DB guard enforced, no remote override):
  - `npx tsc --noEmit`: clean (exit 0).
  - `npm run lint:gate`: passed **27/29** (baseline 29; pre-existing analytics warnings, no new warnings).
  - Full regression `npm test`: **402/402 passed, 0 failed, 0 skipped** (includes updated report-period test and expanded lifecycle coverage).
  - Production build `npx next build --webpack`: pass. Worker build `npm run build:worker`: pass (`dist/worker/worker.js`).
- **QA gap investigation (Task 17)**: the two unsuccessful lint gate checks were pre-existing analytics warnings in the historical baseline; the workflow_dispatch run `52695708375` on docs-only `ea6947d` failed transiently at the test step while the same code passed runs `52694668707`/`52693796787`; no code defect from that flake. Only historical CI lint failure `47080254287` was fixed earlier by `ca8d40c`. Test database guard remains effective (`assertSafeTestDatabase` covered in reports/intelligence tests; no destructive production tests).
- **Browser E2E**: authenticated production read-only UX checks passed across all 7 workspaces at 729×764 CSS px with zero overflow/0 unnamed controls; sanitized screenshots captured. Production mobile iframe/device checks unavailable due X-Frame-Options/CSP and browser limitations; actual mobile E2E remains unverified (see §8). Existing local Playwright responsive coverage from earlier phases remains valid fixture/E2E evidence for responsive CSS, not a substitute for current physical-device verification.
- **Material fix verification**: monthly report period metadata alignment plus lifecycle-state assertions passed in targeted tests and the full regression suite.

## 18. Deployment verification

- **Baseline production**: `/api/health` healthy at 2026-12-30T07:14:37Z on commit `ea6947d724570e4d1c1ecf217287081f1845a61e` (implementation `b73ae05572ca55f562bc8a19a67c1fa466470cf1`), fingerprint `fde2a9b92ee74e7e61ff5858b8ec5d2519c94f0ee5c21b81945f098e7336693a`, latest migration `20261230090000_intelligence_engine`; all components healthy; no new migration in ANALYTICS-10 (schema/migration unchanged).
- **ANALYTICS-10 release deployment**: recorded in the post-deploy addendum below after standard `phase-analytics/analytics-10-certification` branch → CI/Container Scan → auto-merge → Coolify source build; deployment verification checks `/api/health` commit/fingerprint/migration/components/queue, analytics and publishing queues, and scheduled-report/intelligence job status. Rollback readiness: ANALYTICS-10 fixes are code/test/docs only; no database migration; rollback is revert of the release commit via standard pipeline. Existing backup state remains local daily backup `2026-12-30T03:00:08Z`.

## 19. Remaining operational blockers and known limitations

1. **Live notification delivery BLOCKED**: `ANALYTICS_REPORT_EMAIL_TO` absent and Telegram alert credentials absent; email/Telegram disabled; no messages sent. Exact owner actions in §20.
2. **GA4 activation BLOCKED (permission-blocked)**: production `GET /api/analytics/ga4/connection` returns `configured:false`, mode `unconfigured`, blockers `ga4_not_configured`, missing scope `analytics.readonly`; OAuth client/service account/refresh token/connection not configured; 0 properties/websites/metrics rows; redirect URI `https://postify.applabx.com/api/oauth/ga4/callback`. Traffic workspace correctly shows blocked state and null KPIs. Preserved; no repeated credential investigation.
3. **OpenClaw agent-side consumption PARTIAL**: read-only APIs deployed and guard-tested, but live service-bearer request/agent invocation could not be performed (secret value redacted; no agent runtime access). Existing agents Sunny/Friday/Pulse/Relay remain the intended consumers; no new agents.
4. **Backup/DR PARTIAL**: local daily backup verified (latest 8,975,945 bytes), but off-site S3 disabled, explicit retention/monitoring/encryption absent, isolated restore unverified (host/file access unavailable).
5. **Redis durability unverified**: production persistence/eviction settings not exposed via Coolify API and host access unavailable; no restart performed. Verify/configure in Coolify.
6. **Mobile actual-device verification unverified**: iframe blocked by X-Frame-Options/CSP; no device emulation/resize or Lighthouse; narrow-729 desktop + responsive CSS only.
7. **Minor presentation/UX gaps (non-blocking)**: GROWTH_ACTION/ANOMALY_REVIEW objects carry correct `brandId` but `brandName`/`brandKey` null for brand-wide items (no cross-brand leakage); refresh failure with cached data shows no visible banner/toast; no dedicated Reports UI/CSV/PDF exports (owner/internal API + email/Telegram path only).
8. **Provider blockers preserved**: LinkedIn Personal 1 (`r_member_postAnalytics`), Threads 2 (`threads_manage_insights`), Instagram 1 (`instagram_manage_insights`) require reconnect/permission; Facebook 2 Pages paused policy (`read_insights`); Pinterest/YouTube/TikTok missing credentials/scopes; X `paid_not_approved`/missing credentials (paid-disabled). 3 Unclassified accounts remain unassigned pending owner confirmation (no name-based inference).
9. **Lifecycle production mutation untested live**: all seven states verified on isolated fixtures; production snapshot intentionally unmutated.

## 20. Consolidated unavoidable owner actions

1. **Notification delivery (only if live sending is wanted)**: set `ANALYTICS_REPORT_EMAIL_TO` (existing `SMTP_*` is configured) and/or `ANALYTICS_ALERT_TELEGRAM_BOT_TOKEN` + `ANALYTICS_ALERT_TELEGRAM_CHAT_ID` in Coolify; use approved private destinations only; restart and optionally allow one bounded first delivery. No credentials requested in chat.
2. **GA4 authorization (only if website traffic is wanted)**: add read-only Google OAuth client credentials with redirect `https://postify.applabx.com/api/oauth/ga4/callback` (or read-only GA4 service account/refresh token), enable free GA4 Data/Admin APIs, grant Viewer access, click Connect GA4, then create/validate websites, map existing key events and run backfill. Preserve blocked state until available.
3. **Provider permissions/reconnects (only if richer analytics is wanted)**: LinkedIn Personal `r_member_postAnalytics` + reconnect; Threads `threads_manage_insights` + reconnect (2); Instagram `instagram_manage_insights` + reconnect; keep Facebook 2 Pages paused; keep X paid-disabled; add Pinterest/YouTube/TikTok credentials + missing scopes/approvals if desired.
4. **Backup/DR hardening**: enable S3/off-site backup (without provisioning paid storage unless approved), set explicit retention and missing-backup monitoring/encryption, and provide an authorized dump copy/read-only access + isolated Postgres target for an isolated restore verification.
5. **Redis durability**: verify and set appropriate persistence (e.g., append-only) and eviction policy in Coolify; no infrastructure added.
6. **Optional data/UX follow-ups**: confirm ownership/mapping for 3 Unclassified accounts via existing verified mapping workflow if desired (Gilbert Neo LinkedIn Page/Personal, 9cv9 Vietnam Facebook Page); authorize agent-side OpenClaw live consumption check if desired; schedule real mobile-device/Vietnam-network verification if required; consider Reports UI/CSV/PDF exports as a separate optional project.
7. **No owner terminal/QA work is required** for core engineering, analytics, intelligence, reporting, or deployment verification performed here.

## 21. Final certification verdict

| # | Verdict area | Verdict | Basis |
|---|---|---|---|
| 1 | Core engineering readiness | **PASS** | tsc clean, lint gate 27/29 (baseline), 402/402 regression (0 fail/skip), production + worker builds; monthly report metadata defect fixed and fixture-tested; lifecycle states fixture-tested; test DB guard effective. |
| 2 | Production deployment | **PASS** | Production healthy on verified commit/fingerprint/migration; components healthy; queue isolated/healthy; post-deploy verification recorded in addendum. |
| 3 | Authenticated analytics acceptance | **PASS** | Live owner session verified all 7 workspaces, filters, tables, pagination, states, accessible names, zero overflow, genuine production coverage/data. |
| 4 | Genuine intelligence acceptance | **PASS** | Live production deterministic snapshot 29 opportunities, 5 brand snapshots, coverage/content/growth/topics/time/format/anomalies/repurposing evidence, AI disabled, $0, no leaks; minor presentation gaps non-blocking. |
| 5 | Executive reporting | **PASS** | Daily/weekly/monthly generation, storage, reconciliation, scheduled daily report actually executed; monthly period metadata fixed and deployed. Optional UI/CSV/PDF absent (documented), live delivery separate. |
| 6 | Live notification delivery | **BLOCKED** | Implemented/deployed/fixture-tested but no approved email recipient/Telegram destination configured; delivery skipped; no messages sent. |
| 7 | OpenClaw integration | **PARTIAL** | Read-only APIs deployed/fixture-tested and unauth guards live-verified; actual agent-side consumption with service bearer unavailable in this environment. |
| 8 | GA4 activation | **BLOCKED** | Permission-blocked; no Google credentials/properties/connections; correct blocked UI/state preserved; no live GA4 data. |
| 9 | Backup and disaster recovery | **PARTIAL** | Local daily backups verified (120 executions, latest successful 2026-12-30T03:00:08Z); off-site S3, retention, monitoring, encryption, isolated restore unverified. |
| 10 | Overall operational readiness | **PARTIAL** | Core engineering, deployment, analytics, intelligence and reporting are operationally ready; independent blockers (live notifications, GA4, OpenClaw agent-side live consumption, backup/DR, Redis durability verification, actual mobile device verification) prevent full operational completeness. |

## 22. Maintenance-mode recommendation

**Maintain in controlled production steady state; no new feature sprint is required.** Recommended operating posture:

- Keep the analytics/intelligence/reporting schedules unchanged (owner approval required for schedule changes) and rely on the separate analytics queue; monitor `/api/health`, `/api/analytics/sync` queue diagnostics and daily report receipts; preserve resolved historical failed-job diagnostics rather than deleting them.
- Keep GA4 disabled/permission-blocked, Facebook paused, X paid-disabled, and all OpenClaw/brand mappings locked unless the owner explicitly authorizes changes; no autonomous publishing or AI enrichment.
- Review new production opportunities manually in the Intelligence workspace; recommendations never publish, schedule or change permissions. Verify Redis persistence/eviction and backup/DR gaps before relying on stored reports/delivery dedupe across failures.
- Use the established `phase-*` branch → CI/Container Scan → auto-merge → Coolify source deployment pipeline for any future fix; keep FREE_ONLY/$0 discipline and update HANDOFF/TODO/docs with certification evidence for each change.
- Optional owner-enabled enhancements (late email/Telegram destinations, GA4 authorization, provider scopes, backup/DR hardening, mobile/network testing, reports UI/exports) are independent operational follow-ups, not blockers to the certified core engineering work.

---

## Post-deploy addendum (ANALYTICS-10 release verification)

Verified **2026-12-30T07:34:21Z–07:34:22Z** against production `https://postify.applabx.com`.

- **Release merge**: PR #145 merged to `master` as **`4da35b66bb67f91b326fdea2e0e9dfd7f8da6b46`**; source/tests/docs commit `ff9140291d86fe7821fc397660529e34e6896d78` (`fix(analytics): align monthly report periods and certify production`). No migration added (latest remains `20261230090000_intelligence_engine`).
- **Deployment pipeline**: `CI` push run `52702126418` success; `Container Scan` push run `52702126464` success; `Verify Coolify Access` run `52702126367` success; workflow-dispatch `CI` on the merge commit `52702890538` success; `Release` workflow run `52703264765` completed success (`build-and-push`, `release-manifest`, `ci-gate`, `smoke-test`, `release-checklist`, `deploy-coolify` all success). The pull_request-triggered runs `52702843009`/`52702843008` completed with zero jobs in ~4 seconds (same repository automation artifact observed on the prior docs PR), not a code/test failure.
- **`/api/health` live**: `status: ok`; `commit: 4da35b66bb67f91b326fdea2e0e9dfd7f8da6b46`; `buildFingerprint: 4c75a44dd178169cfe6ad1b8bbcc19dfebc62200b9cf933cad0c1bf845d9dd09` (368 files; matches local `scripts/source-fingerprint.mjs`; `lib` group changed from `80a7a8…` to `cf94d6…` from the reports fix); `stale: false`; `components`: db/redis/queue healthy, worker running; `latestMigration: 20261230090000_intelligence_engine`; publishing queue waiting 0 / active 0 / completed 20 / failed 0 / delayed 2; `publish24h` 0 published / 0 failed; `media.cloudinaryConfigured: true`; provider versions LinkedIn `202611`, Meta `v23.0`; `scheduleRecovery.completedAt: 2026-12-30T07:33:46.193Z` and `statusRefresh.completedAt: 2026-12-30T07:30:00.055Z` both recorded on release commit `4da35b6`.
- **Live monthly-report fix confirmation**: authenticated `GET /api/analytics/reports?preset=monthly` returned HTTP 200, `dataOrigin: production`, `period: { from: "2026-12-01", to: "2026-12-29", days: 29, timezone: "UTC", previous: { from: "2026-11-02", to: "2026-11-30", days: 29 } }` — metadata now matches the equal-length comparison window (previously production reported Nov 1–30 / 30 days).
- **Live intelligence confirmation after deploy**: authenticated `GET /api/analytics/intelligence?from=2026-12-01&to=2026-12-30` returned HTTP 200, `dataOrigin: production`, `generatedAt: 2026-12-30T07:34:22.173Z`, 29 opportunities, `aiStatus: disabled_deterministic_fallback`, `estimatedCostUsd: 0`.
- **Rollback readiness**: release changes are code/tests/docs only with no database migration; standard pipeline revert of `4da35b6` restores prior behavior. No production data, schedules, permissions, or credentials were changed during verification.
