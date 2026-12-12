CREATE TABLE "member_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	CONSTRAINT "member_roles_member_id_role_id_unique" UNIQUE("member_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"scopes" text[] NOT NULL,
	"requires_grant" boolean NOT NULL,
	CONSTRAINT "permissions_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "resource_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text,
	CONSTRAINT "resource_grants_target" UNIQUE NULLS NOT DISTINCT("kind","resource_id","action","subject_type","subject_id"),
	CONSTRAINT "resource_grants_subject_valid" CHECK (
    ("resource_grants"."subject_type" = 'all_organizations' and "resource_grants"."subject_id" is null)
    or ("resource_grants"."subject_type" in ('organization', 'user', 'member', 'role') and "resource_grants"."subject_id" is not null and "resource_grants"."subject_id" <> ''))
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	CONSTRAINT "roles_key_unique" UNIQUE("key"),
	CONSTRAINT "roles_scope_check" CHECK ("roles"."scope" in ('platform', 'organization'))
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	"scope" text NOT NULL,
	CONSTRAINT "role_permissions_role_id_permission_id_unique" UNIQUE("role_id","permission_id"),
	CONSTRAINT "role_permissions_scope_check" CHECK ("role_permissions"."scope" in ('all', 'organization', 'self'))
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"role_id" uuid NOT NULL,
	CONSTRAINT "user_roles_user_id_role_id_unique" UNIQUE("user_id","role_id")
);
--> statement-breakpoint
ALTER TABLE "platform_admins" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "platform_admins" CASCADE;--> statement-breakpoint
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_organization_role_check";--> statement-breakpoint
ALTER TABLE "gateway_models" ADD COLUMN "grant_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "resource_grants_subject" ON "resource_grants" USING btree ("subject_type","subject_id","action","kind","resource_id");--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "gateway_models" DROP COLUMN "organization_ids";--> statement-breakpoint
ALTER TABLE "system_resources" DROP COLUMN "organization_ids";--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_role_check" CHECK (
  ("invitations"."organization_id" is null and "invitations"."role" is null) or
  ("invitations"."organization_id" is not null and "invitations"."role" is not null)
);