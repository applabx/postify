-- Machine-to-machine publishing ledger for OpenClaw-managed executions.
-- Unique executionId and (approvalId, platform, destinationAccountId) provide
-- durable replay protection across retries and process restarts.
CREATE TABLE "InternalPublishExecution" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "articleUrl" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "destinationAccountId" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "captionRevision" INTEGER NOT NULL,
    "captionHash" TEXT NOT NULL,
    "mediaHash" TEXT,
    "mediaUrl" TEXT,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DISPATCHING',
    "postId" TEXT,
    "providerPostId" TEXT,
    "providerUrl" TEXT,
    "providerStatus" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InternalPublishExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InternalPublishExecution_executionId_key" ON "InternalPublishExecution"("executionId");
CREATE UNIQUE INDEX "InternalPublishExecution_approval_destination_key" ON "InternalPublishExecution"("approvalId", "platform", "destinationAccountId");
CREATE INDEX "InternalPublishExecution_brand_created_idx" ON "InternalPublishExecution"("brandId", "createdAt");
CREATE INDEX "InternalPublishExecution_post_idx" ON "InternalPublishExecution"("postId");
