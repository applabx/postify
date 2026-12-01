# LinkedIn Community Management API — Audit & Implementation Plan

**Date:** 2026-09-05
**Status:** READ-ONLY AUDIT — no code changes
**Baseline:** Postify `49a1cedb2c44ea59d206de5d6d15bf1e01400c08`
**LinkedIn App:** `86q9m9ka37vvqo` (Standard Tier Community Management API approved)

---

## 1. Current State — What Exists Today

### 1.1 OAuth Scopes Requested

| Scope | Status | Purpose |
|---|---|---|
| `openid` | ✅ Authorized, requested | OIDC sign-in |
| `profile` | ✅ Authorized, requested | User name/picture |
| `email` | ✅ Authorized, requested | Account association |
| `w_member_social` | ✅ Authorized, requested | Publish to personal profile |

**Not requested (missing from `getLinkedInAuthUrl`):**
- `rw_organization_admin` — **required** to call `organizationAcls` (list Pages the user administers)
- `w_organization_social` — **required** to publish to a Company Page
- `r_organization_social` — optional (read posts/analytics; not needed for core publishing)

### 1.2 OAuth Flow (4 steps)

| Step | Route | Behavior |
|---|---|---|
| 1. Start | `GET /api/oauth/linkedin/start` | Generates auth URL with scopes `openid profile email w_member_social`, sets CSRF cookie, redirects to LinkedIn |
| 2. Callback | `GET /api/oauth/linkedin/callback` | Validates CSRF, exchanges code for tokens, fetches profile via `GET /v2/userinfo`, attempts `GET /v2/organizationAcls` |
| 3. Page Picker | `/accounts/connect/linkedin?key=...` | UI for selecting which Pages to connect |
| 4. Save | `POST /api/oauth/linkedin/save` | Persists selected Pages as `SocialAccount` records |

### 1.3 Organization Discovery

```typescript
// lib/oauth/linkedin.ts — getLinkedInAdminPages()
GET /v2/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&projection=(elements*(organization~(...)))
Header: LinkedIn-Version: 202304
```

**Problem:** This endpoint requires `rw_organization_admin` scope. Without it, LinkedIn returns `ACCESS_DENIED`. The callback currently catches this error and falls back to saving a personal account only:

```typescript
// app/api/oauth/linkedin/callback/route.ts (lines 54-61)
try {
  pages = await getLinkedInAdminPages(accessToken)
} catch (err) {
  if (apiError?.code === 'ACCESS_DENIED') {
    orgAccessDenied = true
  }
  // Proceeds with personal account only
}
```

**Result:** Users currently **cannot** connect LinkedIn Pages. They can only connect a personal profile (which the publisher rejects with "LinkedIn personal accounts cannot publish via UGC API").

### 1.4 Publishing Implementation

```typescript
// lib/oauth/linkedin.ts — postToLinkedIn()
POST /v2/ugcPosts
Body: {
  author: "urn:li:organization:{id}",
  lifecycleState: "PUBLISHED",
  specificContent: { "com.linkedin.ugc.ShareContent": { shareCommentary, shareMediaCategory, media } },
  visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" }
}
Headers: X-Restli-Protocol-Version: 2.0.0
```

**Problems:**
1. Uses deprecated `ugcPosts` endpoint (LinkedIn Posts API migration required)
2. No `Linkedin-Version` header (required by versioned endpoints)
3. Media assets parameter exists in function signature but is NOT passed by `lib/publisher.ts` (line 164-168: only passes `text`)
4. Personal accounts throw an error (line 161-162) — correct behavior since `w_member_social` can't publish to orgs

### 1.5 Token Storage & Refresh

