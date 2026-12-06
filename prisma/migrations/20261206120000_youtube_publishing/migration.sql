-- YouTube publishing: platform enum plus per-target video metadata and upload state.
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'YOUTUBE';

ALTER TABLE "PostTarget" ADD COLUMN "youtubeTitle" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "youtubeDescription" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "youtubeTags" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "PostTarget" ADD COLUMN "youtubeCategoryId" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "youtubePrivacy" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "youtubeMadeForKids" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "youtubeSynthetic" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "youtubeThumbnailUrl" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "youtubePlaylistId" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "externalStatus" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "resumableUploadUri" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "resumableUploadOffset" INTEGER;
