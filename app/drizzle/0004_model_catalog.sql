CREATE TABLE "model_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"alias" text NOT NULL,
	CONSTRAINT "model_grants_organization_id_alias_unique" UNIQUE("organization_id","alias")
);
--> statement-breakpoint
ALTER TABLE "model_grants" ADD CONSTRAINT "model_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;