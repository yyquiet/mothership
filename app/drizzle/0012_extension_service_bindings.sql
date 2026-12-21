CREATE TABLE "console_extension_service_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision" integer NOT NULL,
	"policy" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "console_extension_artifact" ADD COLUMN "service_signatures" jsonb DEFAULT '{}'::jsonb NOT NULL;