| Aspect | Implementation | Issue |
|---|---|---|
| Storage | AES-256-GCM encrypted in `SocialAccount.accessToken` / `refreshToken` | ✅ Correct |
| Refresh | `lib/token-refresh.ts`: `grant_type=refresh_token` at `/oauth/v2/accessToken` | ⚠️ LinkedIn does NOT grant `offline_access` by default; refresh tokens may not exist |
| Expiry detection | `refreshExpiringTokens()` runs daily, refreshes accounts expiring within 7 days | ✅ Correct |
| Expiry handling | Sets `tokenExpiry = new Date(0)` on failure → user sees reconnect prompt | ✅ Correct |
| Token lifetime | 60 days (LinkedIn default, no `offline_access`) | ⚠️ Users must reconnect every ~60 days |

### 1.6 Page-Role Validation

**Not implemented.** The `organizationAcls` call filters for `role=ADMINISTRATOR` only. According to LinkedIn docs, three roles can publish to a Company Page:

| Role | Can Publish | Currently Detected |
|---|---|---|
| `ADMINISTRATOR` | ✅ | ✅ (filtered) |
| `CONTENT_ADMINISTRATOR` | ✅ | ❌ (not in filter) |
| `DIRECT_SPONSORED_CONTENT_POSTER` | ✅ | ❌ (not in filter) |

### 1.7 Publishing State Machine

The existing exactly-once state machine (`PENDING → PUBLISHING → SUCCESS/FAILED`) is **platform-agnostic** and works correctly. It does NOT need changes — only the `postToLinkedIn()` function it calls needs updating.

### 1.8 Tests

| Test File | LinkedIn Coverage | Issue |
|---|---|---|
| `tests/oauth-certification.test.ts` | Auth URL scope assertion: `openid profile email w_member_social` | Will need updating for new scopes |
| `tests/oauth-redirects.test.ts` | Scope regression: hard-fails on `r_organization_admin`, `w_organization_social` | **Blocks the change** — must be updated |

### 1.9 API Endpoint Migration Status

| Endpoint | Used Now | LinkedIn Status | Replacement |
|---|---|---|---|
| `GET /v2/organizationAcls` | ✅ | Deprecated (v202508 sunset Aug 17, 2026) | `GET /rest/organizationAcls` |
| `POST /v2/ugcPosts` | ✅ | Deprecated (replaced by Posts API) | `POST /rest/posts` |
| `GET /v2/userinfo` | ✅ | Current (OIDC standard) | No change needed |

---

## 2. Gap Analysis — What Must Change

### 2.1 Critical Gaps (blocks Page publishing)

| # | Gap | Files Affected |
|---|---|---|
| G1 | Scopes `rw_organization_admin` and `w_organization_social` not requested in OAuth | `lib/oauth/linkedin.ts` |
| G2 | `organizationAcls` uses deprecated `/v2/` path, missing `Linkedin-Version` header | `lib/oauth/linkedin.ts` |
| G3 | `postToLinkedIn` uses deprecated `ugcPosts` endpoint, missing `Linkedin-Version` header | `lib/oauth/linkedin.ts` |
| G4 | Page-role filter is `ADMINISTRATOR`-only (misses `CONTENT_ADMINISTRATOR`, `DIRECT_SPONSORED_CONTENT_POSTER`) | `lib/oauth/linkedin.ts` |
| G5 | Existing connected accounts have tokens WITHOUT org scopes → cannot discover/publish to Pages until re-authorized | `app/api/oauth/linkedin/callback/route.ts`, UI |

### 2.2 Non-Blocking Gaps (can be addressed later)

| # | Gap | Impact |
|---|---|---|
| G6 | Media not passed to `postToLinkedIn` from `lib/publisher.ts` | Images/videos not published to LinkedIn Pages |
| G7 | No `offline_access` scope → 60-day token expiry, manual reconnect | User friction |
| G8 | `.env.example` comments list stale scopes | Developer confusion |

---

## 3. Minimum Scope Changes

### Required for production Company Page publishing:

```
openid profile email w_member_social rw_organization_admin w_organization_social
```

| Scope | Why |
|---|---|
| `openid` | OIDC (existing, keep) |
| `profile` | User info (existing, keep) |
| `email` | Account association (existing, keep) |
| `w_member_social` | Personal posts (existing, keep) |
| `rw_organization_admin` | **NEW** — list Pages via `organizationAcls` |
| `w_organization_social` | **NEW** — publish to Company Pages via `POST /rest/posts` |

