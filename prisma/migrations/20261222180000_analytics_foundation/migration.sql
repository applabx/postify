-- CreateEnum
CREATE TYPE "AnalyticsSyncStatus" AS ENUM ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "AnalyticsSyncKind" AS ENUM ('INCREMENTAL', 'BACKFILL', 'MANUAL');

-- AlterTable
ALTER TABLE "SocialAccount" ADD COLUMN     "brandId" TEXT;

-- CreateTable
CREATE TABLE "Brand" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Brand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountMetricSnapshot" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "metricKey" TEXT NOT NULL,
    "providerMetric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "snapshotDate" DATE NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL DEFAULT 'PROVIDER',
    "isEstimated" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,

    CONSTRAINT "AccountMetricSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetricDailyAggregate" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "metricKey" TEXT NOT NULL,
    "providerMetric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "metricDate" DATE NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL DEFAULT 'PROVIDER',
    "isEstimated" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,

    CONSTRAINT "MetricDailyAggregate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsContent" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "postTargetId" TEXT,
    "providerContentId" TEXT NOT NULL,
    "providerUrl" TEXT,
    "caption" TEXT,
    "mediaType" TEXT,
    "publishedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'HISTORICAL',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "AnalyticsContent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentMetricSnapshot" (
    "id" TEXT NOT NULL,
    "contentId" TEXT NOT NULL,
    "metricKey" TEXT NOT NULL,
    "providerMetric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "snapshotDate" DATE NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'PROVIDER',
    "isEstimated" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,

    CONSTRAINT "ContentMetricSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsSyncState" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "syncFrequencyMinutes" INTEGER NOT NULL DEFAULT 360,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "cursor" JSONB,
    "historyStartAt" TIMESTAMP(3),
    "backfillCompletedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsSyncState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsSyncRun" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "kind" "AnalyticsSyncKind" NOT NULL DEFAULT 'INCREMENTAL',
    "status" "AnalyticsSyncStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "windowStart" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "recordsFetched" INTEGER NOT NULL DEFAULT 0,
    "snapshotsWritten" INTEGER NOT NULL DEFAULT 0,
    "httpRequests" INTEGER NOT NULL DEFAULT 0,
    "cursorBefore" TEXT,
    "cursorAfter" TEXT,
    "rateLimitRemaining" INTEGER,
    "rateLimitResetAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "metadata" JSONB,

    CONSTRAINT "AnalyticsSyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Brand_key_key" ON "Brand"("key");

-- CreateIndex
CREATE INDEX "Brand_ownerId_idx" ON "Brand"("ownerId");

-- CreateIndex
CREATE INDEX "AccountMetricSnapshot_socialAccountId_snapshotDate_idx" ON "AccountMetricSnapshot"("socialAccountId", "snapshotDate");

-- CreateIndex
CREATE INDEX "AccountMetricSnapshot_metricKey_snapshotDate_idx" ON "AccountMetricSnapshot"("metricKey", "snapshotDate");

-- CreateIndex
CREATE INDEX "AccountMetricSnapshot_snapshotDate_idx" ON "AccountMetricSnapshot"("snapshotDate");

-- CreateIndex
CREATE UNIQUE INDEX "AccountMetricSnapshot_socialAccountId_metricKey_snapshotDat_key" ON "AccountMetricSnapshot"("socialAccountId", "metricKey", "snapshotDate", "providerMetric");

-- CreateIndex
CREATE INDEX "MetricDailyAggregate_socialAccountId_metricDate_idx" ON "MetricDailyAggregate"("socialAccountId", "metricDate");

-- CreateIndex
CREATE INDEX "MetricDailyAggregate_metricKey_metricDate_idx" ON "MetricDailyAggregate"("metricKey", "metricDate");

-- CreateIndex
CREATE INDEX "MetricDailyAggregate_metricDate_idx" ON "MetricDailyAggregate"("metricDate");

-- CreateIndex
CREATE UNIQUE INDEX "MetricDailyAggregate_socialAccountId_metricKey_metricDate_p_key" ON "MetricDailyAggregate"("socialAccountId", "metricKey", "metricDate", "providerMetric");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsContent_postTargetId_key" ON "AnalyticsContent"("postTargetId");

-- CreateIndex
CREATE INDEX "AnalyticsContent_socialAccountId_publishedAt_idx" ON "AnalyticsContent"("socialAccountId", "publishedAt");

-- CreateIndex
CREATE INDEX "AnalyticsContent_publishedAt_idx" ON "AnalyticsContent"("publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsContent_socialAccountId_providerContentId_key" ON "AnalyticsContent"("socialAccountId", "providerContentId");

-- CreateIndex
CREATE INDEX "ContentMetricSnapshot_contentId_snapshotDate_idx" ON "ContentMetricSnapshot"("contentId", "snapshotDate");

-- CreateIndex
CREATE INDEX "ContentMetricSnapshot_metricKey_snapshotDate_idx" ON "ContentMetricSnapshot"("metricKey", "snapshotDate");

-- CreateIndex
CREATE INDEX "ContentMetricSnapshot_snapshotDate_idx" ON "ContentMetricSnapshot"("snapshotDate");

-- CreateIndex
CREATE UNIQUE INDEX "ContentMetricSnapshot_contentId_metricKey_snapshotDate_prov_key" ON "ContentMetricSnapshot"("contentId", "metricKey", "snapshotDate", "providerMetric");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsSyncState_socialAccountId_key" ON "AnalyticsSyncState"("socialAccountId");

-- CreateIndex
CREATE INDEX "AnalyticsSyncRun_socialAccountId_startedAt_idx" ON "AnalyticsSyncRun"("socialAccountId", "startedAt");

-- CreateIndex
CREATE INDEX "AnalyticsSyncRun_status_startedAt_idx" ON "AnalyticsSyncRun"("status", "startedAt");

-- CreateIndex
CREATE INDEX "AnalyticsSyncRun_startedAt_idx" ON "AnalyticsSyncRun"("startedAt");

-- CreateIndex
CREATE INDEX "SocialAccount_brandId_idx" ON "SocialAccount"("brandId");

-- AddForeignKey
ALTER TABLE "SocialAccount" ADD CONSTRAINT "SocialAccount_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Brand" ADD CONSTRAINT "Brand_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountMetricSnapshot" ADD CONSTRAINT "AccountMetricSnapshot_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetricDailyAggregate" ADD CONSTRAINT "MetricDailyAggregate_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsContent" ADD CONSTRAINT "AnalyticsContent_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsContent" ADD CONSTRAINT "AnalyticsContent_postTargetId_fkey" FOREIGN KEY ("postTargetId") REFERENCES "PostTarget"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentMetricSnapshot" ADD CONSTRAINT "ContentMetricSnapshot_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "AnalyticsContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsSyncState" ADD CONSTRAINT "AnalyticsSyncState_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsSyncRun" ADD CONSTRAINT "AnalyticsSyncRun_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

