# Phase 3A — Consolidated real-publishing canary approval request

Baseline: production `1993d835ba91b7cdf30e99162d58d4b659c3db22`, fingerprint `0bd7ec809c2e...`.
Nothing below has been published. Each canary needs explicit owner approval of the
exact account, content, media, visibility and timing before execution.

Approval format (reply per canary): `C1 approved — account: <name> — visibility: <as listed>`.

| # | Platform | Destination | Content | Media | Visibility | Timing | Expected id / verification |
|---|---|---|---|---|---|---|---|
| C1 | LinkedIn Personal | the member profile already connected in Postify (confirm display name) | `Postify launch test — please ignore (C1)` | none | Public (LinkedIn member posts have no private option) | Immediate | `urn:li:share:…` stored in History; open the “Open post” link and confirm author = the approved member |
| C2 | Bluesky | connected `*.bsky.social` account | `Postify launch test — please ignore (C2)` | none | Public (Bluesky has no per-post visibility) | Immediate | `at://…/app.bsky.feed.post/…` in History; open in bsky.app |
| C3 | Facebook Page | the Page already connected (confirm Page name) | `Postify launch test — please ignore (C3)` | one managed image already in the media set | Public (Page default) | Scheduled +5 minutes, then verify the scheduled run publishes exactly once | `{pageId}_{postId}`; check Page timeline and History timestamps |
| C4 | Instagram (conditional) | connected professional account (confirm @handle and that it is linked to the approved Page) | `Postify launch test (C4)` | one JPEG ≥ 320 px wide, publicly reachable via managed delivery | Public | Immediate | media id + published media id; confirm in app and via container status |
| C5 | X / Twitter (conditional) | connected handle (confirm @handle and that the API tier has write credits) | `Postify launch test (C5)` | none (X media is disabled by policy) | Public | Immediate | tweet id in History; open the post link |

Verification for every canary: exact text/media on the destination, correct author,
one external id, one History row, correct timestamp, no duplicate publication, target
`SUCCESS` (never `[UNCERTAIN]`), and retry eligibility not offered.

Blocked or unverified today: LinkedIn Company Pages (Community Management API), Threads
(no OAuth flow), Pinterest/Tumblr (approval/keys), TikTok (content audit), YouTube
(Google verification/quota). They are not part of this request.
