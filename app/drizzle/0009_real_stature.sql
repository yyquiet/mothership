CREATE TABLE "gateway_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"budget" numeric(20, 8),
	"paused" boolean DEFAULT false NOT NULL,
	"spend_baseline" numeric(20, 8) DEFAULT '0' NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"reset_count" integer DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone,
	"sync_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_accounts_account_id_unique" UNIQUE("account_id")
);
--> statement-breakpoint
CREATE TABLE "gateway_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"operation" text NOT NULL,
	"target_ids" jsonb NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gateway_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"workspace_ref" text NOT NULL,
	"token_hash" text NOT NULL,
	"encrypted_key" text NOT NULL,
	"allowed_models" jsonb NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_credentials_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "gateway_credentials_member_id_generation_workspace_ref_unique" UNIQUE("member_id","generation","workspace_ref")
);
--> statement-breakpoint
CREATE TABLE "gateway_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"alias" text NOT NULL,
	"config" jsonb NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"active_config" jsonb,
	"active_api_key_ciphertext" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"active_revision" integer,
	"tested_revision" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"organization_ids" jsonb,
	"test_result" jsonb,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_models_alias_unique" UNIQUE("alias")
);
--> statement-breakpoint
CREATE TABLE "gateway_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text DEFAULT 'default' NOT NULL,
	"default_budget" numeric(20, 8) DEFAULT '0' NOT NULL,
	CONSTRAINT "gateway_settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "gateway_credentials" ADD CONSTRAINT "gateway_credentials_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;