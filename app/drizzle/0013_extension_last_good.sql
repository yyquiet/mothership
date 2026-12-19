ALTER TABLE "console_extension" ADD COLUMN "last_good" text;
--> statement-breakpoint
-- 只继承仍有执行代次的版本，停用后保留的静态摘要不能用于回退。
UPDATE "console_extension" SET "last_good" = "running"
WHERE "desired" IS NOT NULL AND "generation" IS NOT NULL AND NOT "uninstalled";