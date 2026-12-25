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
