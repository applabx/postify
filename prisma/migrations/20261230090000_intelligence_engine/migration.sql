-- POSTIFY-ANALYTICS-09: deterministic social intelligence and content
-- opportunity engine. Additive only: stores owner review lifecycle state and
-- append-only review events. No existing analytics, publication, credential or
-- brand mapping row is modified, and no recommendations are auto-published.

CREATE TABLE "IntelligenceRecommendation" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "recommendationType" TEXT NOT NULL,
    "brandId" TEXT,
    "brandKey" TEXT,
    "brandName" TEXT,
    "accountId" TEXT,
    "platform" TEXT,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "evidenceHash" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "confidence" DOUBLE PRECISION,
    "priority" TEXT,
    "evidence" JSONB,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "linkedContentId" TEXT,
    "linkedPostId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntelligenceRecommendation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "IntelligenceReviewEvent" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "note" TEXT,
    "evidenceHash" TEXT,
    "actorType" TEXT NOT NULL DEFAULT 'OWNER',
    "actorId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IntelligenceReviewEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IntelligenceRecommendation_ownerId_recommendationId_key" ON "IntelligenceRecommendation"("ownerId", "recommendationId");
CREATE INDEX "IntelligenceRecommendation_ownerId_status_idx" ON "IntelligenceRecommendation"("ownerId", "status");
CREATE INDEX "IntelligenceRecommendation_ownerId_brandId_status_idx" ON "IntelligenceRecommendation"("ownerId", "brandId", "status");
CREATE INDEX "IntelligenceRecommendation_ownerId_reviewedAt_idx" ON "IntelligenceRecommendation"("ownerId", "reviewedAt");
CREATE INDEX "IntelligenceRecommendation_ownerId_linkedContentId_idx" ON "IntelligenceRecommendation"("ownerId", "linkedContentId");
CREATE INDEX "IntelligenceReviewEvent_ownerId_recommendationId_createdAt_idx" ON "IntelligenceReviewEvent"("ownerId", "recommendationId", "createdAt");
CREATE INDEX "IntelligenceReviewEvent_ownerId_createdAt_idx" ON "IntelligenceReviewEvent"("ownerId", "createdAt");

ALTER TABLE "IntelligenceRecommendation" ADD CONSTRAINT "IntelligenceRecommendation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IntelligenceReviewEvent" ADD CONSTRAINT "IntelligenceReviewEvent_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
