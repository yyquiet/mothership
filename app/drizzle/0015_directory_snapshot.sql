-- Preserve the revision floor. Only a newer complete snapshot can replace an invalid one.
UPDATE "directory_sources" SET "snapshot_digest" = NULL
WHERE "snapshot_config" IS DISTINCT FROM "config_revision" AND "snapshot_digest" IS NOT NULL;
--> statement-breakpoint
-- SQL NULL would unbind a library. Keep stale conditions bound but unable to match any package.
UPDATE "resource_policies" AS b SET "policy" = CASE
  WHEN EXISTS (
    SELECT 1 FROM "directory_sources" s
    WHERE s.id::text = b.policy->>'sourceId' AND s.config_revision = b.policy->>'configRevision'
  ) THEN b.policy - 'configRevision'
  ELSE jsonb_set(b.policy - 'configRevision', '{digest}', 'null'::jsonb)
END
WHERE jsonb_typeof(b.policy) = 'object';
--> statement-breakpoint
ALTER TABLE "directory_sources" DROP COLUMN "config_revision";
--> statement-breakpoint
ALTER TABLE "directory_sources" DROP COLUMN "snapshot_config";
