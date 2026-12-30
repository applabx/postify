# ANALYTICS-10 — Final Production Certification of Intelligence (2026-12-30)

- **Live production verification (read-only)**: `GET /api/analytics/intelligence?from=2026-12-01&to=2026-12-30` returned a deterministic production snapshot (generated 06:59:10Z, refreshed 07:00:03Z) with **29 opportunities** (8 GROWTH_ACTION, 1 ANOMALY_REVIEW, 20 COVERAGE_ACTION; 9 critical, 4 high, 16 medium), 0 suppressed, 0 insufficient evidence, 155 growth observations, 35 account signals (15 healthy / 14 underutilized / 6 permission-blocked), 100 topic cohorts (`topics-v1`), 7 active anomalies (6 coverage gaps + 1 9cv9 UAE impression spike), and 80 repurposing candidates with 0 eligible (79 not high performer, 1 missing metrics; all inside 90-day cooldown; 50 duplicate groups; cross-platform gaps 3×51 / 5×29). AI status `disabled_deterministic_fallback`, tokens 0, estimated cost $0.
- **Brand-specific snapshots live-verified**: 9cv9 (18 accounts, 2,000 content items / 1,334 metrics, 12 opportunities, 4 anomalies, 80 repurposing candidates), Jobsrefer (3 accounts, 1,197 / 75, 5 opportunities, 56 topics, 0 anomalies), Ao Dai Store (1 account, 0 content, 1 coverage opportunity), AppLabx (4 accounts, 2,000 / 603, 4 coverage opportunities, 1 coverage-gap anomaly), Invest Vietnam (1 account, 205 / 131, 3 opportunities); no cross-brand leakage.
- **Scoring/lifecycle contract**: weights and component caveats verified in live payload; representative recommendations (#1–#7 in `docs/PRODUCTION_CERTIFICATION.md`) carry evidence, supporting metrics, period, limitations, confidence, score components, review/expiry dates and hashes; recommended actions are manual review/permission actions only, never automatic publishing. Full seven-state lifecycle (NEW, REVIEWED, ACCEPTED, REJECTED, DISMISSED, COMPLETED, EXPIRED) is fixture-tested in `tests/analytics-intelligence-service.test.ts` with append-only history, suppression/resurface and zero Post/PostTarget side effects; production review mutations were intentionally not performed.
- **Known limitations**: live production snapshot objects for GROWTH_ACTION/ANOMALY_REVIEW can have correct `brandId` but null `brandName`/`brandKey` (brand-wide presentation gap, no data leakage); actual OpenClaw agent-side live consumption remains unverified (read-only APIs and guards verified); production lifecycle mutations not tested live (isolated fixtures only); mobile-device verification unavailable.
- **Maintenance**: keep deterministic mode/AI disabled unless owner explicitly configures an allowlisted FREE_ONLY provider; keep GA4 permission-blocked caveat, Facebook paused and X paid-disabled; scheduled refresh remains `30 6 * * *` UTC (13:30 ICT next day) on the analytics queue only.

# ANALYTICS-09 — AI Social Intelligence and Content Opportunity Engine

Deterministic, evidence-based multi-brand intelligence layered on the existing
analytics stack (PostgreSQL/Prisma, Redis, Bull analytics queue). No new
infrastructure, vector database, paid API, competitor scraping, forecasting, or
publishing side effects. Incremental running cost target: **$0**.

## What it produces

`GET /api/analytics/intelligence` (owner session, `Cache-Control: no-store`)
returns a bounded, owner- and filter-scoped snapshot:

- **Opportunities** — stable deterministic IDs (`intel_<hash>`), type, priority,
  0–100 sub-scores/overall score, confidence, evidence period, supporting
  metrics, evidence hash, limitations and review lifecycle state.
- **Repurposing candidates** — historical content with canonical URL+UTM
  dedupe, duplicate groups, cooldown (`ANALYTICS_INTELLIGENCE_COOLDOWN_DAYS`,
  default 90), cross-platform gaps, evergreen/high-performer evidence and
  time-sensitivity warnings (deadline/relative-date/expired wording).
- **Topic intelligence** — lightweight deterministic classifier cached by
  content hash + classifier version; frequency/share, metric coverage,
  engagement summaries and underrepresented topics. Deterministic vocabulary
  only — not external market research.
- **Publishing time & format associations** — descriptive UTC cohorts
  (day-of-week, 4h time-of-day buckets, media format, platform, account,
  brand) with minimum sample and metric-coverage rules; below-threshold cohorts
  are ineligible and never ranked. No causal claims.
- **Growth intelligence** — equal-length UTC current vs previous periods with
  identical account/metric-day coverage safeguards, denominator guards and
  explicit non-causal caveats.
- **Anomaly review** — robust median/MAD baselines; stale/missing/incomplete
  sources are suppressed rather than shown as active anomalies.
- **Coverage & scoring transparency** — account/content metric coverage, GA4
  permission-blocked status, configured weights, gate result, missing
  components excluded from the score denominator (never scored as zero),
  bounded content window and cache/performance diagnostics.

## Scoring and lifecycle

Default transparent weights (`ANALYTICS_INTELLIGENCE_SCORING_WEIGHTS` JSON
percentages, normalized at load):

| Component | Default |
|---|---|
| Engagement | 30% |
| Brand/topic relevance | 25% |
| Freshness | 15% |
| Distribution | 15% |
| Confidence | 15% |

The sufficient-evidence gate requires at least
`ANALYTICS_INTELLIGENCE_MIN_COMPONENTS` (default 2) available components and
confidence ≥ `ANALYTICS_INTELLIGENCE_MIN_CONFIDENCE` (default 0.35). Missing
components are excluded from both numerator and denominator. Candidates below
the gate are counted in `insufficientEvidenceCount` and are not published as
opportunities.

Review states: `NEW`, `REVIEWED`, `ACCEPTED`, `REJECTED`, `DISMISSED`,
`EXPIRED`, `COMPLETED`. Persisted in additive tables
`IntelligenceRecommendation` and append-only `IntelligenceReviewEvent`
(migration `20261230090000_intelligence_engine`). Reviewing a recommendation:

- changes review state only; it **never** publishes, schedules, changes
  permissions, edits scoring weights, or triggers provider calls;
- `DISMISSED`/`COMPLETED` suppress unchanged evidence until material evidence
  changes (hash change), at which point the opportunity resurfaces as `NEW`
  (`resurfaced: true`);
- outcomes expose descriptive subsequent content metrics when the
  recommendation is linked to a `Post`/`AnalyticsContent`; no causal uplift is
  claimed.

Owner routes:

- `GET /api/analytics/intelligence?from=&to=&brandId=&platform=&accountId=&opportunityType=&priority=&status=&minConfidence=&includeSuppressed=`
- `GET /api/analytics/intelligence/review` — review history + outcomes
- `POST /api/analytics/intelligence/review` — body
  `{ recommendationId, action: "REVIEWED"|"ACCEPTED"|"REJECTED"|"DISMISSED"|"COMPLETED", note? }`

## Optional FREE_ONLY AI enrichment

Disabled by default. Deterministic text and scores are always authoritative.
AI enrichment only runs when `ANALYTICS_INTELLIGENCE_AI_ENABLED=true`,
FREE_ONLY remains enabled, the provider is in the allowlist (`opencode-free`,
`openclaw-free`, `local`), and an explicit endpoint + model are configured.

- Known paid hosts/providers are rejected before any network call.
- Input is sanitized (emails, handles, links, long digit strings removed) and
  structured output is validated: invented numbers, causal promises, publishing
  actions, missing/invalid JSON are rejected and deterministic fallback is
  returned.
- Responses are cached by evidence hash + model/version; fixture snapshots skip
  AI; `estimatedCostUsd` is always `0`.
- The adapter cannot read credentials, mutate permissions, or publish.

## Read-only OpenClaw API

`GET /api/internal/analytics/intelligence?brandId=<allowlist-key>&from=&to=&...`

- Same service bearer (`POSTIFY_INTERNAL_SERVICE_SECRET`) and
  `POSTIFY_INTERNAL_BRANDS` allowlist as the existing internal analytics
  overview; fail-closed 503 if secret unset, 401 invalid bearer, 403 brand not
  allowlisted, 404 brand account outside scope.
- Strictly brand/account-scoped; never returns sibling brand data, tokens,
  credentials or publishing capability.
- Always `readOnly: true`, `publishingGranted: false`, `Cache-Control:
  no-store`.
- Returns the snapshot plus `views` grouped for existing agents (no new agent
  created):

| View | Intended existing consumer | Contents |
|---|---|---|
| `pulse` | Pulse | opportunities, repurposing candidates, topic intelligence |
| `relay` | Relay | distribution/time-window & cross-platform-gap opportunities, time/format associations, growth observations |
| `friday` | Friday | blockers/account signals, coverage, review counts, anomalies |
| `sunny` | Sunny | executive overview/summary, scoring transparency, AI status, scope/period |

These are advisory read-only views: agents may surface evidence and draft
suggestions, but humans retain approval and publishing remains in Postify's
existing composer/approval flow.

## Scheduling and performance

- Refresh job `analytics-intelligence-refresh` runs on the separate analytics
  Bull queue (`postify:analytics`), default `30 6 * * *` UTC
  (`ANALYTICS_INTELLIGENCE_CRON`), disable with
  `ANALYTICS_INTELLIGENCE_ENABLED=false`. `ANALYTICS_INTELLIGENCE_MAX_OWNERS_PER_RUN`
  bounds owner batches (default 25). It never uses the publishing queue.
- Snapshot cache: in-memory + Redis keyed by owner + normalized filters +
  data/review version (`ANALYTICS_INTELLIGENCE_CACHE_TTL_SECONDS`, default
  300s). Review writes and analytics syncs bump/invalidate the version.
  `refresh=1` bypasses the read cache for an explicit recompute.
- Content loading is bounded (`ANALYTICS_INTELLIGENCE_MAX_CONTENT`, default
  2000) and all queries are owner/brand/account scoped with existing indexes.
- UI: compact lazy-loaded `Intelligence` workspace in `/analytics` nav (loaded
  only when selected); global brand/platform/account/date filters apply.

## Operational safeguards

- Missing metrics remain null/absent; they are never zero-filled.
- GA4 remains permission-blocked and is surfaced as a coverage caveat, never a
  fabricated metric.
- No credentials in responses/logs; AI input sanitized; no PII sent by default.
- No changes to publisher, OAuth, token encryption/decryption, auth middleware,
  brand mapping locks, local backups, or existing provider restrictions
  (Facebook paused, X paid disabled).
- Additive schema only; rollback is code revert followed by dropping the two
  intelligence tables after code removal (no existing tables altered).
