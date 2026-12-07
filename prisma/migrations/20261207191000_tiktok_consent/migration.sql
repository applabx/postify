-- TikTok: persist the creator-consent confirmation recorded by the composer.
ALTER TABLE "PostTarget" ADD COLUMN "tiktokConsent" BOOLEAN;
