import { and, eq, ne } from "drizzle-orm";
import type { ClusterDatabase } from "../db/client";
import { type NewOpenSandboxServer, opensandboxServer, workspaceCleanup } from "../db/schema";

export class ServerRepository {
  constructor(private readonly db: ClusterDatabase) {}

  findById(id: string) {
    return this.db.select().from(opensandboxServer).where(eq(opensandboxServer.id, id)).get();
  }

  listByPool(poolId: string) {
    return this.db.select().from(opensandboxServer).where(eq(opensandboxServer.poolId, poolId)).all();
  }

  listAll() {
    return this.db.select().from(opensandboxServer).all();
  }

  insert(value: NewOpenSandboxServer) {
    return this.db.insert(opensandboxServer).values(value).returning().get();
  }

  /** Pending erasure pins every field used to resolve its storage backend until the receipt is durable. */
  hasPendingCleanup(id: string) {
    return !!this.db
      .select({ id: workspaceCleanup.workspaceId })
      .from(workspaceCleanup)
      .where(and(eq(workspaceCleanup.serverId, id), ne(workspaceCleanup.phase, "done")))
      .limit(1)
      .get();
  }

  update(id: string, value: Partial<NewOpenSandboxServer>) {
    return this.db.update(opensandboxServer).set(value).where(eq(opensandboxServer.id, id)).returning().get();
  }

  delete(id: string) {
    return this.db.delete(opensandboxServer).where(eq(opensandboxServer.id, id)).returning().get();
  }
}
