-- Payload fingerprint bound to the submission key (additive, nullable).
ALTER TABLE "Post" ADD COLUMN "submissionHash" TEXT;
