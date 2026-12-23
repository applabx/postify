-- Prospective Telegram channel publication tracking using official Bot API
-- channel_post / edited_channel_post webhook updates. Additive-only schema:
-- rollback is to drop these four tables after removing the code paths.

CREATE TABLE "TelegramBotTracker" (
    "id" TEXT NOT NULL,
    "providerBotId" TEXT NOT NULL,
    "webhookSecretHash" TEXT NOT NULL,
    "webhookUrl" TEXT NOT NULL,
    "allowedUpdates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "firstUpdateId" BIGINT,
    "lastUpdateId" BIGINT,
    "lastUpdateReceivedAt" TIMESTAMP(3),
    "lastHealthCheckAt" TIMESTAMP(3),
    "healthStatus" TEXT,
    "healthError" TEXT,
    "webhookUrlMatches" BOOLEAN,
    "allowedUpdatesComplete" BOOLEAN,
    "pendingUpdateCount" INTEGER,
    "lastErrorDate" TIMESTAMP(3),
    "lastErrorMessage" TEXT,
    "lastSynchronizationErrorDate" TIMESTAMP(3),
    "maxConnections" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramBotTracker_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TelegramChannelTracking" (
    "id" TEXT NOT NULL,
    "botTrackerId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "providerChatId" TEXT NOT NULL,
    "providerUsername" TEXT,
    "trackingStartedAt" TIMESTAMP(3) NOT NULL,
    "baselineComplete" BOOLEAN NOT NULL DEFAULT false,
    "baselineConfirmedAt" TIMESTAMP(3),
    "baselineConfirmedBy" TEXT,
    "baselineNote" TEXT,
    "lastUpdateId" BIGINT,
    "lastPostAt" TIMESTAMP(3),
    "lastPostReceivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramChannelTracking_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TelegramChannelPost" (
    "id" TEXT NOT NULL,
    "channelTrackingId" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "latestUpdateId" BIGINT NOT NULL,
    "postedAt" TIMESTAMP(3),
    "editedAt" TIMESTAMP(3),
    "caption" TEXT,
    "linkUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mediaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mediaType" TEXT,
    "mediaGroupId" TEXT,
    "authorSignature" TEXT,
    "isServiceMessage" BOOLEAN NOT NULL DEFAULT false,
    "firstReceivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReceivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updateCount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramChannelPost_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TelegramUpdateReceipt" (
    "id" TEXT NOT NULL,
    "botTrackerId" TEXT NOT NULL,
    "updateId" BIGINT NOT NULL,
    "updateType" TEXT NOT NULL,
    "providerChatId" TEXT,
    "providerMessageId" TEXT,
    "channelTrackingId" TEXT,
    "outcome" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramUpdateReceipt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TelegramBotTracker_providerBotId_key" ON "TelegramBotTracker"("providerBotId");
CREATE UNIQUE INDEX "TelegramBotTracker_webhookSecretHash_key" ON "TelegramBotTracker"("webhookSecretHash");
CREATE UNIQUE INDEX "TelegramChannelTracking_socialAccountId_key" ON "TelegramChannelTracking"("socialAccountId");
CREATE UNIQUE INDEX "TelegramChannelTracking_botTrackerId_providerChatId_key" ON "TelegramChannelTracking"("botTrackerId", "providerChatId");
CREATE INDEX "TelegramChannelTracking_socialAccountId_idx" ON "TelegramChannelTracking"("socialAccountId");
CREATE UNIQUE INDEX "TelegramChannelPost_channelTrackingId_providerMessageId_key" ON "TelegramChannelPost"("channelTrackingId", "providerMessageId");
CREATE INDEX "TelegramChannelPost_channelTrackingId_postedAt_idx" ON "TelegramChannelPost"("channelTrackingId", "postedAt");
CREATE UNIQUE INDEX "TelegramUpdateReceipt_botTrackerId_updateId_key" ON "TelegramUpdateReceipt"("botTrackerId", "updateId");
CREATE INDEX "TelegramUpdateReceipt_botTrackerId_receivedAt_idx" ON "TelegramUpdateReceipt"("botTrackerId", "receivedAt");

ALTER TABLE "TelegramChannelTracking" ADD CONSTRAINT "TelegramChannelTracking_botTrackerId_fkey" FOREIGN KEY ("botTrackerId") REFERENCES "TelegramBotTracker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramChannelTracking" ADD CONSTRAINT "TelegramChannelTracking_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramChannelPost" ADD CONSTRAINT "TelegramChannelPost_channelTrackingId_fkey" FOREIGN KEY ("channelTrackingId") REFERENCES "TelegramChannelTracking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramUpdateReceipt" ADD CONSTRAINT "TelegramUpdateReceipt_botTrackerId_fkey" FOREIGN KEY ("botTrackerId") REFERENCES "TelegramBotTracker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
