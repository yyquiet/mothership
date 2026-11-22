import type { createIdentityModule } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { sandbox } from "../db/schema";
import type { Cluster } from "./adapters/cluster";

export interface SandboxDependencies {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "membership" | "activeMember" | "requireOrg" | "actor">;
  cluster: Cluster;
  image: string;
  persistent: boolean;
}
export class WorkspaceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export type Workspace = typeof sandbox.$inferSelect;
