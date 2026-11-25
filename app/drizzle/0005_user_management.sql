ALTER TABLE "invitations" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ALTER COLUMN "role" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "inviter_id" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "requires_registration" boolean;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_inviter_id_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_role_check" CHECK (
  ("invitations"."organization_id" is null and "invitations"."role" is null) or
  ("invitations"."organization_id" is not null and "invitations"."role" is not null and "invitations"."role" in ('admin', 'member'))
);
