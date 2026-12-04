CREATE TABLE "plugin_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"object_key" text NOT NULL,
	"uploader_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"token_digest" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"target_resource_id" uuid,
	"expected_package_name" text NOT NULL,
	"expected_package_version" text NOT NULL,
	"submission_name" text NOT NULL,
	"submission_notes" text NOT NULL,
	"intent_digest" text NOT NULL,
	"source_proof_id" text,
	"expected_sha256" text NOT NULL,
	"expected_size" bigint NOT NULL,
	"sha256" text,
	"size" bigint,
	"inspection" jsonb,
	"status" text DEFAULT 'uploading' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_artifacts_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "plugin_artifacts_token_digest_unique" UNIQUE("token_digest"),
	CONSTRAINT "plugin_artifact_upload_intent_unique" UNIQUE("workspace_id","uploader_id","idempotency_key"),
	CONSTRAINT "plugin_artifact_frozen_input" CHECK (char_length("plugin_artifacts"."submission_name") between 1 and 120 and char_length("plugin_artifacts"."submission_notes") <= 2000
      and "plugin_artifacts"."intent_digest" ~ '^[a-f0-9]{64}$' and "plugin_artifacts"."expected_sha256" ~ '^[a-f0-9]{64}$' and "plugin_artifacts"."token_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "plugin_artifact_status" CHECK ("plugin_artifacts"."status" in ('uploading','ready','invalid','deleting','deleted')),
	CONSTRAINT "plugin_artifact_size" CHECK ("plugin_artifacts"."expected_size" > 0 and ("plugin_artifacts"."size" is null or "plugin_artifacts"."size" >= 0)),
	CONSTRAINT "plugin_artifact_ready" CHECK ("plugin_artifacts"."status" <> 'ready' or ("plugin_artifacts"."sha256" is not null and "plugin_artifacts"."sha256" = "plugin_artifacts"."expected_sha256" and "plugin_artifacts"."size" is not null and "plugin_artifacts"."size" = "plugin_artifacts"."expected_size" and "plugin_artifacts"."inspection" is not null))
);
--> statement-breakpoint
CREATE TABLE "plugin_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"installed_version_id" uuid,
	"user_enabled" boolean DEFAULT false NOT NULL,
	"policy" text DEFAULT 'unknown' NOT NULL,
	"observed" text DEFAULT 'unknown' NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"operation_id" uuid,
	"observed_at" timestamp with time zone,
	CONSTRAINT "plugin_installations_workspace_id_resource_id_unique" UNIQUE("workspace_id","resource_id"),
	CONSTRAINT "plugin_installation_policy" CHECK ("plugin_installations"."policy" in ('allowed','denied','unknown')),
	CONSTRAINT "plugin_installation_observed" CHECK ("plugin_installations"."observed" in ('missing','disabled','running','restart-required','failed','unknown'))
);
--> statement-breakpoint
CREATE TABLE "plugin_maintainers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"package_name" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_maintainers_resource_id_unique" UNIQUE("resource_id"),
	CONSTRAINT "plugin_maintainers_package_name_unique" UNIQUE("package_name")
);
--> statement-breakpoint
CREATE TABLE "plugin_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"submission_id" uuid,
	"version_id" uuid,
	"resource_id" uuid,
	"workspace_id" uuid,
	"target_digest" text NOT NULL,
	"generation" integer,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_operations_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid,
	"artifact_id" uuid NOT NULL,
	"name" text NOT NULL,
	"package_name" text NOT NULL,
	"package_version" text NOT NULL,
	"notes" text NOT NULL,
	"definition" jsonb NOT NULL,
	"author_id" text NOT NULL,
	"source_kind" text DEFAULT 'managed-dsh' NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewer_id" text,
	"reason" text,
	"published_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_submission_status" CHECK ("plugin_submissions"."status" in ('pending','published','rejected','withdrawn')),
	CONSTRAINT "plugin_submission_source" CHECK ("plugin_submissions"."source_kind" = 'managed-dsh'),
	CONSTRAINT "plugin_submission_published" CHECK ("plugin_submissions"."status" <> 'published' or ("plugin_submissions"."resource_id" is not null and "plugin_submissions"."published_version_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "plugin_operations" ADD CONSTRAINT "plugin_operations_submission_id_plugin_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."plugin_submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_submissions" ADD CONSTRAINT "plugin_submissions_artifact_id_plugin_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."plugin_artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plugin_artifacts_status_expires_at_index" ON "plugin_artifacts" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_submissions_pending_name_idx" ON "plugin_submissions" USING btree ("package_name") WHERE "plugin_submissions"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_submissions_published_semver_idx" ON "plugin_submissions" USING btree ("package_name","package_version") WHERE "plugin_submissions"."status" = 'published';