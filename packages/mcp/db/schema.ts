import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { McpTestReport } from "../contracts";

/** Immutable encrypted configurations and mutable test reports, owned by MCP. */
export const mcpConfig = pgTable("mcp_configs", {
  id: uuid().primaryKey(),
  resourceId: uuid("resource_id").notNull(),
  draftRevision: integer("draft_revision").notNull(),
  ciphertext: text().notNull(),
  tested: jsonb().$type<McpTestReport>(),
  diagnostic: jsonb().$type<McpTestReport>(),
}, (table) => [unique().on(table.resourceId, table.draftRevision)]);

/** Durable tool release intents survive an application restart or an ambiguous Cluster response. */
export const mcpToolLease = pgTable("mcp_tool_leases", {
  id: uuid().primaryKey(),
  reapAfter: timestamp("reap_after", { withTimezone: true }).notNull(),
}, (table) => [index().on(table.reapAfter)]);
