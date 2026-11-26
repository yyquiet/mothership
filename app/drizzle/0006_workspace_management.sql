ALTER TABLE "members" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "pool_id" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "node_id" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "node_root" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "node_target" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "cpu" double precision DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "memory_mb" integer DEFAULT 1024 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "disk_gb" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "retained" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "operation" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "pending_config" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "create_lease_seconds" integer;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "create_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "native_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;