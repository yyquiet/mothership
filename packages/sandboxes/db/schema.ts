import { boolean, doublePrecision, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { member, organization } from "@mothership/identity/db";

/** Durable, private erasure intent for this workspace's original data node. */
export interface WorkspaceCleanupState {
  attemptId: string;
  image: string;
  nodeEtag: string;
  providerId: string | null;
  phase: "new" | "locating" | "ready" | "verified" | "done";
  failureCode?: "SANDBOX_CLEANUP_PENDING" | "SANDBOX_CLEANUP_CONFIG_CHANGED" | "SANDBOX_CLEANUP_NODE_CHANGED"
    | "SANDBOX_STORAGE_CHANGED" | "SANDBOX_RUNTIME_REQUEST_FAILED";
}

export const sandbox = pgTable("workspaces", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  memberId: uuid("member_id").notNull().references(() => member.id),
  image: text().notNull(),
  instanceId: uuid("instance_id").unique(),
  providerId: text("provider_id"),
  releasedHistory: jsonb("released_history").$type<{ instanceId: string; providerId: string; poolId: string; nodeId: string }>(),
  state: text({ enum: ["assigned", "starting", "ready", "stopping", "stopped", "failed", "expired"] })
    .notNull().default("assigned"),
  persistent: boolean().notNull(),
  poolId: text("pool_id"),
  nodeId: text("node_id"),
  nodeRoot: text("node_root"),
  nodeTarget: text("node_target"),
  cpu: doublePrecision().notNull().default(1),
  memoryMb: integer("memory_mb").notNull().default(1024),
  diskGb: integer("disk_gb").notNull().default(5),
  retained: boolean().notNull().default(false),
  operation: text({ enum: ["start", "stop", "restart", "retain", "delete"] }),
  pendingConfig: jsonb("pending_config").$type<{image:string;cpu:number;memoryMb:number;diskGb:number;expiresAt:string; renewLease?:boolean}>(),
  createLeaseSeconds: integer("create_lease_seconds"),
  createPending: boolean("create_pending").notNull().default(false),
  nativeExpiresAt: timestamp("native_expires_at", { withTimezone: true }),
  error: text(),
  cleanup: jsonb().$type<WorkspaceCleanupState>(),
  revision: integer().notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique().on(table.organizationId, table.memberId)]);
