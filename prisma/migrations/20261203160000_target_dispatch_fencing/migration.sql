-- Durable dispatch attempt fencing (additive, nullable).
ALTER TABLE "PostTarget" ADD COLUMN "dispatchAttemptId" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "attemptStartedAt" TIMESTAMP(3);
