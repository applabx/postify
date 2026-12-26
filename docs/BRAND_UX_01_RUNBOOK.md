# POSTIFY-BRAND-UX-01 — Deployment & Backfill Runbook

## What ships
- Additive migration `20261226120000_brand_ux_01` (Brand settings/archive metadata, AccountInventory onboarding fields). No existing rows are dropped or rewritten.
- Idempotent backfill `scripts/backfill-brand-ux-01.mjs`, copied into the runtime image as `/app/backfill-brand-ux-01.mjs`.
- `docker-entrypoint.sh` runs `prisma migrate deploy`, then runs the backfill automatically before starting the server **when `POSTIFY_INTERNAL_BRANDS` is configured**, and refuses to start if the backfill fails.

## Pre-deployment checklist
1. Trigger or confirm a fresh Coolify database backup of `postify-db` (`mokffvpqs75w6cg3ixyxxzuq`) and record its successful execution UUID/size. Coolify API: `PATCH /api/v1/databases/{db}/backups/{backupUuid}` with `{"backup_now": true}`.
2. Capture a read-only pre-deployment snapshot for reconciliation (counts and account/token hashes) before merge/deploy. The migration is additive, so a code-only rollback does not require a DB restore; restore from the verified backup only for disaster recovery.
3. Confirm `POSTIFY_INTERNAL_BRANDS` and `POSTIFY_INTERNAL_SERVICE_SECRET` are present in the application environment (they are required for OpenClaw mappings; the backfill refuses to run without `POSTIFY_INTERNAL_BRANDS`).

## What runs automatically on container start
```sh
node ./node_modules/prisma/build/index.js migrate deploy
node ./backfill-brand-ux-01.mjs   # when POSTIFY_INTERNAL_BRANDS is set
exec node server.js
```
Backfill behaviour:
- Persists a `Brand` row per valid OpenClaw key (immutable key unchanged, owner resolved case-insensitively, no duplicate keys, no changes to `POSTIFY_INTERNAL_BRANDS` or `SocialAccount` credentials/history).
- Fills missing brand defaults (logo/website/blog/colour/voice/hashtags/sortOrder) while preserving any owner-customised values.
- Links existing connected `AccountInventory` rows to the owning brand (`brandId`) only from authoritative OpenClaw account mappings. Personal/unclassified accounts are never assigned.
- Seeds known AppLabx/9cv9 onboarding/blocker candidates as unlinked inventory rows (no `SocialAccount` is created, no provider state changes). Re-runs never overwrite existing candidate rows.
- Exits non-zero (blocking startup) if the allowlist is missing/empty/invalid, has no valid entries, or references an owner account that does not exist.

## Manual run / verification inside the container
```sh
node ./backfill-brand-ux-01.mjs
```
Expected JSON summary keys: `brandsCreated`/`brandsExisting` (covering all OpenClaw keys), `inventoryLinked`, `candidatesCreated`/`candidatesExisting`, and `reconciliation` (`totalAccounts`, `authoritativeMappedAccounts`, `explicitlyAssignedUnmappedAccounts`, `unclassifiedAccounts`, `persistedBrands`, `persistedBrandKeys`). Re-running immediately must produce `inventoryLinked: 0`, `candidatesCreated: []`, and no duplicate brands.

## Post-deployment verification (no test posts)
1. `GET https://postify.applabx.com/api/health` → `status: ok`, commit matches release SHA.
2. Owner-scoped `GET /api/brands/portfolio` → persisted Brands for all OpenClaw keys, correct reconciliation metrics (32 accounts / 29 mapped / 3 unassigned, 18 9cv9 operational destinations, AppLabx awaiting live acceptance), no duplicate keys.
3. `GET /api/accounts?brand=9cv9` → 18 accounts; `GET /api/accounts?brand=applabx` → 1 LinkedIn awaiting live acceptance + onboarding candidates.
4. `GET /api/accounts?unassigned=1` → 3 unclassified accounts remain unassigned.
5. Confirm `SocialAccount` credential/token hashes and post/target counts match the pre-deployment snapshot.
6. Do **not** publish any post during verification.

