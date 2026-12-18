-- The pre-merge 0008_business_error_codes was newer than main's 0008.
-- Drizzle skips older timestamps. Only that exact history needs the missing scoped table.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM drizzle.__drizzle_migrations
    WHERE created_at = 1797530866529
      AND hash = 'feeea37ef3313dafdf67031a97c8d9b98f0034f44b7fc55f9f6301bd0c2e4fbd'
  ) THEN
    IF to_regclass('public.console_extension_config') IS NULL THEN
      CREATE TABLE "console_extension_config" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "installation_id" uuid NOT NULL,
        "scope" text NOT NULL,
        "owner_id" text NOT NULL,
        "revision" integer NOT NULL,
        "sealed" text NOT NULL,
        CONSTRAINT "console_extension_config_installation_id_scope_owner_id_unique" UNIQUE("installation_id","scope","owner_id"),
        CONSTRAINT "extension_config_installation_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."console_extension"("id")
      );
    END IF;
  ELSE
    ALTER TABLE "console_extension" ADD COLUMN "failure_code" text;
    ALTER TABLE "scheduler_run" ADD COLUMN "reason_code" text;
  END IF;
END $$;