### Not requested (and why):

| Scope | Reason to omit |
|---|---|
| `r_organization_social` | Read-only analytics; not needed for publishing |
| `offline_access` | Not authorized on this LinkedIn app (verified 2026-08-05); requesting it causes `invalid_scope_error` |
| `r_organization_admin` | Subset of `rw_organization_admin`; not needed separately |

---

## 4. Implementation Plan

### Phase 1: Scope Expansion (OAuth)

**File: `lib/oauth/linkedin.ts` — `getLinkedInAuthUrl()`**

Change scopes from:
```typescript
const scopes = ['openid', 'profile', 'email', 'w_member_social'].join(' ')
```
to:
```typescript
const scopes = ['openid', 'profile', 'email', 'w_member_social', 'rw_organization_admin', 'w_organization_social'].join(' ')
```

**Validation:** Before making this change, the operator MUST verify the scopes are accepted by LinkedIn's authorization endpoint:
1. Open `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=86q9m9ka37vvqo&redirect_uri=https://postify.applabx.com/api/oauth/linkedin/callback&state=test&scope=openid%20profile%20email%20w_member_social%20rw_organization_admin%20w_organization_social` in a browser
2. Expected: LinkedIn "Authorize" page (not "Bummer, something went wrong")
3. If rejected: STOP — scopes are not authorized for this app yet

### Phase 2: Endpoint Migration

**File: `lib/oauth/linkedin.ts` — `getLinkedInAdminPages()`**

Change:
```typescript
const res = await http.get(`${LINKEDIN_API}/organizationAcls`, {
  headers: { Authorization: `Bearer ${accessToken}`, 'LinkedIn-Version': '202304' },
  params: { q: 'roleAssignee', role: 'ADMINISTRATOR', projection: '...', count: 50 },
})
```
to:
```typescript
const res = await http.get(`https://api.linkedin.com/rest/organizationAcls`, {
  headers: {
    Authorization: `Bearer ${accessToken}`,
    'LinkedIn-Version': '202608',
    'X-Restli-Protocol-Version': '2.0.0',
  },
  params: { q: 'roleAssignee', state: 'APPROVED', count: 50 },
})
```

Key changes:
- URL: `/v2/` → `/rest/`
- Remove `role=ADMINISTRATOR` filter (we want ALL publishable roles)
- Add `state=APPROVED` (only show Pages where the role is active)
- Add `X-Restli-Protocol-Version: 2.0.0` header
- Update `LinkedIn-Version` to `202608`

**Page-role filtering:** After fetching, filter in code for roles that permit publishing:
```typescript
const PUBLISHABLE_ROLES = new Set(['ADMINISTRATOR', 'CONTENT_ADMINISTRATOR', 'DIRECT_SPONSORED_CONTENT_POSTER'])
const publishableElements = elements.filter(el => PUBLISHABLE_ROLES.has(el.role))
```

**File: `lib/oauth/linkedin.ts` — `postToLinkedIn()`**

Change from `POST /v2/ugcPosts` to `POST /rest/posts`:
```typescript
const res = await http.post('https://api.linkedin.com/rest/posts', {
  author: params.organizationUrn,
  commentary: params.text,
  visibility: 'PUBLIC',
  distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
  lifecycleState: 'PUBLISHED',
  isReshareDisabledByAuthor: false,
}, {
  headers: {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
    'X-Restli-Protocol-Version': '2.0.0',
    'Linkedin-Version': '202608',
  },
})
```

Return value: `res.headers['x-restli-id']` (same as before, but now returns `urn:li:share:...` or `urn:li:ugcPost:...`).

### Phase 3: Callback Adaptation

**File: `app/api/oauth/linkedin/callback/route.ts`**

The existing `ACCESS_DENIED` catch can remain, but the error message should be updated. The `pages_permissions_required` redirect now correctly indicates the user needs to re-authorize with the new scopes.

For existing connected accounts, the callback needs no change — it already handles the page-selection flow. The key change is that `getLinkedInAdminPages()` will now succeed (returning Pages) instead of throwing `ACCESS_DENIED`.

### Phase 4: Test Updates

**File: `tests/oauth-certification.test.ts`** — Update scope assertion:
```typescript
assert.equal(url.searchParams.get('scope'),
  'openid profile email w_member_social rw_organization_admin w_organization_social')
