-- Telegram Bot API publishing (additive enum values, no table changes).
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'TELEGRAM';
ALTER TYPE "AccountType" ADD VALUE IF NOT EXISTS 'CHANNEL';
