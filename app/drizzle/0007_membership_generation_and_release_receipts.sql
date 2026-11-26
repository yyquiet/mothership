ALTER TABLE "members" ADD COLUMN "generation" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "released_history" jsonb;