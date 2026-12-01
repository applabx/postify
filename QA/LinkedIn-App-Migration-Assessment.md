# LinkedIn App Migration Assessment — 86q9m9ka37vvqo → 863hycw9euoqgm

**Date:** 2026-09-05
**Status:** READ-ONLY ASSESSMENT — no code changes
**Source app:** `86q9m9ka37vvqo` (Share on LinkedIn + OpenID Connect only)
**Target app:** `863hycw9euoqgm` (Community Management API Standard Tier)

---

## 0. BLOCKER — Client ID Validation

### Probe Result

```
GET https://www.linkedin.com/oauth/v2/authorization?client_id=863hycw9euoqgm&...
→ "The passed in client_id is invalid "863hycw9euoqgm""
```

LinkedIn rejects `863hycw9euoqgm` as an invalid client ID. This was tested with:
- All 6 scopes: `invalid`
- Base scopes only (`openid profile email`): `invalid`
- Every character-substitution variant: all `invalid`

The old app `86q9m9ka37vvqo` returns the login page correctly (confirmed this session).

**STOP GATE:** Before any migration proceeds, verify in the LinkedIn Developer Portal (`https://developer.linkedin.com`) that:
1. The app "AppLabx Posting App" exists and has Client ID exactly `863hycw9euoqgm`
2. The app has OAuth 2.0 configured with a valid redirect URI
3. The app has the Community Management API product approved
4. If the client ID is different, provide the correct one and re-run this verification

---

## 1. Scope Analysis — What the New App Must Provide

### Current Production Scopes (app 86q9m9ka37vvqo)

| Scope | Status | Purpose |
|---|---|---|
| `openid` | ✅ Authorized | OIDC authentication |
| `profile` | ✅ Authorized | User name/picture |
| `email` | ✅ Authorized | Account association |
| `w_member_social` | ✅ Authorized | Personal profile publishing |

### Required for Company Page Publishing (new app)

| Scope | Purpose | Dependency |
|---|---|---|
| `rw_organization_admin` | List Pages via `organizationAcls` | Community Management API |
| `w_organization_social` | Publish to Company Pages via `POST /rest/posts` | Community Management API |

### Minimum Combined Scope Set

```
openid profile email w_member_social rw_organization_admin w_organization_social
```

### Does the New App Also Need OpenID Connect and Share on LinkedIn?

**Yes, both are required.** Postify uses:

| Product | Scopes Used | Postify Feature |
|---|---|---|
| Sign In with LinkedIn using OpenID Connect | `openid`, `profile`, `email` | OAuth flow: user identification, profile fetch (`GET /v2/userinfo`), account linking |
| Share on LinkedIn | `w_member_social` | Personal profile publishing (existing) |
| Community Management API | `rw_organization_admin`, `w_organization_social` | Page discovery + Company Page publishing (new) |

**If the new app does NOT have OpenID Connect and Share on LinkedIn enabled**, the existing OAuth flow will break — users won't be able to connect LinkedIn at all (the callback won't get a profile, and the `userinfo` endpoint won't return data).

**Action required:** In the LinkedIn Developer Portal, verify the new app has ALL THREE products:
1. ✅ Sign In with LinkedIn using OpenID Connect
2. ✅ Share on LinkedIn
3. ✅ Community Management API (Standard Tier)

If any are missing, request them BEFORE migration.

---

## 2. Every Environment Variable Change

### Production (Coolify)

| Variable | Current Value | New Value | Where |
|---|---|---|---|
| `LINKEDIN_CLIENT_ID` | `86q9m9ka37vvqo` | `863hycw9euoqgm` (once verified) | Coolify UI → web app Environment |
| `LINKEDIN_CLIENT_SECRET` | `<REDACTED — rotate in LinkedIn Developer Portal>` | New app's client secret | Coolify UI → web app Environment |

**Both variables must change atomically.** If only `CLIENT_ID` changes, the code exchange will fail (client_id/client_secret mismatch → 401 from LinkedIn).

### Worker Instances

The same `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` must be set on both `postify-worker-1` and `postify-worker-2` environments. Workers don't initiate OAuth, but the env vars must be present for `lib/env.ts` startup validation (the `linkedin` platform requirement check).

### Local Development (.env)

