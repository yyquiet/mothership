CREATE TABLE "console_extension_theme_policy" (
	"id" integer PRIMARY KEY NOT NULL,
	"default_key" text,
	"allowed_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "console_extension_theme_policy_singleton" CHECK ("console_extension_theme_policy"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "console_extension_theme_preference" (
	"user_id" text PRIMARY KEY NOT NULL,
	"key" text
);
--> statement-breakpoint
ALTER TABLE "console_extension_theme_policy" ADD CONSTRAINT "theme_policy_default_fk" FOREIGN KEY ("default_key") REFERENCES "public"."console_extension"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console_extension_theme_preference" ADD CONSTRAINT "console_extension_theme_preference_key_console_extension_key_fk" FOREIGN KEY ("key") REFERENCES "public"."console_extension"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "console_extension_theme_preference_key_idx" ON "console_extension_theme_preference" USING btree ("key");