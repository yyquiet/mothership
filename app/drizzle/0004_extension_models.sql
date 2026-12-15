CREATE TABLE "gateway_extension_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"budget" numeric(20, 8) DEFAULT '0' NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"spend_baseline" numeric(20, 8) DEFAULT '0' NOT NULL,
	CONSTRAINT "gateway_extension_budgets_installation_id_unique" UNIQUE("installation_id")
);
--> statement-breakpoint
ALTER TABLE "resource_grants" DROP CONSTRAINT "resource_grants_subject_valid";--> statement-breakpoint
ALTER TABLE "resource_grants" ADD CONSTRAINT "resource_grants_subject_valid" CHECK (
    ("resource_grants"."subject_type" = 'all_organizations' and "resource_grants"."subject_id" is null)
    or ("resource_grants"."subject_type" in ('organization', 'user', 'member', 'role') and "resource_grants"."subject_id" is not null and "resource_grants"."subject_id" <> '')
    or ("resource_grants"."subject_type" = 'extension' and "resource_grants"."kind" = 'model' and "resource_grants"."action" = 'use'
      and "resource_grants"."subject_id" is not null and "resource_grants"."subject_id" <> ''));