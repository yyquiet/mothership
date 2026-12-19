CREATE TABLE "console_extension_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"path" text NOT NULL,
	"object_id" uuid,
	CONSTRAINT "console_extension_file_installation_id_path_unique" UNIQUE("installation_id","path")
);
--> statement-breakpoint
ALTER TABLE "console_extension_file" ADD CONSTRAINT "console_extension_file_installation_id_console_extension_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."console_extension"("id") ON DELETE no action ON UPDATE no action;