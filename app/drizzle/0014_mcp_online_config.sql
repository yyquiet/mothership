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
CREATE INDEX "mcp_tool_leases_reap_after_index" ON "mcp_tool_leases" USING btree ("reap_after");