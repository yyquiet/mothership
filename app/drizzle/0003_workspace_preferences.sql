-- Member choices cannot be attributed to a workspace. Block automated upgrades before changing the schema.
DO $$
BEGIN
  LOCK TABLE "dsh_resource_preferences" IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM "dsh_resource_preferences") THEN
    RAISE EXCEPTION '0003_workspace_preferences 检测到已有资源偏好，已停止升级并保留数据。请参阅 docs/operations/deployment.md。';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "dsh_resource_preferences"
  ADD COLUMN "workspace_source" text NOT NULL,
  ADD COLUMN "workspace_id" uuid NOT NULL,
  DROP CONSTRAINT "dsh_resource_preferences_scope_resource_unique",
  ADD CONSTRAINT "dsh_resource_preferences_scope_resource_unique" UNIQUE("organization_id","member_id","workspace_source","workspace_id","resource_id"),
  ADD CONSTRAINT "dsh_resource_preferences_source_check" CHECK ("workspace_source" in ('cloud', 'local'));
