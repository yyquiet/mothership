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
CREATE TABLE "scheduler_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"title" text NOT NULL,
	"version" text NOT NULL,
	"trigger" text NOT NULL,
	"actor_id" text,
	"status" text NOT NULL,
	"reason" text,
	"scheduled_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scheduler_task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"owner_id" text NOT NULL,
	"key" text NOT NULL,
	"reinstall" uuid,
	"enabled" boolean,
	"cron" text,
	"timeout_seconds" integer,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduler_task_source_owner_id_key_unique" UNIQUE("source","owner_id","key")
);
--> statement-breakpoint
ALTER TABLE "resource_grants" DROP CONSTRAINT "resource_grants_subject_valid";--> statement-breakpoint
ALTER TABLE "scheduler_run" ADD CONSTRAINT "scheduler_run_task_id_scheduler_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."scheduler_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduler_run_task_id_scheduled_at_index" ON "scheduler_run" USING btree ("task_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduler_run_scheduled_at_index" ON "scheduler_run" USING btree ("scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduler_run_finished_at_index" ON "scheduler_run" USING btree ("finished_at");--> statement-breakpoint
ALTER TABLE "resource_grants" ADD CONSTRAINT "resource_grants_subject_valid" CHECK (
    ("resource_grants"."subject_type" = 'all_organizations' and "resource_grants"."subject_id" is null)
    or ("resource_grants"."subject_type" in ('organization', 'user', 'member', 'role') and "resource_grants"."subject_id" is not null and "resource_grants"."subject_id" <> '')
    or ("resource_grants"."subject_type" = 'extension' and "resource_grants"."kind" = 'model' and "resource_grants"."action" = 'use'
      and "resource_grants"."subject_id" is not null and "resource_grants"."subject_id" <> ''));