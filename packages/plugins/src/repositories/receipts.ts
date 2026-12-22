import { and, desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginInstallation as table, pluginMaintainer } from "../../db/schema";
import type { PluginReceipt, PluginReceiptReply, PluginWorkspaceIdentity } from "../../contracts";
import { SubmissionError } from "../services/submission-types";

type Stored = typeof table.$inferSelect;
export const freshAt = (time: Date | null) => !!time && Date.now() - time.getTime() < 180_000;

function present(row: Stored, current: boolean): PluginReceiptReply {
  const fresh = current && freshAt(row.observedAt);
  return {
    ...row,
    observed: fresh ? row.observed : "unknown",
    policy: fresh ? row.policy : "unknown",
    source: "workspace-report",
    observedAt: row.observedAt?.toISOString() ?? null,
    fresh,
  };
}

/** Last report per workspace/resource; only the trusted current instance may advance or refresh its observation. */
export function receiptRepository(db: PostgresJsDatabase) {
  return {
    async list(scope: PluginWorkspaceIdentity) {
      const rows = await db.select().from(table).where(eq(table.workspaceId, scope.workspaceId));
      return rows.map((row) => present(row, row.instanceId === scope.instanceId));
    },
    async recent(resourceId: string, current: (instanceId: string, workspaceId: string) => Promise<boolean>) {
      const rows = await db
        .select()
        .from(table)
        .where(eq(table.resourceId, resourceId))
        .orderBy(sql`${table.observedAt} desc nulls last`, desc(table.id))
        .limit(50);
      return Promise.all(
        rows.map(async (row) =>
          present(row, !!row.instanceId && freshAt(row.observedAt) && (await current(row.instanceId, row.workspaceId))),
        ),
      );
    },
    async record(
      scope: PluginWorkspaceIdentity,
      report: PluginReceipt,
      verify: (tx: PostgresJsDatabase) => Promise<boolean>,
    ) {
      return db.transaction(async (tx) => {
        if (!(await verify(tx))) return null;
        if (!report.versionId) {
          const [claim] = await tx
            .select({ id: pluginMaintainer.id })
            .from(pluginMaintainer)
            .where(eq(pluginMaintainer.resourceId, report.resourceId));
          if (!claim) throw new SubmissionError(422, "unknown-plugin-resource");
        }
        const fields = { ...report, instanceId: scope.instanceId, observedAt: sql`clock_timestamp()` };
        const same = and(
          eq(table.generation, report.generation),
          eq(table.observed, report.observed),
          eq(table.policy, report.policy),
          eq(table.userEnabled, report.userEnabled),
          sql`${table.versionId} is not distinct from ${report.versionId}::uuid`,
          sql`${table.operationId} is not distinct from ${report.operationId}::uuid`,
        );
        const [row] = await tx
          .insert(table)
          .values({ workspaceId: scope.workspaceId, ...fields })
          .onConflictDoUpdate({
            target: [table.workspaceId, table.resourceId],
            set: fields,
            setWhere: sql`${table.instanceId} is distinct from ${scope.instanceId}::uuid or ${table.generation} < ${report.generation} or ${same}`,
          })
          .returning();
        if (!row) throw new SubmissionError(409, "stale-workspace-report");
        return present(row, true);
      });
    },
  };
}
