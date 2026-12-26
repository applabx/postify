-- POSTIFY-HARDENING-01: append-only audit trail for owner-confirmed account
-- brand assignments and the identity-verification evidence supplied by the
-- owner. Additive only: no existing Brand, SocialAccount, AccountInventory,
-- OpenClaw mapping, publication or credential row is modified.

CREATE TABLE "BrandAssignmentAudit" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousBrandId" TEXT,
    "brandId" TEXT,
    "brandKey" TEXT NOT NULL,
    "openclawBrandKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "identityVerified" BOOLEAN NOT NULL DEFAULT false,
    "verificationMethod" TEXT NOT NULL,
    "verificationEvidence" TEXT NOT NULL,
    "verifiedByUserId" TEXT NOT NULL,
    "verifiedByEmail" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'unassigned_admin',
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandAssignmentAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BrandAssignmentAudit_ownerId_accountId_createdAt_idx" ON "BrandAssignmentAudit"("ownerId", "accountId", "createdAt");
CREATE INDEX "BrandAssignmentAudit_ownerId_brandId_createdAt_idx" ON "BrandAssignmentAudit"("ownerId", "brandId", "createdAt");
CREATE INDEX "BrandAssignmentAudit_accountId_idx" ON "BrandAssignmentAudit"("accountId");

-- Deliberately no foreign keys: the audit rows are immutable snapshots and must
-- survive brand, account or user lifecycle changes without being rewritten.

-- Enforce append-only semantics in the database, not just in application code:
-- audit evidence can be inserted and read, but never updated, deleted or
-- truncated by the application role.
CREATE OR REPLACE FUNCTION "BrandAssignmentAudit_append_only"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'BrandAssignmentAudit is append-only; % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "BrandAssignmentAudit_no_update_delete"
BEFORE UPDATE OR DELETE ON "BrandAssignmentAudit"
FOR EACH ROW EXECUTE FUNCTION "BrandAssignmentAudit_append_only"();

CREATE TRIGGER "BrandAssignmentAudit_no_truncate"
BEFORE TRUNCATE ON "BrandAssignmentAudit"
FOR EACH STATEMENT EXECUTE FUNCTION "BrandAssignmentAudit_append_only"();

-- Rollback path (manual, only if no audit evidence must be retained):
-- DROP TABLE IF EXISTS "BrandAssignmentAudit";
-- DROP FUNCTION IF EXISTS "BrandAssignmentAudit_append_only"();
