-- POSTIFY-BRAND-UX-01 (additive follow-up): pin posts to the brand workspace
-- that created them so zero-destination drafts stay brand-scoped and later
-- account reassignment cannot silently move existing posts to another brand.
-- Legacy rows keep brandKey NULL and fall back to target-account membership.

ALTER TABLE "Post" ADD COLUMN "brandKey" TEXT;

CREATE INDEX "Post_userId_brandKey_idx" ON "Post"("userId", "brandKey");

-- Rollback path (manual, only before dependent data writes):
-- DROP INDEX IF EXISTS "Post_userId_brandKey_idx";
-- ALTER TABLE "Post" DROP COLUMN IF EXISTS "brandKey";
