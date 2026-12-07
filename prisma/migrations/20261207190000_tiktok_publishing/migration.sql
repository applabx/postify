-- TikTok Content Posting API: platform enum, granted scopes, destination settings.
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'TIKTOK';

ALTER TABLE "SocialAccount" ADD COLUMN "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "PostTarget" ADD COLUMN "tiktokDelivery" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokPrivacy" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokCommentDisabled" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokDuetDisabled" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokStitchDisabled" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokCoverTimestampMs" INTEGER;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokBrandContent" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokBrandOrganic" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "tiktokAigc" BOOLEAN;