```
LINKEDIN_CLIENT_ID="863hycw9euoqgm"     # was 86q9m9ka37vvqo
LINKEDIN_CLIENT_SECRET="<new secret>"    # was <REDACTED — rotate in LinkedIn Developer Portal>
```

### .env.example

Update the comments to reflect the new scope requirements (currently lists stale scopes).

---

## 3. OAuth Redirect URI

The redirect URI is **the same for both apps**:

```
https://postify.applabx.com/api/oauth/linkedin/callback
```

This must be registered as an authorized redirect URI in the new app's LinkedIn Developer Portal settings. If it's not registered, LinkedIn will reject the callback with `redirect_uri_mismatch`.

**Action required:** In the new app's Auth settings, add:
```
https://postify.applabx.com/api/oauth/linkedin/callback
```

---

## 4. Token/Client Credential Dependencies

### Token Exchange

`lib/oauth/linkedin.ts` — `exchangeLinkedInCode()`:
```typescript
const params = new URLSearchParams({
  grant_type: 'authorization_code',
  code,
  redirect_uri: redirectUri,
  client_id: process.env.LINKEDIN_CLIENT_ID!,    // ← changes
  client_secret: process.env.LINKEDIN_CLIENT_SECRET!, // ← changes
})
```

**Impact:** This is the ONLY place tokens are exchanged. After the env var change, all new tokens will be issued by app `863hycw9euoqgm`. No code change needed — the env vars are read at runtime.

### Token Refresh

`lib/token-refresh.ts` — `refreshLinkedInToken()`:
```typescript
const params = new URLSearchParams({
  grant_type: 'refresh_token',
  refresh_token: refreshToken,
  client_id: process.env.LINKEDIN_CLIENT_ID!,    // ← changes
  client_secret: process.env.LINKEDIN_CLIENT_SECRET!, // ← changes
})
```

**Impact:** Refresh tokens are app-specific. Tokens issued by app `86q9m9ka37vvqo` CANNOT be refreshed by app `863hycw9euoqgm`. All existing LinkedIn tokens become invalid for refresh after migration.

### Existing Token Lifecycle

| Scenario | Impact |
|---|---|
| Token not expired + no refresh token | Continues working until expiry (~60 days), then user must reconnect |
| Token not expired + has refresh token | Refresh will FAIL (wrong app credentials) → token marked expired → user reconnect prompt |
| Token already expired | Already shows reconnect prompt → no change |

**All existing LinkedIn connected accounts will eventually need reauthorization** because:
1. Refresh tokens from app `86q9m9ka37vvqo` are invalid for app `863hycw9euoqgm`
2. Tokens expire in 60 days maximum
3. After migration, the fastest path is to proactively prompt reconnection

---

## 5. Existing-User Reauthorization Consequence

### Current State

Query to check:
```sql
SELECT COUNT(*), "accountType" FROM "SocialAccount"
WHERE platform = 'LINKEDIN' GROUP BY "accountType";
```

Based on the current integration (org scopes always rejected), there are likely:
- N personal accounts (`accountType = 'PERSONAL'`)
- 0 Page accounts (`accountType = 'PAGE'`)

### After Migration

**Every connected LinkedIn account needs reauthorization** because:
1. The OAuth `client_id` changes → tokens are app-scoped
2. Existing tokens were issued by app `86q9m9ka37vvqo` → app `863hycw9euoqgm` cannot use them
3. Refresh will fail → token expires → reconnect prompt

### Reauthorization UX

Users will see:
1. Their LinkedIn connection shows as "expired" or "needs reconnect"
2. They click "Reconnect LinkedIn"
3. LinkedIn authorization screen appears (now with 6 scopes including org scopes)
4. If the user administers Pages, the Page picker appears
5. Selected Pages are saved as `SocialAccount` records

**No data loss:** Posts, schedules, and history are tied to the `PostTarget` and `Post` models, not to the token. Reconnecting creates new tokens for the same `SocialAccount` records.

---

## 6. LinkedIn Page Association Consideration

### Current Behavior

The callback calls `getLinkedInAdminPages()` which queries `organizationAcls` for Pages where the user has `ADMINISTRATOR` role. With the new app and scopes:

1. `rw_organization_admin` scope → `organizationAcls` succeeds
2. User sees their admin Pages in the picker
3. Selected Pages stored with `accountType = 'PAGE'`, `pageId = urn:li:organization:{id}`

