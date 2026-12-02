# PRODUCT_BENCHMARK.md — Postify vs Zernio

Benchmark source: Zernio (formerly Late / getlate.dev) public site and agent docs,
retrieved 2026-12-03 (`zernio.com`, `zernio.com/llms.txt`). Zernio is API-first
infrastructure with a hosted UI; Postify is a self-hosted operator tool with its
own UI. Comparison is capability-to-capability, not a claim of equivalent scope.
No proprietary code, branding or design assets are copied.

Legend: ✅ implemented · 🟡 partial · ❌ missing · 🧪 covered by mocked/unit tests ·
🚀 live-verified in production · 🔒 blocked by an external platform approval.

| Capability | Zernio | Postify | Status |
|---|---|---|---|
| Multi-account per platform | ✅ (profiles hold many accounts) | ✅ accounts page groups by platform | ✅ |
| Multi-platform selection in composer | ✅ | ✅ per-account checkboxes + select-all | ✅ 🚀 |
| Shared content across targets | ✅ | ✅ | ✅ 🚀 |
| Per-platform content override | ✅ `customContent` | ✅ per-account override editor + publisher uses it | ✅ 🧪 |
| Character limits per platform | ✅ | ✅ live counters | ✅ 🚀 |
| Text / link publishing | ✅ | ✅ all connected platforms | ✅ 🚀 |
| Image publishing | ✅ | ✅ FB, IG, LinkedIn, Bluesky, Pinterest, Tumblr | ✅ 🚀 (mocked provider acceptance for LinkedIn/Meta) |
| Multi-image / carousel | ✅ | 🟡 IG carousel, FB batch; not X/LinkedIn | 🟡 |
| Video publishing | ✅ | 🟡 IG video path only | Phase 2F |
| Media upload progress | ✅ presigned uploads | 🟡 Cloudinary proxy, no progress bar | Phase 2F |
| Platform previews | ✅ | ✅ live preview per platform | ✅ |
| Drafts | ✅ `isDraft` | ✅ create/edit/delete (API + UI), never published by the worker | ✅ 🧪 |
| Autosave / templates / duplicate | ❌ / ✅ / ✅ | 🟡 local autosave + recovery + duplicate ✅; templates ❌ | 🟡 |
| Publish now | ✅ | ✅ | ✅ 🚀 |
| Schedule for later | ✅ (`scheduledFor`, timezone) | ✅ UTC instants + workspace-timezone UI (DST tested) | ✅ 🚀 |
| Queue / next slot | ✅ | 🟡 scheduled list, no slot engine | Phase 2F |
| Calendar (month/week/day/list) | ✅ (hosted UI) | 🟡 month view + filters + day panel; no week/day | 🟡 |
| Mobile navigation | ✅ | ✅ top bar + drawer <768px, icon rail 768–1023px, 44px targets | ✅ 🧪 |
| Calendar filters (status/platform) | ✅ | ✅ | ✅ |
| Calendar scalability (10k posts) | ✅ | ✅ summary API + on-demand details; no silent cap | ✅ 🧪 |
| Drag-and-drop rescheduling | ✅ | ❌ (safe alternative: edit + reschedule) | Phase 2F |
| Bulk CSV import | ✅ `POST /v1/posts/bulk-upload` | ❌ | Phase 2F |
| Publish history with status | ✅ | ✅ per-target status, external id, error | ✅ 🚀 |
| Retry failed post | ✅ `POST /posts/{id}/retry` | ✅ now, with uncertain-outcome and reconnect guards | ✅ 🧪 |
| Uncertain-outcome protection | ✅ (auto-retry + webhook) | ✅ `[UNCERTAIN]` marker, never auto-retried | ✅ 🧪 |
| Duplicate prevention | ✅ | ✅ Bull claim, externalPostId, jobId dedupe | ✅ 🧪 |
| Token refresh | ✅ managed | ✅ in-app daily Bull job + distributed lock + reconnect flag | ✅ 🧪 |
| Account reconnect status | ✅ `account.disconnected` | ✅ inactive accounts flagged; UI shows reconnect | ✅ 🚀 |
| First comment | ✅ | ❌ | Phase 2F |
| Threads / Twitter threads | ✅ `threadItems` | ❌ | Phase 2F |
| Stories / Reels flags | ✅ | ❌ | Phase 2F |
| External post sync (12 months) | ✅ | ❌ | Phase 2F |
| Platform breadth | 11 social | 6 usable today (LinkedIn personal, FB, IG, X, Bluesky, Pinterest, Tumblr) | 🟡 |
| TikTok / YouTube | ✅ | ❌ | Phase 2F (BlogReel integration) |
| Threads OAuth | ✅ | ❌ | Phase 2F |
| LinkedIn organization posting | ✅ | 🔒 Community Management API approval | external |
| Meta pages/Instagram publishing | ✅ | 🔒 App Review (`pages_*`, `instagram_content_publish`) | external |
| Analytics | ✅ per-post/account | 🟡 basic analytics page | Phase 2F |
| Inbox / comments / DMs | ✅ | ❌ (out of scope) | — |
| Ads / conversions / WhatsApp | ✅ | ❌ (out of scope) | — |

## Priority gaps for Phase 2F

1. Per-platform content overrides + drafts/autosave/templates/duplicate.
2. Week/day calendar views, drag-and-drop with safe persistence, virtualised
   rendering for thousands of posts.
3. CSV bulk import with row-level validation and idempotency.
4. Queue slots engine (weekdays, multiple daily slots, pause/resume, reorder).
5. Media: upload progress, X media, FB/LinkedIn multi-image + video, IG Reels
   verification, TikTok and YouTube integrations (BlogReel synergy).
6. First comment, threads, stories flags, external post sync.

## Postify advantages to keep

Self-hosted and auditable, no per-account pricing, immutable release pipeline
with build-fingerprint verification, explicit uncertain-outcome safety, and
strict server-side duplicate prevention.
