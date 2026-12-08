-- Bluesky native video: per-destination alt text and aspect-ratio hints.
ALTER TABLE "PostTarget" ADD COLUMN "blueskyVideoAlt" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "blueskyVideoWidth" INTEGER;
ALTER TABLE "PostTarget" ADD COLUMN "blueskyVideoHeight" INTEGER;