## Rollback
- Code rollback: redeploy the previous release (`9e1d63b` or the previous image digest). The additive columns are ignored by the old code, so no schema rollback is required.
- If a schema rollback is required before dependent data writes, the down SQL is documented at the bottom of `prisma/migrations/20261226120000_brand_ux_01/migration.sql` (drop only the new columns/index).
- Archiving a brand preserves accounts, history, approvals, jobs and mappings; pending publications for archived brands are blocked at dispatch time with a definitive failure and never auto-run when reactivated.

## POSTIFY-HARDENING-01 (identity-verification evidence + assignment audit)

### What ships
- Additive migration `20261227090000_brand_assignment_audit` creates the append-only `BrandAssignmentAudit` table and three indexes. It adds no foreign keys, so brand/account/user lifecycle changes never rewrite or delete evidence, and it adds database triggers rejecting `UPDATE`, `DELETE` and `TRUNCATE` on audit rows. No existing Brand, SocialAccount, AccountInventory, OpenClaw mapping, publication or credential row is rewritten.
- Server enforcement: assigning or unassigning a connected `SocialAccount` through `/api/brands/assign` or the linked-account paths of `/api/account-inventory` and `/api/account-inventory/[id]` requires `identityVerified: true` plus human-readable `verificationEvidence` (8–500 characters). Unlinked inventory-only changes do not require identity evidence. Rejected requests write nothing.
- Brand-suggestion approvals reuse the same audited assignment path with source `brand_suggestion_review` and method `owner_suggestion_review`.
- Archived brands are rejected with `409 brand_archived` on brand-management and inventory assignment paths, and excluded from inventory assignable-brand options.
- Read-only audit query: `GET /api/brands/assignments` (session owner only; optional `accountId`, `brandId`, `limit` 1–100). It returns evidence and owner/brand/account snapshots, never OAuth credentials.
- `docker-entrypoint.sh` now refuses to start when `POSTIFY_INTERNAL_BRANDS` is set but `/app/backfill-brand-ux-01.mjs` is missing, rather than silently skipping the backfill.

### Pre-deployment
1. Trigger/confirm a fresh Coolify PostgreSQL backup for `mokffvpqs75w6cg3ixyxxzuq` and record its successful execution UUID/size.
2. Capture the read-only pre-deploy snapshot (counts, token/credential hash, inventory-link hash, publication/target hash, last migration). The production migration should be the only new migration after `20261226130000_brand_ux_post_brand`.
3. Confirm the existing pipeline CI gates pass on the hardening branch. Do not publish any post or create artificial social content for verification.

### Deploy / verify
1. Deploy through the normal pipeline/merge path; startup runs `prisma migrate deploy` before serving traffic. Confirm migration `20261227090000_brand_assignment_audit` applies and the container becomes healthy.
2. `GET /api/health` must return `status: ok` and the deployed commit SHA.
3. Compare the production snapshot with the pre-deploy snapshot: brand/account/inventory/post/target counts and credential/inventory/publication hashes must match; the 3 unclassified accounts must remain unassigned; no new publications may appear.
4. Run local/isolated checks for the identity gate: rejected requests create no audit rows; an accepted assignment persists the evidence snapshot; `GET /api/brands/assignments` is owner-scoped and excludes tokens; inventory linked-account move without evidence returns `identity_verification_required`; archived-brand assignment returns `brand_archived`.
5. `GET /api/brands/assignments` on production should be `200` with `total: 0` immediately after deploy (no test assignments were made in production).

### Rollback
- Code rollback: redeploy the previous release (`b8384f4`). The old code ignores `BrandAssignmentAudit`; its table can remain without affecting the old release. Revert migration only if required.
- If the audit table itself must be removed and no audit evidence needs retention, run:
  ```sql
  DROP TABLE IF EXISTS "BrandAssignmentAudit";
  DROP FUNCTION IF EXISTS "BrandAssignmentAudit_append_only"();
  ```
  Never drop the table while audit evidence must be retained. There is no destructive schema change in this migration.
