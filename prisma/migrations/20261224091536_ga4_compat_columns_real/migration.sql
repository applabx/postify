-- AlterTable
ALTER TABLE "Website" ADD COLUMN     "ga4Compatibility" JSONB,
ADD COLUMN     "ga4CompatibilityCheckedAt" TIMESTAMP(3);
