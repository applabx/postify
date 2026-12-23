-- CreateTable
CREATE TABLE "AccountInventory" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "brandId" TEXT,
    "platform" "Platform" NOT NULL,
    "accountType" "AccountType" NOT NULL,
    "displayName" TEXT NOT NULL,
    "handle" TEXT,
    "profileUrl" TEXT,
    "providerAccountId" TEXT,
    "postifyAccountId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "notes" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountInventory_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "AnalyticsSyncState" ADD COLUMN     "backfillStartedAt" TIMESTAMP(3),
ADD COLUMN     "backfillWindowStart" TIMESTAMP(3),
ADD COLUMN     "backfillWindowEnd" TIMESTAMP(3),
ADD COLUMN     "backfillStatus" TEXT NOT NULL DEFAULT 'IDLE',
ADD COLUMN     "backfillCancelRequestedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "AccountInventory_postifyAccountId_key" ON "AccountInventory"("postifyAccountId");

-- CreateIndex
CREATE INDEX "AccountInventory_ownerId_brandId_idx" ON "AccountInventory"("ownerId", "brandId");

-- CreateIndex
CREATE INDEX "AccountInventory_ownerId_isArchived_idx" ON "AccountInventory"("ownerId", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "AccountInventory_ownerId_platform_dedupeKey_key" ON "AccountInventory"("ownerId", "platform", "dedupeKey");

-- AddForeignKey
ALTER TABLE "AccountInventory" ADD CONSTRAINT "AccountInventory_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountInventory" ADD CONSTRAINT "AccountInventory_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountInventory" ADD CONSTRAINT "AccountInventory_postifyAccountId_fkey" FOREIGN KEY ("postifyAccountId") REFERENCES "SocialAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
