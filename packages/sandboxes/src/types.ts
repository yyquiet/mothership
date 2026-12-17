import type { createIdentityModule } from "@mothership/identity";
import type { sandbox } from "../db/schema";
import type { Cluster } from "./adapters/cluster";

export interface SandboxDependencies {
  db: import("drizzle-orm/postgres-js").PostgresJsDatabase &
    Pick<ReturnType<typeof import("drizzle-orm/postgres-js").drizzle>, "$client">;
  identity: Pick<
    ReturnType<typeof createIdentityModule>,
    "membership" | "activeMember" | "directory" | "workspaceMember" | "withActiveAssignee" | "requireOrg" | "actor"
  >;
  /** Runs in the final deletion transaction, after external cleanup has succeeded. */
  onWorkspaceDeleted?: (tx: import("drizzle-orm/postgres-js").PostgresJsDatabase,
    target: { organizationId: string; memberId: string; workspaceId: string }) => Promise<void>;
  cluster: Cluster;
  image: string;
  poolId?: string;
  nodeId?: string;
  toolPoolId?: string;
  toolNodeId?: string;
  images?: string[];
  cpu?: number;
  memoryMb?: number;
  diskGb?: number;
  /** Disable allocation and replacement while the deployment lacks its cloud runtime. */
  runtimeAvailable?: boolean;
  persistent: boolean;
}
export class WorkspaceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: typeof workspaceErrorCodes[number] | "NOT_FOUND" | "SIGN_IN_REQUIRED",
    readonly params?: { reason: string },
  ) {
    super(message);
  }
}
export type Workspace = typeof sandbox.$inferSelect;

/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const workspaceErrorCodes = [
  "SANDBOX_CLUSTER_INCOMPATIBLE", "SANDBOX_BUILTIN_POOL_MISMATCH", "SANDBOX_BUILTIN_NODE_ADDRESS_INVALID",
  "SANDBOX_BUILTIN_NODE_DUPLICATE", "SANDBOX_BUILTIN_NODE_MISMATCH", "SANDBOX_RESOURCE_BUSY",
  "SANDBOX_STATE_CHANGED", "SANDBOX_NAME_REQUIRED", "SANDBOX_ADMIN_REQUIRED",
  "SANDBOX_STORAGE_CHANGED", "SANDBOX_POOL_PAUSED", "SANDBOX_NODE_MISSING",
  "SANDBOX_POOL_MODE_FIXED", "SANDBOX_POOL_SETTINGS_INVALID", "SANDBOX_BUILTIN_POOL_PROTECTED",
  "SANDBOX_POOL_REFERENCED", "SANDBOX_POOL_REQUIRED", "SANDBOX_NODE_DIRECTORY_INVALID",
  "SANDBOX_NODE_ADDRESS_INVALID", "SANDBOX_NODE_ADDRESS_TAKEN", "SANDBOX_NODE_CREDENTIAL_INVALID",
  "SANDBOX_NODE_STORAGE_REFERENCED", "SANDBOX_NODE_STORAGE_ACTIVE", "SANDBOX_NODE_CREDENTIAL_REQUIRED",
  "SANDBOX_COUNT_REQUIRED", "SANDBOX_COUNT_INVALID", "SANDBOX_COUNT_IN_USE",
  "SANDBOX_DIMENSIONS_REQUIRED", "SANDBOX_DIMENSIONS_INVALID", "SANDBOX_DIMENSIONS_IN_USE",
  "SANDBOX_USAGE_UNKNOWN", "SANDBOX_BUILTIN_NODE_PROTECTED", "SANDBOX_NODE_REFERENCED",
  "SANDBOX_NODE_ALLOCATED", "SANDBOX_CLEANUP_PENDING", "SANDBOX_CLEANUP_CONFIG_CHANGED",
  "SANDBOX_CLEANUP_NODE_CHANGED", "SANDBOX_RUNTIME_MISSING", "SANDBOX_RELEASE_MISMATCH",
  "SANDBOX_WORKSPACE_MISSING", "SANDBOX_ORGANIZATION_DISABLED", "SANDBOX_ACCESS_DENIED",
  "SANDBOX_POOL_FIXED", "SANDBOX_CONFIG_INVALID", "SANDBOX_LEASE_INVALID",
  "SANDBOX_RELEASE_MISSING", "SANDBOX_NODE_MISMATCH", "SANDBOX_ALLOCATION_UNCONFIRMED",
  "SANDBOX_ALLOCATION_INCOMPLETE", "SANDBOX_RENEW_REQUIRED", "SANDBOX_MEMBERSHIP_INACTIVE",
  "SANDBOX_LEASE_SHORT", "SANDBOX_RECONCILE_REQUIRED", "SANDBOX_OPERATION_ACTIVE",
  "SANDBOX_LAUNCH_BLOCKED", "SANDBOX_RESTART_BLOCKED", "SANDBOX_MEMBER_MISSING",
  "SANDBOX_CLEANUP_ACTIVE", "SANDBOX_MOUNT_UNVERIFIED", "SANDBOX_EDIT_BLOCKED",
  "SANDBOX_EXPIRED", "SANDBOX_RUNTIME_REQUEST_FAILED", "SANDBOX_IMAGE_WITHDRAWN",
  "SANDBOX_CREATE_REJECTED", "SANDBOX_IMAGE_PULL_FAILED", "SANDBOX_START_FAILED",
  "SANDBOX_STORAGE_INVALID", "SANDBOX_OPERATION_FAILED", "SANDBOX_REQUEST_INVALID",
  "INVALID_CUSTOM_TAG", "NO_ELIGIBLE_NODE",
] as const;
