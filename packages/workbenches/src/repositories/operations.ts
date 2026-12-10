import { and, eq, inArray, lte, gt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { localOperations as ops } from "../../db/schema";

const active = inArray(ops.status, ["queued", "dispatched"]);

/** Persists restart outcomes independently of the device socket lifetime. */
export function operationRepository(db: PostgresJsDatabase) {
  return {
    async byKey(workbenchId: string, key: string) {
      return (await db.select().from(ops).where(and(eq(ops.workbenchId, workbenchId), eq(ops.requestKey, key))))[0];
    },
    async byId(workbenchId: string, id: string) {
      return (await db.select().from(ops).where(and(eq(ops.workbenchId, workbenchId), eq(ops.id, id))))[0];
    },
    async enqueue(row: typeof ops.$inferInsert) {
      return (await db.insert(ops).values(row).onConflictDoNothing().returning())[0];
    },
    expire: (at: Date) => db.update(ops).set({ status: "expired", finishedAt: at, errorCode: "RESULT_UNKNOWN" })
      .where(and(active, lte(ops.expiresAt, at))),
    failBinding: (workbenchId: string, at: Date) => db.update(ops).set({ status: "failed", finishedAt: at, errorCode: "GENERATION_CHANGED" })
      .where(and(eq(ops.workbenchId, workbenchId), active)),
    async dispatch(row: typeof ops.$inferSelect, at: Date) {
      return (await db.update(ops).set({ status: "dispatched", dispatchedAt: at })
        .where(and(eq(ops.id, row.id), eq(ops.workbenchId, row.workbenchId), eq(ops.bindingGeneration, row.bindingGeneration),
          eq(ops.connectionId, row.connectionId), eq(ops.status, "queued"), gt(ops.expiresAt, at))).returning())[0];
    },
    async failDispatch(id: string, at: Date, errorCode: string) {
      return (await db.update(ops).set({ status: "failed", finishedAt: at, errorCode })
        .where(and(eq(ops.id, id), active)).returning())[0];
    },
    report: (id: string, workbenchId: string, bindingGeneration: number, connectionId: string, at: Date,
      result: "ready" | "failed", diagnosticCode?: string) => db.update(ops).set({
        status: result === "ready" ? "succeeded" : "failed", finishedAt: at,
        errorCode: result === "failed" ? (diagnosticCode ?? "DSH_FAILED") : null,
      }).where(and(eq(ops.id, id), eq(ops.workbenchId, workbenchId), eq(ops.bindingGeneration, bindingGeneration),
        eq(ops.connectionId, connectionId), eq(ops.status, "dispatched"), gt(ops.expiresAt, at))),
  };
}
