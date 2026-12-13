ALTER TABLE "console_extension_event" ALTER COLUMN "installation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "console_extension_artifact" ADD COLUMN "available" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "console_extension_event" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "console_extension" ADD COLUMN "uninstalled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "console_extension" ADD COLUMN "cleanup_digests" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "console_extension_event" ADD CONSTRAINT "console_extension_event_request_id_unique" UNIQUE("request_id");