-- Threads publishing: per-destination reply control and topic tag.
ALTER TABLE "PostTarget" ADD COLUMN "threadsReplyControl" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "threadsTopicTag" TEXT;