```

**File: `tests/oauth-redirects.test.ts`** — Remove `w_organization_social` and `r_organization_admin` from the forbidden list. Add verification that these scopes ARE present:
```typescript
for (const required of ['w_organization_social', 'rw_organization_admin']) {
  assert.ok(scope?.includes(required), `required scope ${required} missing`)
}
for (const forbidden of ['offline_access', 'r_organization_admin']) {
  assert.ok(!scope?.includes(forbidden), `unauthorized scope ${forbidden} present`)
}
```

### Phase 5: Reauthorization Flow for Existing Accounts

**Problem:** Existing LinkedIn `SocialAccount` records have tokens that were issued with only `openid profile email w_member_social`. These tokens lack `rw_organization_admin` and `w_organization_social`. The user must re-authorize to get new tokens with the expanded scopes.

**Strategy:**
1. In the accounts page (`app/accounts/page.tsx`), show a banner for LinkedIn accounts connected before the scope change:
   ```
   "Your LinkedIn connection needs to be updated to support Company Page publishing.
    Click 'Reconnect LinkedIn' to grant the additional permissions."
   ```
2. The reconnect flow is the same as the initial connect — clicking the LinkedIn connect button triggers a fresh OAuth flow with the new scopes. The callback upserts the existing `SocialAccount` record (matching on `userId + platform + externalId`).
3. Until reconnected, existing Page accounts continue to work for publishing (their existing tokens still have `w_member_social` — but they need `w_organization_social` for Page publishing). Actually, wait — **existing Page accounts were never connected** because `organizationAcls` always failed with `ACCESS_DENIED`. So there are likely zero LinkedIn Page `SocialAccount` records in production. The reauthorization concern is moot for the initial rollout.

**Verification:** Query the database:
```sql
SELECT COUNT(*) FROM "SocialAccount" WHERE platform = 'LINKEDIN' AND "accountType" = 'PAGE';
```
If count = 0: no reauthorization needed (no Pages were ever connected).
If count > 0: those accounts likely have tokens that already include org scopes (rare edge case) — verify by attempting `getLinkedInAdminPages()` with the stored token.

### Phase 6: Documentation

Update the following files:
- `lib/oauth/linkedin.ts` — Remove the stale comment block (lines 6-19) about org scopes being unauthorized; replace with the new scope set
- `.env.example` — Update LinkedIn scope comments to match actual code
- `app/privacy/page.tsx` — Update the LinkedIn scope list in the privacy policy
- `docs/OAUTH_CERTIFICATION.md` — Update the scope certification table

---

## 5. Risk Assessment

| Risk | Severity | Mitigation |
|---|---|---|
| LinkedIn rejects new scopes at authorization endpoint | HIGH | **Verify before coding** (Phase 1 validation step). If rejected, STOP — cannot proceed. |
| `organizationAcls` `/rest/` endpoint behaves differently than `/v2/` | MEDIUM | Test with a real token before deploying. The `/rest/` endpoint requires `Linkedin-Version` header. |
| Posts API `POST /rest/posts` returns different response shape | LOW | The `x-restli-id` header is consistent across both endpoints. Verify with a test post. |
| Existing users' tokens lack new scopes → pages won't appear until reconnect | LOW | Expected behavior. Users see "connect LinkedIn" flow again. No data loss. |
| `CONTENT_ADMINISTRATOR` role not detected (current filter is ADMINISTRATOR only) | MEDIUM | Phase 2 changes the filter to include all publishable roles. |
| 60-day token expiry without `offline_access` | MEDIUM | Existing limitation. Token refresh is best-effort; users reconnect when tokens expire. Out of scope for this change. |

---

## 6. Files Modified (Implementation)

| File | Change Type | Description |
|---|---|---|
| `lib/oauth/linkedin.ts` | **MODIFY** | Add scopes, migrate endpoints, update version headers, broaden role filter |
| `app/api/oauth/linkedin/callback/route.ts` | **NO CHANGE** | Existing ACCESS_DENIED handling remains correct |
| `app/api/oauth/linkedin/save/route.ts` | **NO CHANGE** | Page save logic unchanged |
| `app/accounts/connect/linkedin/page.tsx` | **NO CHANGE** | Page picker unchanged |
| `lib/publisher.ts` | **NO CHANGE** | LinkedIn publishing route unchanged (still calls `postToLinkedIn`) |
| `lib/token-refresh.ts` | **NO CHANGE** | Token refresh unchanged |
| `tests/oauth-certification.test.ts` | **MODIFY** | Update scope assertions |
| `tests/oauth-redirects.test.ts` | **MODIFY** | Update forbidden scope list |
| `.env.example` | **MODIFY** | Update scope comments |
| `app/privacy/page.tsx` | **MODIFY** | Update scope list in privacy policy |
| `docs/OAUTH_CERTIFICATION.md` | **MODIFY** | Update certification table |

**No schema changes.** No new models. No new columns. The `SocialAccount.pageId` field already stores the organization URN.

**No publishing state machine changes.** The exactly-once claim/finalize flow in `lib/publisher.ts` is platform-agnostic.

---

## 7. Verification Checklist (Post-Implementation)

```
□ OAuth scope verification:
  □ Auth URL contains exactly "openid profile email w_member_social rw_organization_admin w_organization_social"
  □ LinkedIn authorization endpoint shows "Authorize" page (not error)
  □ No unauthorized scopes (offline_access, r_organization_admin) present

