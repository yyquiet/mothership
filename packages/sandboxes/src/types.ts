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
    readonly code?: typeof workspaceErrorCodes[number],
  ) {
    super(message);
  }
}
export type Workspace = typeof sandbox.$inferSelect;

/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const workspaceErrorCodes = [
  "INVALID_CUSTOM_TAG", "NO_ELIGIBLE_NODE",
] as const;
