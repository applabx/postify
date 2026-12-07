-- LinkedIn native video: upload session state and optional video title.
ALTER TABLE "PostTarget" ADD COLUMN "providerUploadState" JSONB;
ALTER TABLE "PostTarget" ADD COLUMN "linkedinVideoTitle" TEXT;
