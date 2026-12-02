-- Per-destination content override (nullable, additive; safe for older code).
ALTER TABLE "PostTarget" ADD COLUMN "content" TEXT;
