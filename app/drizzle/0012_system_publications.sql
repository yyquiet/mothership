CREATE TABLE "system_publication_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"version_id" uuid,
	"user_id" text NOT NULL,
	"operation" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"organization_ids" jsonb DEFAULT '[]'::jsonb,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"draft" jsonb,
	"current_version_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "system_resource_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "system_resource_versions_resource_id_number_unique" UNIQUE("resource_id","number")
);
--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_resource_id_system_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."system_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_version_id_system_resource_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."system_resource_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_resources" ADD CONSTRAINT "system_resources_current_version_id_system_resource_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."system_resource_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_resource_versions" ADD CONSTRAINT "system_resource_versions_resource_id_system_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."system_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_publication_events_resource_id_at_index" ON "system_publication_events" USING btree ("resource_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "system_resources_kind_key_active_idx" ON "system_resources" USING btree ("kind","key") WHERE "system_resources"."deleted_at" IS NULL;
--> statement-breakpoint
-- Lowest UUID retains each shared key. Import keys are longer than the legacy 31-character limit.
WITH ranked AS (
  SELECT *, row_number() OVER (PARTITION BY kind, key ORDER BY id) AS precedence
  FROM enterprise_resources WHERE kind IN ('skill', 'mcp', 'agent')
)
INSERT INTO system_resources (id, kind, key, name, organization_ids, enabled, updated_at)
SELECT id, kind, CASE WHEN precedence = 1 THEN key ELSE 'migrated-' || replace(id::text, '-', '') END, name,
  CASE WHEN audience IS NULL THEN jsonb_build_array(organization_id) ELSE '[]'::jsonb END,
  true, updated_at
FROM ranked;
--> statement-breakpoint
INSERT INTO system_resource_versions (id, resource_id, number, name, definition, published_at, withdrawn_at)
SELECT old.id, old.resource_id, old.number, imported.name, old.definition, old.published_at, old.withdrawn_at
FROM resource_versions old JOIN system_resources imported ON imported.id = old.resource_id;
--> statement-breakpoint
UPDATE system_resources AS imported SET current_version_id = (
  SELECT id FROM system_resource_versions WHERE resource_id = imported.id ORDER BY number DESC LIMIT 1
);
--> statement-breakpoint
INSERT INTO system_publication_events (id, resource_id, version_id, user_id, operation, at)
SELECT old.id, old.resource_id, old.version_id, old.user_id, old.operation, old.at
FROM publication_events old JOIN system_resources imported ON imported.id = old.resource_id;
--> statement-breakpoint
DELETE FROM publication_events WHERE resource_id IN (SELECT id FROM system_resources);
--> statement-breakpoint
DELETE FROM resource_versions WHERE resource_id IN (SELECT id FROM system_resources);
--> statement-breakpoint
DELETE FROM enterprise_resources WHERE id IN (SELECT id FROM system_resources);
