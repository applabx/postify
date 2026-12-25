-- POSTIFY-BRAND-UX-01: additive brand workspace metadata and onboarding inventory fields.
-- No existing rows, keys, account mappings, credentials or publishing data are deleted or rewritten.

ALTER TABLE "Brand"
  ADD COLUMN "logoUrl" TEXT,
  ADD COLUMN "website" TEXT,
  ADD COLUMN "blogSource" TEXT,
  ADD COLUMN "primaryColor" TEXT NOT NULL DEFAULT '#7c6eff',
  ADD COLUMN "brandVoice" TEXT,
  ADD COLUMN "defaultHashtags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "isFavorite" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "archivedAt" TIMESTAMP(3);

CREATE INDEX "Brand_ownerId_isArchived_sortOrder_idx" ON "Brand"("ownerId", "isArchived", "sortOrder");

ALTER TABLE "AccountInventory"
  ADD COLUMN "connectionStatus" TEXT NOT NULL DEFAULT 'connect_available',
  ADD COLUMN "blockerMessage" TEXT;

-- Rollback path (manual, only before any dependent data writes):
-- DROP INDEX IF EXISTS "Brand_ownerId_isArchived_sortOrder_idx";
-- ALTER TABLE "AccountInventory" DROP COLUMN IF EXISTS "blockerMessage", DROP COLUMN IF EXISTS "connectionStatus";
-- ALTER TABLE "Brand" DROP COLUMN IF EXISTS "archivedAt", DROP COLUMN IF EXISTS "isArchived", DROP COLUMN IF EXISTS "sortOrder",
--   DROP COLUMN IF EXISTS "isFavorite", DROP COLUMN IF EXISTS "defaultHashtags", DROP COLUMN IF EXISTS "brandVoice",
--   DROP COLUMN IF EXISTS "primaryColor", DROP COLUMN IF EXISTS "blogSource", DROP COLUMN IF EXISTS "website", DROP COLUMN IF EXISTS "logoUrl";
