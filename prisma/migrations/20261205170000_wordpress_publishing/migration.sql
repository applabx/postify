-- WordPress publishing: platform enum plus per-target article fields (additive).
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'WORDPRESS';

ALTER TABLE "PostTarget" ADD COLUMN "externalUrl" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "articleTitle" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "articleExcerpt" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "articleSlug" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "articleStatus" TEXT;
ALTER TABLE "PostTarget" ADD COLUMN "articleCategories" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "PostTarget" ADD COLUMN "articleTags" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "PostTarget" ADD COLUMN "featuredImageUrl" TEXT;
