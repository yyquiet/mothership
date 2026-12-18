ALTER TABLE "console_extension" DROP COLUMN "failure";--> statement-breakpoint
ALTER TABLE "console_extension" ADD COLUMN "failure" jsonb;--> statement-breakpoint
ALTER TABLE "scheduler_run" DROP COLUMN "reason";--> statement-breakpoint
ALTER TABLE "scheduler_run" ADD COLUMN "reason_code" text;
