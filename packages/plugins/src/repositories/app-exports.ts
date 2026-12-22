import { and, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  appExport as table,
  pluginArtifact,
  pluginInstallation,
  pluginMaintainer,
  pluginSubmission,
} from "../../db/schema";
import type { PluginWorkspaceIdentity } from "../../contracts";
import type { AppExportScope, ExportInput } from "../services/export-input";

export type ExportRow = typeof table.$inferSelect;
export type ExportPatch = Partial<typeof table.$inferInsert>;
const active = inArray(table.status, ["building", "uploading", "verifying"]);
const scopeOf = (s: AppExportScope) =>
  and(
    eq(table.userId, s.userId),
    eq(table.organizationId, s.organizationId),
    eq(table.memberId, s.memberId),
    eq(table.generation, s.generation),
    eq(table.workspaceKind, s.workspaceKind),
    eq(table.workspaceId, s.workspaceId),
  );

/** State transitions take a row lock. Account-level locks serialize reservations across organizations. */
export function exportRepository(db: PostgresJsDatabase) {
  return {
    db,
    async lockAccount(userId: string) {
      await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"app-exports:" + userId}, 0))`);
    },
    async used(userId: string, now: Date) {
      const [result] = await db
        .select({ amount: sql<number>`coalesce(sum(${table.expectedSize}),0)`.mapWith(Number) })
        .from(table)
        .where(
          and(
            eq(table.userId, userId),
            or(and(active, gt(table.deadline, now)), and(eq(table.status, "ready"), gt(table.expiresAt, now))),
          ),
        );
      return result!.amount;
    },
    async get(id: string, scope?: AppExportScope, lock = false) {
      const query = db
        .select()
        .from(table)
        .where(and(eq(table.id, id), scope && scopeOf(scope)));
      return (await (lock ? query.for("update") : query))[0];
    },
    async byPreview(host: PluginWorkspaceIdentity, previewId: string) {
      const [row] = await db
        .select()
        .from(table)
        .where(
          and(
            eq(table.userId, host.userId),
            eq(table.memberId, host.memberId),
            eq(table.organizationId, host.organizationId),
            eq(table.workspaceId, host.workspaceId),
            eq(table.instanceId, host.instanceId),
            sql`${previewId}::uuid = any(${table.operationIds})`,
          ),
        )
        .orderBy(desc(table.createdAt))
        .limit(1)
        .for("update");
      return row;
    },
    async list(scope: AppExportScope, limit: number, offset: number) {
      const visible = and(
        scopeOf(scope),
        sql`${table.status} <> 'deleting'`,
        or(sql`${table.expiresAt} is null`, gt(table.expiresAt, new Date())),
      );
      const total = await db.$count(table, visible);
      const items = await db
        .select()
        .from(table)
        .where(visible)
        .orderBy(desc(table.createdAt), desc(table.id))
        .limit(limit)
        .offset(offset);
      return { items, total };
    },
    async find(scope: AppExportScope, operationId: string, hash: string) {
      const matches = await db
        .select()
        .from(table)
        .where(
          and(
            scopeOf(scope),
            or(
              active,
              sql`${operationId}::uuid = any(${table.operationIds})`,
              and(eq(table.contentHash, hash), eq(table.status, "ready")),
            ),
          ),
        )
        .orderBy(desc(table.createdAt))
        .for("update");
      const operation = matches.find((row) => row.operationIds.includes(operationId));
      const running = matches.find((row) => ["building", "uploading", "verifying"].includes(row.status));
      const cached = matches.find((row) => row.status === "ready" && row.expiresAt! > new Date());
      return { operation, running, cached };
    },
    async create(input: typeof table.$inferInsert) {
      return (await db.insert(table).values(input).returning())[0]!;
    },
    async update(row: ExportRow, patch: ExportPatch) {
      return (
        await db
          .update(table)
          .set({ ...patch, updatedAt: new Date() })
          .where(and(eq(table.id, row.id), eq(table.attempt, row.attempt)))
          .returning()
      )[0]!;
    },
    async remove(row: ExportRow) {
      await db
        .delete(table)
        .where(and(eq(table.id, row.id), eq(table.attempt, row.attempt), eq(table.status, "deleting")));
    },
    /** A browser can omit or relabel a managed source, including after uninstall. Match the exact
     * archived bytes independently of the workspace report. Ignore unpublished submissions. */
    async managedArchive(plugins: ExportInput["plugins"]) {
      if (!plugins.length) return false;
      const [match] = await db
        .select({ id: pluginArtifact.id })
        .from(pluginArtifact)
        .innerJoin(pluginMaintainer, eq(pluginMaintainer.packageName, pluginArtifact.expectedPackageName))
        .leftJoin(pluginSubmission, eq(pluginSubmission.artifactId, pluginArtifact.id))
        .where(
          and(
            eq(pluginArtifact.status, "ready"),
            or(sql`${pluginSubmission.id} is null`, eq(pluginSubmission.status, "published")),
            or(
              ...plugins.map((p) =>
                and(
                  eq(pluginArtifact.expectedPackageName, p.name),
                  eq(pluginArtifact.expectedPackageVersion, p.version),
                  eq(pluginArtifact.sha256, p.sha256),
                ),
              ),
            ),
          ),
        )
        .limit(1);
      return !!match;
    },
    async installations(workspaceId: string, names: string[]) {
      return db
        .select({ name: pluginMaintainer.packageName, installation: pluginInstallation })
        .from(pluginInstallation)
        .innerJoin(pluginMaintainer, eq(pluginMaintainer.resourceId, pluginInstallation.resourceId))
        .where(and(eq(pluginInstallation.workspaceId, workspaceId), inArray(pluginMaintainer.packageName, names)))
        .for("share");
    },
    async batch(before?: string) {
      return db
        .select()
        .from(table)
        .where(
          and(
            before ? lt(table.id, before) : undefined,
            or(
              active,
              eq(table.status, "ready"),
              eq(table.status, "deleting"),
              eq(table.cleaned, false),
              lt(table.expiresAt, new Date()),
            ),
          ),
        )
        .orderBy(desc(table.id))
        .limit(50);
    },
  };
}
export type ExportRepository = ReturnType<typeof exportRepository>;
