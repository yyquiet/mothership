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
CREATE TABLE "dsh_resource_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dsh_resource_preferences_scope_resource_unique" UNIQUE("organization_id","member_id","resource_id")
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"email" text NOT NULL,
	"role" text,
	"inviter_id" text,
	"requires_registration" boolean,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invitations_organization_role_check" CHECK (
  ("invitations"."organization_id" is null and "invitations"."role" is null) or
  ("invitations"."organization_id" is not null and "invitations"."role" is not null)
)
);
--> statement-breakpoint
CREATE TABLE "identity_oidc_jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "members_organization_id_user_id_unique" UNIQUE("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "identity_oidc_access_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"access_token_expires_at" timestamp with time zone NOT NULL,
	"refresh_token_expires_at" timestamp with time zone NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"source_session_id" text,
	"scopes" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_oidc_access_tokens_access_token_unique" UNIQUE("access_token"),
	CONSTRAINT "identity_oidc_access_tokens_refresh_token_unique" UNIQUE("refresh_token")
);
--> statement-breakpoint
CREATE TABLE "identity_oidc_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"metadata" text,
	"client_id" text NOT NULL,
	"client_secret" text,
	"redirect_urls" text NOT NULL,
	"type" text NOT NULL,
	"disabled" boolean DEFAULT false,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_oidc_applications_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "identity_oidc_consents" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"scopes" text NOT NULL,
	"consent_given" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid,
	"instance_id" text NOT NULL,
	"knowledge_base_id" text NOT NULL,
	"maintenance" boolean DEFAULT false NOT NULL,
	CONSTRAINT "knowledge_bindings_instance_id_knowledge_base_id_unique" UNIQUE("instance_id","knowledge_base_id"),
	CONSTRAINT "knowledge_bindings_resource_id_unique" UNIQUE("resource_id")
);
--> statement-breakpoint
CREATE TABLE "knowledge_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"kind" text NOT NULL,
	"resource_id" uuid,
	"target_id" text,
	"upstream_id" text,
	"status" text DEFAULT 'started' NOT NULL,
	"marker" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_configs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"resource_id" uuid NOT NULL,
	"draft_revision" integer NOT NULL,
	"ciphertext" text NOT NULL,
	"tested" jsonb,
	"diagnostic" jsonb,
	CONSTRAINT "mcp_configs_resource_id_draft_revision_unique" UNIQUE("resource_id","draft_revision")
);
--> statement-breakpoint
CREATE TABLE "mcp_tool_leases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reap_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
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
	"revoked" boolean DEFAULT false NOT NULL,
	"sync_pending" boolean DEFAULT false NOT NULL,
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
	"grant_revision" integer DEFAULT 1 NOT NULL,
	"test_result" jsonb,
	"last_error" text,
	"deleted_at" timestamp with time zone,
	"deletion_pending" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gateway_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text DEFAULT 'default' NOT NULL,
	"default_budget" numeric(20, 8) DEFAULT '0' NOT NULL,
	CONSTRAINT "gateway_settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "model_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"alias" text NOT NULL,
	CONSTRAINT "model_grants_organization_id_alias_unique" UNIQUE("organization_id","alias")
);
--> statement-breakpoint
CREATE TABLE "plugin_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"object_key" text NOT NULL,
	"uploader_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"token_digest" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"target_resource_id" uuid,
	"expected_package_name" text NOT NULL,
	"expected_package_version" text NOT NULL,
	"submission_name" text NOT NULL,
	"submission_notes" text NOT NULL,
	"source_code" jsonb,
	"intent_digest" text NOT NULL,
	"source_proof_id" text,
	"expected_sha256" text NOT NULL,
	"expected_size" bigint NOT NULL,
	"sha256" text,
	"size" bigint,
	"inspection" jsonb,
	"status" text DEFAULT 'uploading' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_artifacts_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "plugin_artifacts_token_digest_unique" UNIQUE("token_digest"),
	CONSTRAINT "plugin_artifact_upload_intent_unique" UNIQUE("workspace_id","uploader_id","idempotency_key"),
	CONSTRAINT "plugin_artifact_frozen_input" CHECK (char_length("plugin_artifacts"."submission_name") between 1 and 120 and char_length("plugin_artifacts"."submission_notes") <= 2000
      and "plugin_artifacts"."intent_digest" ~ '^[a-f0-9]{64}$' and "plugin_artifacts"."expected_sha256" ~ '^[a-f0-9]{64}$' and "plugin_artifacts"."token_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "plugin_artifact_status" CHECK ("plugin_artifacts"."status" in ('uploading','ready','invalid','deleting','deleted')),
	CONSTRAINT "plugin_artifact_size" CHECK ("plugin_artifacts"."expected_size" > 0 and ("plugin_artifacts"."size" is null or "plugin_artifacts"."size" >= 0)),
	CONSTRAINT "plugin_artifact_ready" CHECK ("plugin_artifacts"."status" <> 'ready' or ("plugin_artifacts"."sha256" is not null and "plugin_artifacts"."sha256" = "plugin_artifacts"."expected_sha256" and "plugin_artifacts"."size" is not null and "plugin_artifacts"."size" = "plugin_artifacts"."expected_size" and "plugin_artifacts"."inspection" is not null))
);
--> statement-breakpoint
CREATE TABLE "plugin_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"instance_id" uuid,
	"resource_id" uuid NOT NULL,
	"installed_version_id" uuid,
	"user_enabled" boolean DEFAULT false NOT NULL,
	"policy" text DEFAULT 'unknown' NOT NULL,
	"observed" text DEFAULT 'unknown' NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"operation_id" uuid,
	"observed_at" timestamp with time zone,
	CONSTRAINT "plugin_installations_workspace_id_resource_id_unique" UNIQUE("workspace_id","resource_id"),
	CONSTRAINT "plugin_installation_policy" CHECK ("plugin_installations"."policy" in ('allowed','denied','unknown')),
	CONSTRAINT "plugin_installation_observed" CHECK ("plugin_installations"."observed" in ('missing','disabled','running','restart-required','failed','unknown'))
);
--> statement-breakpoint
CREATE TABLE "plugin_maintainers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"package_name" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_maintainers_resource_id_unique" UNIQUE("resource_id"),
	CONSTRAINT "plugin_maintainers_package_name_unique" UNIQUE("package_name")
);
--> statement-breakpoint
CREATE TABLE "plugin_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"artifact_id" uuid,
	"submission_id" uuid,
	"version_id" uuid,
	"resource_id" uuid,
	"workspace_id" uuid,
	"target_digest" text NOT NULL,
	"generation" integer,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_operations_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "plugin_operations_kind_artifact_id_unique" UNIQUE("kind","artifact_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid,
	"artifact_id" uuid NOT NULL,
	"name" text NOT NULL,
	"package_name" text NOT NULL,
	"package_version" text NOT NULL,
	"notes" text NOT NULL,
	"definition" jsonb NOT NULL,
	"source_code" jsonb,
	"author_id" text NOT NULL,
	"source_kind" text DEFAULT 'managed-dsh' NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewer_id" text,
	"reason" text,
	"published_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_submission_status" CHECK ("plugin_submissions"."status" in ('pending','published','rejected','withdrawn')),
	CONSTRAINT "plugin_submission_source" CHECK ("plugin_submissions"."source_kind" = 'managed-dsh'),
	CONSTRAINT "plugin_submission_published" CHECK ("plugin_submissions"."status" <> 'published' or ("plugin_submissions"."resource_id" is not null and "plugin_submissions"."published_version_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "publication_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"version_id" uuid,
	"user_id" text NOT NULL,
	"operation" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enterprise_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"audience" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enterprise_resources_organization_id_kind_key_unique" UNIQUE("organization_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "system_publication_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"version_id" uuid,
	"user_id" text NOT NULL,
	"operation" text NOT NULL,
	"details" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"draft" jsonb,
	"current_version_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "system_resource_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"notes" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "system_resource_versions_resource_id_number_unique" UNIQUE("resource_id","number")
);
--> statement-breakpoint
CREATE TABLE "resource_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "resource_versions_resource_id_number_unique" UNIQUE("resource_id","number")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"image" text NOT NULL,
	"instance_id" uuid,
	"provider_id" text,
	"released_history" jsonb,
	"state" text DEFAULT 'assigned' NOT NULL,
	"persistent" boolean NOT NULL,
	"pool_id" text,
	"node_id" text,
	"node_root" text,
	"node_target" text,
	"cpu" double precision DEFAULT 1 NOT NULL,
	"memory_mb" integer DEFAULT 1024 NOT NULL,
	"disk_gb" integer DEFAULT 5 NOT NULL,
	"retained" boolean DEFAULT false NOT NULL,
	"operation" text,
	"pending_config" jsonb,
	"create_lease_seconds" integer,
	"create_pending" boolean DEFAULT false NOT NULL,
	"native_expires_at" timestamp with time zone,
	"error" text,
	"cleanup" jsonb,
	"revision" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_instance_id_unique" UNIQUE("instance_id"),
	CONSTRAINT "workspaces_organization_id_member_id_unique" UNIQUE("organization_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "local_workbench_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"kind" text DEFAULT 'restart' NOT NULL,
	"binding_generation" integer NOT NULL,
	"connection_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"dispatched_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "local_ops_request_key" UNIQUE("workbench_id","request_key"),
	CONSTRAINT "local_ops_definition" CHECK ("local_workbench_operations"."kind" = 'restart' and "local_workbench_operations"."binding_generation" > 0 and "local_workbench_operations"."expires_at" > "local_workbench_operations"."created_at"
      and "local_workbench_operations"."dispatched_at" >= "local_workbench_operations"."created_at" and "local_workbench_operations"."finished_at" >= coalesce("local_workbench_operations"."dispatched_at","local_workbench_operations"."created_at")),
	CONSTRAINT "local_ops_status" CHECK (("local_workbench_operations"."status" = 'queued' and "local_workbench_operations"."dispatched_at" is null and "local_workbench_operations"."finished_at" is null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" = 'dispatched' and "local_workbench_operations"."dispatched_at" is not null and "local_workbench_operations"."finished_at" is null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" = 'succeeded' and "local_workbench_operations"."dispatched_at" is not null and "local_workbench_operations"."finished_at" is not null and "local_workbench_operations"."error_code" is null)
      or ("local_workbench_operations"."status" in ('failed','expired') and "local_workbench_operations"."finished_at" is not null and "local_workbench_operations"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "local_workbench_origins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid,
	"binding_generation" integer NOT NULL,
	"host_label" text GENERATED ALWAYS AS ('l-' || id::text) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "local_workbench_origins_host_label_unique" UNIQUE("host_label"),
	CONSTRAINT "local_origins_generation" UNIQUE("workbench_id","binding_generation"),
	CONSTRAINT "local_origins_lifecycle" CHECK ("local_workbench_origins"."binding_generation" > 0 and ("local_workbench_origins"."workbench_id" is not null or "local_workbench_origins"."retired_at" is not null)
    and "local_workbench_origins"."retired_at" >= "local_workbench_origins"."created_at")
);
--> statement-breakpoint
CREATE TABLE "local_workbench_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workbench_id" uuid NOT NULL,
	"issue_key" uuid,
	"purpose" text NOT NULL,
	"target_os" text NOT NULL,
	"expected_generation" integer NOT NULL,
	"code_hash" "bytea" NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"redemption_id" uuid,
	"key_fingerprint" "bytea",
	CONSTRAINT "local_workbench_pairings_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "local_pairings_issue_key" UNIQUE("workbench_id","issue_key"),
	CONSTRAINT "local_pairings_redemption_key" UNIQUE("workbench_id","redemption_id"),
	CONSTRAINT "local_pairings_hashes" CHECK (octet_length("local_workbench_pairings"."code_hash") = 32 and octet_length("local_workbench_pairings"."key_fingerprint") = 32),
	CONSTRAINT "local_pairings_os" CHECK ("local_workbench_pairings"."target_os" in ('windows','macos','linux')),
	CONSTRAINT "local_pairings_generation" CHECK (("local_workbench_pairings"."purpose" = 'initial' and "local_workbench_pairings"."expected_generation" = 0) or ("local_workbench_pairings"."purpose" = 'rebind' and "local_workbench_pairings"."expected_generation" > 0 and "local_workbench_pairings"."issue_key" is not null)),
	CONSTRAINT "local_pairings_clock" CHECK ("local_workbench_pairings"."expires_at" > "local_workbench_pairings"."issued_at" and "local_workbench_pairings"."superseded_at" >= "local_workbench_pairings"."issued_at"
      and ("local_workbench_pairings"."redeemed_at" is null or ("local_workbench_pairings"."redeemed_at" >= "local_workbench_pairings"."issued_at" and "local_workbench_pairings"."redeemed_at" < "local_workbench_pairings"."expires_at" and "local_workbench_pairings"."superseded_at" is null))),
	CONSTRAINT "local_pairings_redemption" CHECK (("local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."redemption_id" is null and "local_workbench_pairings"."key_fingerprint" is null)
      or ("local_workbench_pairings"."redeemed_at" is not null and "local_workbench_pairings"."redemption_id" is not null and "local_workbench_pairings"."key_fingerprint" is not null))
);
--> statement-breakpoint
CREATE TABLE "local_workbenches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"membership_generation" uuid NOT NULL,
	"create_key" uuid NOT NULL,
	"create_request_hash" "bytea" NOT NULL,
	"name" text NOT NULL,
	"target_os" text NOT NULL,
	"binding_generation" integer DEFAULT 0 NOT NULL,
	"credential_epoch" uuid DEFAULT gen_random_uuid() NOT NULL,
	"device_public_key" "bytea",
	"bound_os" text,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_workbenches_creation_key" UNIQUE("organization_id","member_id","membership_generation","create_key"),
	CONSTRAINT "local_workbenches_name" CHECK ("local_workbenches"."name" = btrim("local_workbenches"."name") and char_length("local_workbenches"."name") between 1 and 60),
	CONSTRAINT "local_workbenches_os" CHECK ("local_workbenches"."target_os" in ('windows','macos','linux') and "local_workbenches"."bound_os" in ('windows','macos','linux')),
	CONSTRAINT "local_workbenches_create_hash" CHECK (octet_length("local_workbenches"."create_request_hash") = 32),
	CONSTRAINT "local_workbenches_ed25519" CHECK ("local_workbenches"."device_public_key" is null or (octet_length("local_workbenches"."device_public_key") = 44 and substring("local_workbenches"."device_public_key" from 1 for 12) = decode('302a300506032b6570032100','hex'))),
	CONSTRAINT "local_workbenches_binding_state" CHECK (("local_workbenches"."revoked_at" is null and "local_workbenches"."binding_generation" = 0 and "local_workbenches"."device_public_key" is null and "local_workbenches"."bound_os" is null and "local_workbenches"."last_seen_at" is null)
    or ("local_workbenches"."revoked_at" is null and "local_workbenches"."binding_generation" > 0 and "local_workbenches"."device_public_key" is not null and "local_workbenches"."bound_os" is not null)
    or ("local_workbenches"."revoked_at" is not null and "local_workbenches"."binding_generation" > 0 and "local_workbenches"."device_public_key" is null and "local_workbenches"."bound_os" is null))
);
--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsh_resource_preferences" ADD CONSTRAINT "dsh_resource_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsh_resource_preferences" ADD CONSTRAINT "dsh_resource_preferences_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_inviter_id_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_access_tokens" ADD CONSTRAINT "identity_oidc_access_tokens_client_id_identity_oidc_applications_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."identity_oidc_applications"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_access_tokens" ADD CONSTRAINT "identity_oidc_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_access_tokens" ADD CONSTRAINT "identity_oidc_access_tokens_source_session_id_sessions_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_applications" ADD CONSTRAINT "identity_oidc_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_consents" ADD CONSTRAINT "identity_oidc_consents_client_id_identity_oidc_applications_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."identity_oidc_applications"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_oidc_consents" ADD CONSTRAINT "identity_oidc_consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_credentials" ADD CONSTRAINT "gateway_credentials_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_grants" ADD CONSTRAINT "model_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_operations" ADD CONSTRAINT "plugin_operations_artifact_id_plugin_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."plugin_artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_operations" ADD CONSTRAINT "plugin_operations_submission_id_plugin_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."plugin_submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_submissions" ADD CONSTRAINT "plugin_submissions_artifact_id_plugin_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."plugin_artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "publication_events_resource_id_enterprise_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."enterprise_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "publication_events_version_id_resource_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."resource_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "publication_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enterprise_resources" ADD CONSTRAINT "enterprise_resources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_resource_id_system_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."system_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_version_id_system_resource_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."system_resource_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_publication_events" ADD CONSTRAINT "system_publication_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_resources" ADD CONSTRAINT "system_resources_current_version_id_system_resource_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."system_resource_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_resource_versions" ADD CONSTRAINT "system_resource_versions_resource_id_system_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."system_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_versions" ADD CONSTRAINT "resource_versions_resource_id_enterprise_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."enterprise_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_operations" ADD CONSTRAINT "local_workbench_operations_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_operations" ADD CONSTRAINT "local_ops_origin" FOREIGN KEY ("workbench_id","binding_generation") REFERENCES "public"."local_workbench_origins"("workbench_id","binding_generation") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_origins" ADD CONSTRAINT "local_workbench_origins_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbench_pairings" ADD CONSTRAINT "local_workbench_pairings_workbench_id_local_workbenches_id_fk" FOREIGN KEY ("workbench_id") REFERENCES "public"."local_workbenches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbenches" ADD CONSTRAINT "local_workbenches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_workbenches" ADD CONSTRAINT "local_workbenches_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "resource_grants_subject" ON "resource_grants" USING btree ("subject_type","subject_id","action","kind","resource_id");--> statement-breakpoint
CREATE INDEX "knowledge_operations_resource_id_status_index" ON "knowledge_operations" USING btree ("resource_id","status");--> statement-breakpoint
CREATE INDEX "mcp_tool_leases_reap_after_index" ON "mcp_tool_leases" USING btree ("reap_after");--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_models_active_alias_unique" ON "gateway_models" USING btree ("alias") WHERE "gateway_models"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "plugin_artifacts_status_expires_at_index" ON "plugin_artifacts" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "plugin_submissions_artifact_id_index" ON "plugin_submissions" USING btree ("artifact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_submissions_pending_name_idx" ON "plugin_submissions" USING btree ("package_name") WHERE "plugin_submissions"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_submissions_published_semver_idx" ON "plugin_submissions" USING btree ("package_name","package_version") WHERE "plugin_submissions"."status" = 'published';--> statement-breakpoint
CREATE INDEX "publication_events_resource_id_at_index" ON "publication_events" USING btree ("resource_id","at");--> statement-breakpoint
CREATE INDEX "system_publication_events_resource_id_at_index" ON "system_publication_events" USING btree ("resource_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "system_resources_kind_key_active_idx" ON "system_resources" USING btree ("kind","key") WHERE "system_resources"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "local_ops_active" ON "local_workbench_operations" USING btree ("workbench_id") WHERE "local_workbench_operations"."status" in ('queued','dispatched');--> statement-breakpoint
CREATE INDEX "local_ops_deadlines" ON "local_workbench_operations" USING btree ("expires_at") WHERE "local_workbench_operations"."status" in ('queued','dispatched');--> statement-breakpoint
CREATE UNIQUE INDEX "local_origins_live" ON "local_workbench_origins" USING btree ("workbench_id") WHERE "local_workbench_origins"."retired_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "local_pairings_creation" ON "local_workbench_pairings" USING btree ("workbench_id") WHERE "local_workbench_pairings"."issue_key" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "local_pairings_open" ON "local_workbench_pairings" USING btree ("workbench_id","purpose") WHERE "local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "local_pairings_deadlines" ON "local_workbench_pairings" USING btree ("expires_at") WHERE "local_workbench_pairings"."redeemed_at" is null and "local_workbench_pairings"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "local_workbenches_owner_list" ON "local_workbenches" USING btree ("organization_id","member_id","membership_generation","created_at","id") WHERE "local_workbenches"."revoked_at" is null;