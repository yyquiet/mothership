import { and, eq, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginInstallation as table, pluginMaintainer } from "../../db/schema";
import type { PluginReceipt, PluginReceiptReply } from "../../contracts";
import { SubmissionError } from "../services/submission-types";

const present = (row: typeof table.$inferSelect): PluginReceiptReply => ({
  ...row,
  source: "workspace-report",
  observedAt: row.observedAt?.toISOString() ?? null,
});
/** Workspace reports are never used as authorization. Conditional upsert fences late observations. */
export function receiptRepository(db: PostgresJsDatabase) {
  return {
    async list(workspaceId: string) {
      return (await db.select().from(table).where(eq(table.workspaceId, workspaceId))).map(present);
    },
    async record(workspaceId: string, report: PluginReceipt) {
      if (!report.versionId) {
        // An uninstall/missing report has no version to bind; the permanent approved name claim still identifies its resource.
        const [claim] = await db
          .select({ id: pluginMaintainer.id })
          .from(pluginMaintainer)
          .where(eq(pluginMaintainer.resourceId, report.resourceId));
        if (!claim) throw new SubmissionError(422, "unknown-plugin-resource");
      }
      const fields = { ...report, observedAt: new Date() };
      const [row] = await db
        .insert(table)
        .values({ workspaceId, ...fields })
        .onConflictDoUpdate({
          target: [table.workspaceId, table.resourceId],
          set: fields,
          setWhere: lt(table.generation, report.generation),
        })
        .returning();
      if (row) return present(row);
      const [existing] = await db
        .select()
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.resourceId, report.resourceId)));
      if (existing && (Object.keys(report) as (keyof PluginReceipt)[]).every((key) => existing[key] === report[key]))
        return present(existing);
      throw new SubmissionError(409, "stale-workspace-report");
    },
  };
}
