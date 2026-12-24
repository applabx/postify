-- CreateTable
CREATE TABLE "BrandSuggestionDecision" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "suggestionId" TEXT NOT NULL,
    "proposedBrandKey" TEXT,
    "proposedBrandName" TEXT,
    "decision" TEXT NOT NULL,
    "targetBrandId" TEXT,
    "targetBrandKey" TEXT,
    "targetBrandName" TEXT,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandSuggestionDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Website" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "brandId" TEXT,
    "brandKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "canonicalHostname" TEXT NOT NULL,
    "ga4PropertyId" TEXT,
    "ga4PropertyName" TEXT,
    "ga4AccountName" TEXT,
    "ga4DataStreams" JSONB,
    "reportingTimezone" TEXT NOT NULL DEFAULT 'UTC',
    "reportingCurrency" TEXT NOT NULL DEFAULT 'USD',
    "connectionStatus" TEXT NOT NULL DEFAULT 'unconfigured',
    "availableConversionEvents" JSONB,
    "availableConversionEventsSyncedAt" TIMESTAMP(3),
    "permissionBlockers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "propertyVerifiedAt" TIMESTAMP(3),
    "propertyVerifiedHostnames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessfulSyncAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Website_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebsiteConversionEvent" (
    "id" TEXT NOT NULL,
    "websiteId" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "objectiveLabel" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebsiteConversionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ga4DailyMetric" (
    "id" TEXT NOT NULL,
    "websiteId" TEXT NOT NULL,
    "reportType" TEXT NOT NULL,
    "metricDate" DATE NOT NULL,
    "dimensionKey" TEXT NOT NULL,
    "sessionSource" TEXT NOT NULL DEFAULT '',
    "sessionMedium" TEXT NOT NULL DEFAULT '',
    "sessionCampaign" TEXT NOT NULL DEFAULT '',
    "sessionDefaultChannelGroup" TEXT NOT NULL DEFAULT '',
    "landingPage" TEXT NOT NULL DEFAULT '',
    "deviceCategory" TEXT NOT NULL DEFAULT '',
    "country" TEXT NOT NULL DEFAULT '',
    "utmContent" TEXT NOT NULL DEFAULT '',
    "eventName" TEXT NOT NULL DEFAULT '',
    "metricKey" TEXT NOT NULL,
    "providerMetric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "currency" TEXT,
    "isThresholded" BOOLEAN NOT NULL DEFAULT false,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "Ga4DailyMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ga4SyncState" (
    "id" TEXT NOT NULL,
    "websiteId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "syncFrequencyMinutes" INTEGER NOT NULL DEFAULT 1440,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "cursor" JSONB,
    "backfillStatus" TEXT NOT NULL DEFAULT 'IDLE',
    "backfillWindowStart" TIMESTAMP(3),
    "backfillWindowEnd" TIMESTAMP(3),
    "backfillStartedAt" TIMESTAMP(3),
    "backfillCompletedAt" TIMESTAMP(3),
    "backfillCancelRequestedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ga4SyncState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ga4SyncRun" (
    "id" TEXT NOT NULL,
    "websiteId" TEXT NOT NULL,
    "kind" "AnalyticsSyncKind" NOT NULL DEFAULT 'INCREMENTAL',
    "status" "AnalyticsSyncStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "windowStart" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "recordsFetched" INTEGER NOT NULL DEFAULT 0,
    "rowsWritten" INTEGER NOT NULL DEFAULT 0,
    "httpRequests" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "cursorBefore" TEXT,
    "cursorAfter" TEXT,
    "rateLimitRemaining" INTEGER,
    "rateLimitResetAt" TIMESTAMP(3),
    "metadata" JSONB,

    CONSTRAINT "Ga4SyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ga4Connection" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "googleAccountLabel" TEXT,
    "refreshTokenEncrypted" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenExpiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'connected',
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ga4Connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UtmConfiguration" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "brandKey" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "sourceMode" TEXT NOT NULL DEFAULT 'platform',
    "mediumOrganic" TEXT NOT NULL DEFAULT 'organic_social',
    "mediumPaid" TEXT NOT NULL DEFAULT 'paid_social',
    "campaignDefault" TEXT,
    "includeTerm" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UtmConfiguration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UtmLink" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "brandKey" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "postId" TEXT,
    "postTargetId" TEXT,
    "contentRef" TEXT,
    "articleId" TEXT,
    "campaign" TEXT,
    "utmSource" TEXT NOT NULL,
    "utmMedium" TEXT NOT NULL,
    "utmCampaign" TEXT NOT NULL,
    "utmContent" TEXT NOT NULL,
    "utmTerm" TEXT,
    "originalUrl" TEXT NOT NULL,
    "canonicalUrl" TEXT NOT NULL,
    "taggedUrl" TEXT NOT NULL,
    "canonicalKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UtmLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BrandSuggestionDecision_ownerId_reviewedAt_idx" ON "BrandSuggestionDecision"("ownerId", "reviewedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BrandSuggestionDecision_ownerId_accountId_suggestionId_key" ON "BrandSuggestionDecision"("ownerId", "accountId", "suggestionId");

-- CreateIndex
CREATE INDEX "Website_ownerId_brandId_idx" ON "Website"("ownerId", "brandId");

-- CreateIndex
CREATE INDEX "Website_ownerId_isActive_idx" ON "Website"("ownerId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Website_ownerId_canonicalHostname_key" ON "Website"("ownerId", "canonicalHostname");

-- CreateIndex
CREATE UNIQUE INDEX "Website_ownerId_ga4PropertyId_key" ON "Website"("ownerId", "ga4PropertyId");

-- CreateIndex
CREATE INDEX "WebsiteConversionEvent_websiteId_objectiveLabel_idx" ON "WebsiteConversionEvent"("websiteId", "objectiveLabel");

-- CreateIndex
CREATE UNIQUE INDEX "WebsiteConversionEvent_websiteId_eventName_key" ON "WebsiteConversionEvent"("websiteId", "eventName");

-- CreateIndex
CREATE INDEX "Ga4DailyMetric_website_report_date_idx" ON "Ga4DailyMetric"("websiteId", "reportType", "metricDate");

-- CreateIndex
CREATE INDEX "Ga4DailyMetric_website_date_idx" ON "Ga4DailyMetric"("websiteId", "metricDate");

-- CreateIndex
CREATE INDEX "Ga4DailyMetric_website_report_metric_date_idx" ON "Ga4DailyMetric"("websiteId", "reportType", "metricKey", "metricDate");

-- CreateIndex
CREATE UNIQUE INDEX "Ga4DailyMetric_dimension_metric_key" ON "Ga4DailyMetric"("websiteId", "reportType", "metricDate", "dimensionKey", "metricKey", "providerMetric");

-- CreateIndex
CREATE UNIQUE INDEX "Ga4SyncState_websiteId_key" ON "Ga4SyncState"("websiteId");

-- CreateIndex
CREATE INDEX "Ga4SyncRun_websiteId_startedAt_idx" ON "Ga4SyncRun"("websiteId", "startedAt");

-- CreateIndex
CREATE INDEX "Ga4SyncRun_status_startedAt_idx" ON "Ga4SyncRun"("status", "startedAt");

-- CreateIndex
CREATE INDEX "Ga4SyncRun_startedAt_idx" ON "Ga4SyncRun"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Ga4Connection_ownerId_key" ON "Ga4Connection"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "UtmConfiguration_ownerId_brandKey_key" ON "UtmConfiguration"("ownerId", "brandKey");

-- CreateIndex
CREATE INDEX "UtmLink_owner_content_idx" ON "UtmLink"("ownerId", "utmContent");

-- CreateIndex
CREATE INDEX "UtmLink_owner_platform_created_idx" ON "UtmLink"("ownerId", "platform", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UtmLink_owner_content_canonical_key" ON "UtmLink"("ownerId", "utmContent", "canonicalKey");

-- AddForeignKey
ALTER TABLE "BrandSuggestionDecision" ADD CONSTRAINT "BrandSuggestionDecision_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandSuggestionDecision" ADD CONSTRAINT "BrandSuggestionDecision_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Website" ADD CONSTRAINT "Website_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Website" ADD CONSTRAINT "Website_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebsiteConversionEvent" ADD CONSTRAINT "WebsiteConversionEvent_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ga4DailyMetric" ADD CONSTRAINT "Ga4DailyMetric_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ga4SyncState" ADD CONSTRAINT "Ga4SyncState_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ga4SyncRun" ADD CONSTRAINT "Ga4SyncRun_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ga4Connection" ADD CONSTRAINT "Ga4Connection_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UtmConfiguration" ADD CONSTRAINT "UtmConfiguration_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UtmLink" ADD CONSTRAINT "UtmLink_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
