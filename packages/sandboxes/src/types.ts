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
  persistent: boolean;
}
export class WorkspaceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: "NO_ELIGIBLE_NODE" | "INVALID_CUSTOM_TAG",
  ) {
    super(message);
  }
}
export type Workspace = typeof sandbox.$inferSelect;
