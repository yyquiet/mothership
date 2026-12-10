CREATE TABLE "local_workbench_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"kind" text DEFAULT 'restart' NOT NULL,
	"binding_generation" integer NOT NULL,
	"connection_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"dispatched_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "local_ops_request_key" UNIQUE("workbench_id","request_key"),
	CONSTRAINT "local_ops_definition" CHECK ("local_workbench_operations"."kind" = 'restart' and "local_workbench_operations"."binding_generation" > 0 and "local_workbench_operations"."expires_at" > "local_workbench_operations"."created_at"
      and "local_workbench_operations"."dispatched_at" >= "local_workbench_operations"."created_at" and "local_workbench_operations"."finished_at" >= coalesce("local_workbench_operations"."dispatched_at","local_workbench_operations"."created_at")),
	CONSTRAINT "local_ops_status" CHECK (("local_workbench_operations"."status" = 'queued' and "local_workbench_operations"."dispatched_at" is null and "local_workbench_operations"."finished_at" is null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" = 'dispatched' and "local_workbench_operations"."dispatched_at" is not null and "local_workbench_operations"."finished_at" is null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" = 'succeeded' and "local_workbench_operations"."dispatched_at" is not null and "local_workbench_operations"."finished_at" is not null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" in ('failed','expired') and "local_workbench_operations"."finished_at" is not null and "local_workbench_operations"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "local_workbench_origins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid,
	"binding_generation" integer NOT NULL,
	"host_label" text GENERATED ALWAYS AS ('l-' || id::text) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "local_workbench_origins_host_label_unique" UNIQUE("host_label"),
	CONSTRAINT "local_origins_generation" UNIQUE("workbench_id","binding_generation"),
	CONSTRAINT "local_origins_lifecycle" CHECK ("local_workbench_origins"."binding_generation" > 0 and ("local_workbench_origins"."workbench_id" is not null or "local_workbench_origins"."retired_at" is not null)
    and "local_workbench_origins"."retired_at" >= "local_workbench_origins"."created_at")
);
--> statement-breakpoint
CREATE TABLE "local_workbench_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid NOT NULL,
	"issue_key" uuid,
	"purpose" text NOT NULL,
	"target_os" text NOT NULL,
	"expected_generation" integer NOT NULL,
	"code_hash" "bytea" NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"redemption_id" uuid,
	"key_fingerprint" "bytea",
	CONSTRAINT "local_workbench_pairings_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "local_pairings_issue_key" UNIQUE("workbench_id","issue_key"),
	CONSTRAINT "local_pairings_redemption_key" UNIQUE("workbench_id","redemption_id"),
	CONSTRAINT "local_pairings_hashes" CHECK (octet_length("local_workbench_pairings"."code_hash") = 32 and octet_length("local_workbench_pairings"."key_fingerprint") = 32),
	CONSTRAINT "local_pairings_os" CHECK ("local_workbench_pairings"."target_os" in ('windows','macos','linux')),
	CONSTRAINT "local_pairings_generation" CHECK (("local_workbench_pairings"."purpose" = 'initial' and "local_workbench_pairings"."expected_generation" = 0) or ("local_workbench_pairings"."purpose" = 'rebind' and "local_workbench_pairings"."expected_generation" > 0 and "local_workbench_pairings"."issue_key" is not null)),
	CONSTRAINT "local_pairings_clock" CHECK ("local_workbench_pairings"."expires_at" > "local_workbench_pairings"."issued_at" and "local_workbench_pairings"."superseded_at" >= "local_workbench_pairings"."issued_at"
      and ("local_workbench_pairings"."redeemed_at" is null or ("local_workbench_pairings"."redeemed_at" >= "local_workbench_pairings"."issued_at" and "local_workbench_pairings"."redeemed_at" < "local_workbench_pairings"."expires_at" and "local_workbench_pairings"."superseded_at" is null))),
	CONSTRAINT "local_pairings_redemption" CHECK (("local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."redemption_id" is null and "local_workbench_pairings"."key_fingerprint" is null)
      or ("local_workbench_pairings"."redeemed_at" is not null and "local_workbench_pairings"."redemption_id" is not null and "local_workbench_pairings"."key_fingerprint" is not null))
);
--> statement-breakpoint
CREATE TABLE "local_workbenches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"membership_generation" uuid NOT NULL,
	"create_key" uuid NOT NULL,
	"create_request_hash" "bytea" NOT NULL,
	"name" text NOT NULL,
	"target_os" text NOT NULL,
	"binding_generation" integer DEFAULT 0 NOT NULL,
	"credential_epoch" uuid DEFAULT gen_random_uuid() NOT NULL,
	"device_public_key" "bytea",
	"bound_os" text,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_workbenches_creation_key" UNIQUE("organization_id","member_id","membership_generation","create_key"),
	CONSTRAINT "local_workbenches_name" CHECK ("local_workbenches"."name" = btrim("local_workbenches"."name") and char_length("local_workbenches"."name") between 1 and 60),
	CONSTRAINT "local_workbenches_os" CHECK ("local_workbenches"."target_os" in ('windows','macos','linux') and "local_workbenches"."bound_os" in ('windows','macos','linux')),
	CONSTRAINT "local_workbenches_create_hash" CHECK (octet_length("local_workbenches"."create_request_hash") = 32),
	CONSTRAINT "local_workbenches_ed25519" CHECK ("local_workbenches"."device_public_key" is null or (octet_length("local_workbenches"."device_public_key") = 44 and substring("local_workbenches"."device_public_key" from 1 for 12) = decode('302a300506032b6570032100','hex'))),
	CONSTRAINT "local_workbenches_binding_state" CHECK (("local_workbenches"."revoked_at" is null and "local_workbenches"."binding_generation" = 0 and "local_workbenches"."device_public_key" is null and "local_workbenches"."bound_os" is null and "local_workbenches"."last_seen_at" is null)
    or ("local_workbenches"."revoked_at" is null and "local_workbenches"."binding_generation" > 0 and "local_workbenches"."device_public_key" is not null and "local_workbenches"."bound_os" is not null)
    or ("local_workbenches"."revoked_at" is not null and "local_workbenches"."binding_generation" > 0 and "local_workbenches"."device_public_key" is null and "local_workbenches"."bound_os" is null))
);
--> statement-breakpoint
ALTER TABLE "local_workbench_operations" ADD CONSTRAINT "local_workbench_operations_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_operations" ADD CONSTRAINT "local_ops_origin" FOREIGN KEY ("workbench_id","binding_generation") REFERENCES "public"."local_workbench_origins"("workbench_id","binding_generation") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_origins" ADD CONSTRAINT "local_workbench_origins_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_pairings" ADD CONSTRAINT "local_workbench_pairings_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbenches" ADD CONSTRAINT "local_workbenches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbenches" ADD CONSTRAINT "local_workbenches_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "local_ops_active" ON "local_workbench_operations" USING btree ("workbench_id") WHERE "local_workbench_operations"."status" in ('queued','dispatched');--> statement-breakpoint
CREATE INDEX "local_ops_deadlines" ON "local_workbench_operations" USING btree ("expires_at") WHERE "local_workbench_operations"."status" in ('queued','dispatched');--> statement-breakpoint
CREATE UNIQUE INDEX "local_origins_live" ON "local_workbench_origins" USING btree ("workbench_id") WHERE "local_workbench_origins"."retired_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "local_pairings_creation" ON "local_workbench_pairings" USING btree ("workbench_id") WHERE "local_workbench_pairings"."issue_key" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "local_pairings_open" ON "local_workbench_pairings" USING btree ("workbench_id","purpose") WHERE "local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "local_pairings_deadlines" ON "local_workbench_pairings" USING btree ("expires_at") WHERE "local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "local_workbenches_owner_list" ON "local_workbenches" USING btree ("organization_id","member_id","membership_generation","created_at","id") WHERE "local_workbenches"."revoked_at" is null;