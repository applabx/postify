-- Durable owner-scoped submission idempotency (additive, nullable).
ALTER TABLE "Post" ADD COLUMN "submissionKey" TEXT;
CREATE UNIQUE INDEX "Post_userId_submissionKey_key" ON "Post"("userId", "submissionKey");
