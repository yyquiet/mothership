import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { knowledgeBinding as bindings, knowledgeOperation as operations } from "../../db/schema";
import { KnowledgeError } from "../types";

export type KnowledgeOperation = typeof operations.$inferSelect;
/** Owns only association identity, transient maintenance and durable write locators. */
export function createKnowledgeRepository(db: PostgresJsDatabase) {
  let heldLocks = 0;
  return {
    bindings: (connection = db) => connection.select().from(bindings),
    async binding(resourceId: string, connection = db) { return (await connection.select().from(bindings).where(eq(bindings.resourceId, resourceId)))[0] ?? null; },
    async reserve(instanceId: string, knowledgeBaseId: string) {
      await db.insert(bindings).values({ instanceId, knowledgeBaseId }).onConflictDoNothing();
      return (await db.select().from(bindings).where(and(eq(bindings.instanceId, instanceId), eq(bindings.knowledgeBaseId, knowledgeBaseId))))[0]!;
    },
    attach: (id: string, resourceId: string) => db.update(bindings).set({ resourceId }).where(eq(bindings.id, id)),
    maintenance: (resourceId: string, maintenance: boolean) => db.update(bindings).set({ maintenance }).where(eq(bindings.resourceId, resourceId)),
    remove: (resourceId: string) => db.delete(bindings).where(eq(bindings.resourceId, resourceId)),
    async claim(input: { id: string; actorId: string; fingerprint: string; kind: string; resourceId?: string; targetId?: string }) {
      const fresh = await db.insert(operations).values(input).onConflictDoNothing().returning();
      const existing = fresh[0] ?? (await db.select().from(operations).where(eq(operations.id, input.id)))[0]!;
      if (existing.actorId !== input.actorId || existing.fingerprint !== input.fingerprint || existing.kind !== input.kind)
        throw new KnowledgeError(409, "Request ID was already used for another operation", "idempotency_conflict");
      return { operation: existing, fresh: fresh.length > 0 };
    },
    /** The preceding claim verifies actor and fingerprint. Only one concurrent retry may dispatch. */
    async retryRejectedCreate(id: string) {
      return (await db.update(operations).set({ status: "started", updatedAt: new Date() })
        .where(and(eq(operations.id, id), eq(operations.kind, "create"), eq(operations.status, "rejected"),
          isNull(operations.upstreamId), isNull(operations.resourceId))).returning())[0];
    },
    async operation(id: string) { return (await db.select().from(operations).where(eq(operations.id, id)))[0] ?? null; },
    updateOperation: (id: string, patch: Partial<Pick<KnowledgeOperation, "status" | "resourceId" | "upstreamId" | "targetId" | "marker">>) =>
      db.update(operations).set({ ...patch, updatedAt: new Date() }).where(eq(operations.id, id)),
    pending: () => db.select().from(operations).where(inArray(operations.status, ["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"])),
    forResource: (resourceId: string, connection = db) => connection.select().from(operations).where(eq(operations.resourceId, resourceId)),
    async hasUnfinished(resourceId: string, connection = db) {
      return (await connection.select({ id: operations.id }).from(operations).where(and(eq(operations.resourceId, resourceId), inArray(operations.status, ["started", "unknown", "uploaded", "waiting", "deleting", "abandoning", "created", "linking"])))).length > 0;
    },
    async hasMaintenance(resourceId: string, connection = db) {
      const rows = await connection.select({ kind: operations.kind, status: operations.status }).from(operations).where(and(eq(operations.resourceId, resourceId),
        inArray(operations.status, ["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"])));
      return rows.some(row => row.status === "abandoning" || ["replace", "delete", "retry", "text-update"].includes(row.kind));
    },
    /** Commits a terminal outcome and releases its access barrier in the same crash-safe transaction. */
    finish(id: string, resourceId: string, status: string) {
      return db.transaction(async connection => {
        await connection.update(operations).set({ status, updatedAt: new Date() }).where(and(eq(operations.id, id), eq(operations.resourceId, resourceId)));
        const rows = await connection.select({ kind: operations.kind, status: operations.status }).from(operations).where(and(eq(operations.resourceId, resourceId),
          inArray(operations.status, ["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"])));
        if (!rows.some(row => row.status === "abandoning" || ["replace", "delete", "retry", "text-update"].includes(row.kind)))
          await connection.update(bindings).set({ maintenance: false }).where(eq(bindings.resourceId, resourceId));
      });
    },
    /** Serializes association assembly across processes without locking publication-owned rows. */
    lock<T>(key: string, run: () => Promise<T>): Promise<T> {
      // Publication writes need their own pooled connection. Bound active writers and never wait holding a connection.
      if (heldLocks >= 2) return Promise.reject(new KnowledgeError(409, "Knowledge operation is busy; retry shortly", "operation_busy"));
      heldLocks++;
      return db.transaction(async connection => {
        const result = await connection.execute(sql`select pg_try_advisory_xact_lock(161609, hashtext(${key})) as acquired`);
        if (!(result as unknown as { acquired: boolean }[])[0]?.acquired) throw new KnowledgeError(409, "Knowledge operation is busy; retry shortly", "operation_busy");
        return run();
      }).finally(() => { heldLocks--; });
    },
  };
}
