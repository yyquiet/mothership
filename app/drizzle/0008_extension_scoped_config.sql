CREATE TABLE "console_extension_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"owner_id" text NOT NULL,
	"revision" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "console_extension_config_installation_id_scope_owner_id_unique" UNIQUE("installation_id","scope","owner_id")
);
--> statement-breakpoint
ALTER TABLE "console_extension_config" ADD CONSTRAINT "extension_config_installation_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."console_extension"("id") ON DELETE no action ON UPDATE no action;