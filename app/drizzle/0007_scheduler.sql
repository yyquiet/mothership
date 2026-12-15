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
ALTER TABLE "scheduler_run" ADD CONSTRAINT "scheduler_run_task_id_scheduler_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."scheduler_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduler_run_task_id_scheduled_at_index" ON "scheduler_run" USING btree ("task_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduler_run_scheduled_at_index" ON "scheduler_run" USING btree ("scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduler_run_finished_at_index" ON "scheduler_run" USING btree ("finished_at");