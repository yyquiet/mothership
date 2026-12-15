ALTER TABLE "plugin_artifacts" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ALTER COLUMN "workspace_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ALTER COLUMN "member_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ALTER COLUMN "instance_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ALTER COLUMN "token_digest" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ADD COLUMN "source_kind" text DEFAULT 'managed-dsh' NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ADD COLUMN "target_revision" integer;--> statement-breakpoint
ALTER TABLE "plugin_artifacts" ADD CONSTRAINT "plugin_artifact_source" CHECK (("plugin_artifacts"."source_kind" = 'managed-dsh' and "plugin_artifacts"."organization_id" is not null and "plugin_artifacts"."workspace_id" is not null
        and "plugin_artifacts"."member_id" is not null and "plugin_artifacts"."instance_id" is not null and "plugin_artifacts"."token_digest" is not null and "plugin_artifacts"."target_revision" is null)
        or ("plugin_artifacts"."source_kind" = 'console' and "plugin_artifacts"."organization_id" is null and "plugin_artifacts"."workspace_id" is null
        and "plugin_artifacts"."member_id" is null and "plugin_artifacts"."instance_id" is null and "plugin_artifacts"."token_digest" is null and "plugin_artifacts"."source_proof_id" is null));