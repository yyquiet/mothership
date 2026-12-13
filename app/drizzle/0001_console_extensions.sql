CREATE TABLE "directory_relations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"member_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	CONSTRAINT "directory_relation_target" UNIQUE("source_id","kind","external_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "directory_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"digest" text NOT NULL,
	"generation" text NOT NULL,
	"config_revision" text NOT NULL,
	"active" boolean NOT NULL,
	"knowledge_policy" boolean NOT NULL,
	"frozen" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"snapshot_hash" text,
	"snapshot_digest" text,
	"snapshot_config" text,
	"subjects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"synced_at" timestamp with time zone,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "directory_policy_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"revision" integer NOT NULL,
	"previous" jsonb,
	"candidate" jsonb,
	"fingerprint" text NOT NULL,
	"preview_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resource_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"kind" text DEFAULT 'knowledge' NOT NULL,
	"action" text DEFAULT 'use' NOT NULL,
	"revision" integer NOT NULL,
	"policy" jsonb,
	CONSTRAINT "resource_policies_kind_resource_id_action_unique" UNIQUE("kind","resource_id","action"),
	CONSTRAINT "resource_policy_knowledge_use" CHECK ("resource_policies"."kind" = 'knowledge' and "resource_policies"."action" = 'use')
);
--> statement-breakpoint
CREATE TABLE "console_extension_artifact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"version" text NOT NULL,
	"digest" text NOT NULL,
	"manifest" jsonb NOT NULL,
	CONSTRAINT "console_extension_artifact_digest_unique" UNIQUE("digest"),
	CONSTRAINT "console_extension_artifact_key_version_unique" UNIQUE("key","version")
);
--> statement-breakpoint
CREATE TABLE "console_extension_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"digest" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "console_extension" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"desired" text,
	"running" text,
	"generation" uuid,
	"failure" text,
	"config_revision" integer DEFAULT 0 NOT NULL,
	"sealed" text,
	CONSTRAINT "console_extension_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "identity_enterprise_directories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	"imported_by" text NOT NULL,
	CONSTRAINT "identity_enterprise_directories_source_id_unique" UNIQUE("source_id")
);
--> statement-breakpoint
ALTER TABLE "directory_relations" ADD CONSTRAINT "directory_relations_source_id_directory_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."directory_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console_extension_artifact" ADD CONSTRAINT "console_extension_artifact_key_console_extension_key_fk" FOREIGN KEY ("key") REFERENCES "public"."console_extension"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console_extension_event" ADD CONSTRAINT "console_extension_event_installation_id_console_extension_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."console_extension"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "directory_relation_user" ON "directory_relations" USING btree ("user_id");