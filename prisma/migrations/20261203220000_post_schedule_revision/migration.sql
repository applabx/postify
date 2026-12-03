-- Schedule revision fencing (additive, default 0).
ALTER TABLE "Post" ADD COLUMN "scheduleRevision" INTEGER NOT NULL DEFAULT 0;
