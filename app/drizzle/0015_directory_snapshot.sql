UPDATE "resource_policies" SET "policy" = "policy" - 'configRevision'
WHERE "policy" ? 'configRevision';
--> statement-breakpoint
ALTER TABLE "directory_sources" DROP COLUMN "config_revision";
--> statement-breakpoint
ALTER TABLE "directory_sources" DROP COLUMN "snapshot_config";