### Role Filtering

The current filter is `role=ADMINISTRATOR` only. For the Community Management API, three roles can publish:

| Role | Can Publish | Currently Detected |
|---|---|---|
| `ADMINISTRATOR` | ✅ | ✅ |
| `CONTENT_ADMINISTRATOR` | ✅ | ❌ (missed) |
| `DIRECT_SPONSORED_CONTENT_POSTER` | ✅ | ❌ (missed) |

**The migration assessment from `QA/LinkedIn-Community-Management-Audit.md` already identifies this as gap G4.** The scope migration and the role-filter broadening should be implemented together.

---

## 7. Privacy Policy Requirement

`app/privacy/page.tsx` (lines 148-171) currently states:

> When you connect LinkedIn, Postify requests the following OAuth 2.0 scopes: openid, profile, email, w_member_social. LinkedIn Company Page access is handled through LinkedIn's Page management APIs...

**Must update** to reflect the new scopes:
- Add `rw_organization_admin` with description: "List the LinkedIn Pages you administer"
- Add `w_organization_social` with description: "Publish posts to LinkedIn Company Pages on your behalf"
- Update the "until that approval is granted" language (approval IS now granted)

---

## 8. Tests That Must Change

| Test File | Current Assertion | Required Change |
|---|---|---|
| `tests/oauth-certification.test.ts` | `assert.equal(scope, 'openid profile email w_member_social')` | Update to `'openid profile email w_member_social rw_organization_admin w_organization_social'` |
| `tests/oauth-redirects.test.ts` | `assert.equal(scope, 'openid profile email w_member_social')` + forbidden list includes `w_organization_social` | Update scope assertion + remove `w_organization_social` from forbidden, add as required |

---

## 9. Documentation Changes

| Document | Current Content | Required Change |
|---|---|---|
| `lib/oauth/linkedin.ts` | Comment block (lines 6-19) documents old scope probe with `86q9m9ka37vvqo` | Update to new app + new scopes |
| `.env.example` | Lists stale scopes in comments | Update to match actual scope set |
| `app/privacy/page.tsx` | Lists 4 scopes | Add `rw_organization_admin` + `w_organization_social` |
| `docs/OAUTH_CERTIFICATION.md` | Table says "LinkedIn: `openid profile email w_member_social` only" | Update scope set |
| `docs/LINKEDIN_COMMUNITY_API_REVIEW.md` | Checklist says `scope=openid profile email w_member_social` | Update to 6 scopes |
| `docs/LINKEDIN_REVIEW.md` | "Scope note" says org scopes are not authorized | Update to reflect they ARE now authorized |
| `AGENTS.md` | Line 238 references `86q9m9ka37vvqo` in probe context | Update to new app ID |
| `QA/LinkedIn-Community-Management-Audit.md` | References old app | Update app reference |
| `README.md` | Line 77: redirect URI setup instructions | No change needed (URI is the same) |

---

## 10. Production Configuration Change Sequence

| Step | Action | Environment | Risk |
|---|---|---|---|
| 1 | Verify new app has OpenID Connect + Share on LinkedIn + Community Management API | LinkedIn Dev Portal | **STOP if missing** |
| 2 | Verify redirect URI `https://postify.applabx.com/api/oauth/linkedin/callback` is registered | LinkedIn Dev Portal | **STOP if missing** |
| 3 | Verify client ID `863hycw9euoqgm` is valid (authorization probe) | LinkedIn endpoint | **STOP if invalid** |
| 4 | Update `LINKEDIN_CLIENT_ID` in Coolify web app environment | Coolify UI | Brief restart |
| 5 | Update `LINKEDIN_CLIENT_SECRET` in Coolify web app environment | Coolify UI | Brief restart |
| 6 | Update same vars in worker-1 and worker-2 environments | Coolify UI | Worker restart |
| 7 | Deploy new code with updated scopes + endpoint migrations | Coolify auto-deploy | **STOP on any error** |
| 8 | Verify `/api/health` returns healthy | Production | **STOP if unhealthy** |
| 9 | Connect LinkedIn via UI → verify Page discovery works | Production | **STOP if pages don't appear** |
| 10 | Publish test post to a Company Page | Production | **STOP if publish fails** |

