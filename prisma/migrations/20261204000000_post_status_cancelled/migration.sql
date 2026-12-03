-- Durable cancellation outcome (additive enum value).
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
