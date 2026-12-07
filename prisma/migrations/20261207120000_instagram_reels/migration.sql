-- Instagram Reels: persist the media container and supported Reels settings.
ALTER TABLE "PostTarget" ADD COLUMN "providerContainerId" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "instagramShareToFeed" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN "instagramCoverUrl" TEXT;