---

## 11. Rollback Strategy

### Immediate Rollback (< 5 min)

If the migration fails at any step:

1. **Coolify UI → web app → Environment:**
   - Revert `LINKEDIN_CLIENT_ID` to `86q9m9ka37vvqo`
   - Revert `LINKEDIN_CLIENT_SECRET` to `<REDACTED — rotate in LinkedIn Developer Portal>`
2. **Coolify UI → worker-1, worker-2 → Environment:** Same revert
3. **Deploy/restart** web and workers
4. **Verify** `/api/health` is healthy
5. **Verify** LinkedIn connect works with old scopes

### Code Rollback

If the code changes cause issues:
1. `git revert` the scope/endpoint commit
2. Push to master → Coolify auto-deploys
3. Revert env vars as above

### Post-Rollback

- Old tokens from app `86q9m9ka37vvqo` that haven't expired still work
- Users who reconnected during the failed migration need to reconnect again with the old app
- No data loss (posts, schedules, history unaffected)

---

## 12. STOP Gates

| Gate | Condition | Action if Failed |
|---|---|---|
| G1 | New client ID `863hycw9euoqgm` is valid on LinkedIn auth endpoint | **HALT.** Verify app exists in LinkedIn Dev Portal. |
| G2 | New app has OpenID Connect product enabled | **HALT.** Request product in LinkedIn Dev Portal. |
| G3 | New app has Share on LinkedIn product enabled | **HALT.** Request product in LinkedIn Dev Portal. |
| G4 | New app has Community Management API (Standard Tier) approved | **HALT.** Complete LinkedIn app review process. |
| G5 | Redirect URI `https://postify.applabx.com/api/oauth/linkedin/callback` is registered | **HALT.** Add in LinkedIn Dev Portal Auth settings. |
| G6 | All 6 scopes accepted at authorization endpoint (no `unauthorized_scope_error`) | **HALT.** Scopes not yet provisioned on the app. |
| G7 | `/api/health` returns healthy after env var change | **ROLLBACK.** Revert to old client ID/secret. |
| G8 | LinkedIn connect succeeds → Page picker shows Pages | **INVESTIGATE.** Check scope grant, token exchange, orgAcls call. |
| G9 | Test post publishes to a Company Page | **INVESTIGATE.** Check Posts API call, version header, role. |

---

## 13. Summary — What Changes, What Doesn't

### Changes

| Category | Count | Files |
|---|---|---|
| Environment variables | 2 vars × 3 services (web, worker-1, worker-2) | Coolify UI |
| Source code (scopes + endpoints) | 1 file | `lib/oauth/linkedin.ts` |
| Tests | 2 files | `tests/oauth-certification.test.ts`, `tests/oauth-redirects.test.ts` |
| Documentation | 8+ files | See §9 |
| User impact | All existing LinkedIn connections need reauthorization | — |

### Does NOT Change

| Category | Reason |
|---|---|
| Publishing state machine | Platform-agnostic, works with any token |
| Database schema | `SocialAccount` model unchanged |
| OAuth callback flow | Same 4-step flow, just succeeds now |
| Page picker UI | Already built, was blocked by missing scopes |
| Token encryption | Same AES-256-GCM |
| Redirect URI | Same for both apps |
| Worker architecture | Same digest, same entrypoint |
| Other platforms | Meta, Twitter, Pinterest, Tumblr, Bluesky unaffected |

---

## 14. Answer to Specific Questions

**Does the new app need OpenID Connect?**
Yes. Postify uses `GET /v2/userinfo` (OIDC endpoint) to fetch the user's profile during OAuth. Without OpenID Connect, the callback cannot identify the user.

**Does the new app need Share on LinkedIn?**
Yes. Postify uses `w_member_social` for personal profile publishing. Without it, the scope set is incomplete and the authorization request may behave differently.

**Should those products be requested before migration?**
Yes, absolutely. All three products must be active on the new app before migration begins. If any is missing, the OAuth flow will break.

**Minimum scopes for personal-profile publishing?**
`openid profile email w_member_social`

**Minimum scopes for Company Page publishing?**
`openid profile email w_member_social rw_organization_admin w_organization_social`

**Combined minimum?**
`openid profile email w_member_social rw_organization_admin w_organization_social` (all 6)