□ Page discovery:
  □ Connect LinkedIn → callback fetches Pages (no ACCESS_DENIED)
  □ Page picker shows Pages with correct roles (ADMINISTRATOR, CONTENT_ADMINISTRATOR, DIRECT_SPONSORED_CONTENT_POSTER)
  □ Selected Pages saved as SocialAccount with accountType=PAGE, pageId=urn:li:organization:...

□ Publishing:
  □ Create post targeting a LinkedIn Page → status PENDING
  □ Worker picks up job → calls POST /rest/posts with Linkedin-Version header
  □ Post appears on LinkedIn Page feed
  □ PostTarget status transitions to SUCCESS with externalPostId (urn:li:share:...)
  □ No duplicate posts (exactly-once state machine intact)

□ Token management:
  □ Token expiry handling unchanged (60-day lifecycle)
  □ Token refresh attempts succeed or gracefully fail

□ Tests:
  □ npm run lint:gate passes
  □ tests/oauth-certification.test.ts passes (scope assertion updated)
  □ tests/oauth-redirects.test.ts passes (forbidden list updated)
  □ npm run build passes

□ Production verification:
  □ curl https://postify.applabx.com/api/health → components healthy
  □ Connect LinkedIn via UI → pages appear
  □ Publish test post to a Page → appears on LinkedIn
  □ Verify post on LinkedIn: author = organization, not person
```

---

## 8. Implementation Order

1. **Verify scope acceptance** (manual browser check — MUST PASS before coding)
2. **Update scopes** in `lib/oauth/linkedin.ts` — `getLinkedInAuthUrl()`
3. **Migrate `organizationAcls`** to `/rest/` endpoint with version header
4. **Broaden role filter** to include `CONTENT_ADMINISTRATOR` and `DIRECT_SPONSORED_CONTENT_POSTER`
5. **Migrate `postToLinkedIn`** from `ugcPosts` to `POST /rest/posts`
6. **Update tests** (certification + redirects)
7. **Update docs** (`.env.example`, privacy page, OAuth certification doc)
8. **Run lint + build + tests**
9. **Deploy and verify** against production LinkedIn API

**Stop immediately if:** LinkedIn rejects the new scopes at the authorization endpoint, or if `organizationAcls` returns unexpected errors.
