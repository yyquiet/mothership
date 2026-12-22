CREATE TABLE "app_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"member_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"workspace_kind" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"proof_id" text NOT NULL,
	"operation_ids" uuid[] NOT NULL,
	"attempt" uuid NOT NULL,
	"input" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"object_key" text NOT NULL,
	"expected_size" bigint,
	"expected_sha256" text,
	"size" bigint,
	"sha256" text,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"request_id" text NOT NULL,
	"error_code" text,
	"error_params" jsonb,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"readers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cleaned" boolean DEFAULT false NOT NULL,
	CONSTRAINT "app_exports_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "app_exports_status" CHECK ("app_exports"."status" in ('building','uploading','verifying','ready','failed','cancelled','deleting')),
	CONSTRAINT "app_exports_scope" CHECK ("app_exports"."workspace_kind" in ('cloud','local') and cardinality("app_exports"."operation_ids") > 0),
	CONSTRAINT "app_exports_digest" CHECK ("app_exports"."content_hash" ~ '^[a-f0-9]{64}$' and "app_exports"."expected_sha256" ~ '^[a-f0-9]{64}$' and "app_exports"."expected_size" between 1 and 524288000),
	CONSTRAINT "app_exports_ready" CHECK ("app_exports"."status" <> 'ready' or ("app_exports"."completed_at" is not null and "app_exports"."expires_at" is not null
    and "app_exports"."size" is not null and "app_exports"."expected_size" is not null and "app_exports"."size" = "app_exports"."expected_size"
    and "app_exports"."sha256" is not null and "app_exports"."expected_sha256" is not null and "app_exports"."sha256" = "app_exports"."expected_sha256"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "app_exports_active" ON "app_exports" USING btree ("workspace_kind","workspace_id","generation") WHERE "app_exports"."status" in ('building','uploading','verifying');--> statement-breakpoint
CREATE INDEX "app_exports_recent" ON "app_exports" USING btree ("user_id","organization_id","generation","workspace_kind","workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "app_exports_reuse" ON "app_exports" USING btree ("user_id","workspace_id","content_hash");--> statement-breakpoint
CREATE INDEX "app_exports_deadline" ON "app_exports" USING btree ("status","deadline");--> statement-breakpoint
CREATE INDEX "app_exports_expiration" ON "app_exports" USING btree ("status","expires_at");