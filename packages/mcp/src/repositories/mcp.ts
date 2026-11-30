import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { mcpConfig, mcpToolLease } from "../../db/schema";
import type { McpTestReport } from "../../contracts";

type ReportField = "tested" | "diagnostic";

/** Accesses the MCP-owned records, optionally inside the publication transaction. */
export function createMcpRepository(db: PostgresJsDatabase) {
  const configs = (connection = db) => connection.select().from(mcpConfig);
  return {
    async get(id: string, connection?: PostgresJsDatabase) {
      return (await configs(connection).where(eq(mcpConfig.id, id)).limit(1))[0] ?? null;
    },
    diagnostics(ids: string[]) {
      return db.select({ id: mcpConfig.id, diagnostic: mcpConfig.diagnostic }).from(mcpConfig).where(inArray(mcpConfig.id, ids));
    },
    async lock(id: string, connection: PostgresJsDatabase) {
      return (await configs(connection).where(eq(mcpConfig.id, id)).for("update"))[0] ?? null;
    },
    put(row: typeof mcpConfig.$inferInsert, connection: PostgresJsDatabase) {
      return connection.insert(mcpConfig).values(row);
    },
    removeConfig(id: string, connection: PostgresJsDatabase) {
      return connection.delete(mcpConfig).where(eq(mcpConfig.id, id));
    },
    /** Erases every candidate and published credential when the resource is deleted. */
    removeResourceConfigs(resourceId: string, connection: PostgresJsDatabase) {
      return connection.delete(mcpConfig).where(eq(mcpConfig.resourceId, resourceId));
    },
    async report(id: string, field: ReportField, report: McpTestReport, replacing?: string) {
      const column = field === "tested" ? mcpConfig.tested : mcpConfig.diagnostic;
      const matching = replacing === undefined ? undefined : sql`${column} ->> 'attemptId' = ${replacing}`;
      return (await db.update(mcpConfig).set({ [field]: report }).where(and(eq(mcpConfig.id, id), matching))
        .returning({ id: mcpConfig.id })).length === 1;
    },
    addLease(id: string, reapAfter: Date) {
      return db.insert(mcpToolLease).values({ id, reapAfter });
    },
    extendLeases(ids: string[], reapAfter: Date) {
      return db.update(mcpToolLease).set({ reapAfter }).where(and(inArray(mcpToolLease.id, ids), gt(mcpToolLease.reapAfter, new Date())));
    },
    requestRelease(id: string) {
      return db.update(mcpToolLease).set({ reapAfter: new Date() }).where(eq(mcpToolLease.id, id));
    },
    dueLeases(now: Date) {
      return db.select({ id: mcpToolLease.id }).from(mcpToolLease).where(lte(mcpToolLease.reapAfter, now)).orderBy(mcpToolLease.reapAfter).limit(128);
    },
    removeLease(id: string) {
      return db.delete(mcpToolLease).where(eq(mcpToolLease.id, id));
    },
  };
}
