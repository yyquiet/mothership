import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { directoryRepository, syncDirectorySources, type DirectoryActivation } from "@mothership/authorization";
import { installation, artifact, extensionEvent } from "../../db/schema";
import type { Candidate, Installation } from "../../contracts";
import { ExtensionError } from "../types";

/** A generation belongs to one successful activation, including restarts of identical code. */
export type Row = typeof installation.$inferSelect;
type DB = PostgresJsDatabase;
const changed = () => new ExtensionError(409, "扩展状态已变化，请刷新后重试");

/** Serialize intent changes with activation without holding locks while importing code. */
export function installations(db: DB) {
  const all = () => db.select().from(installation).orderBy(installation.key);
  async function audit(tx: DB, installationId: string, action: string, digest: string | null, actorId?: string) {
    await tx.insert(extensionEvent).values({ installationId, action, digest, actorId });
  }
  return {
    all,
    async list(): Promise<Installation[]> {
      const [rows, history, policies] = await Promise.all([
        all(),
        db.select().from(artifact),
        directoryRepository(db).boundResources(),
      ]);
      return rows.map(({ id, key, revision, desired, running, failure }) => ({
        id,
        key,
        revision,
        desired,
        running,
        failure,
        bindings: policies.filter((p) => p.policy?.sourceId === id).length,
        history: history.filter((a) => a.key === key).map(({ manifest, digest }) => ({ manifest, digest })),
      }));
    },
    async select(key: string, digest: string | null, revision: number, actorId: string, candidate?: Candidate) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(78269134)`);
        if (candidate) await tx.insert(installation).values({ key }).onConflictDoNothing();
        const [row] = await tx.select().from(installation).where(eq(installation.key, key)).for("update");
        if (!row) throw new ExtensionError(404, "未安装此扩展");
        if (row.desired === digest) return { id: row.id, revision: row.revision };
        if (row.revision !== revision) throw changed();
        const history = await tx.select().from(artifact).where(eq(artifact.key, key));
        const manifest = candidate?.manifest ?? history.find((a) => a.digest === digest)?.manifest;
        if (manifest?.appearance) {
          const selected = await tx
            .select({ key: installation.key })
            .from(installation)
            .innerJoin(artifact, eq(artifact.digest, installation.desired))
            .where(sql`${artifact.manifest} -> 'appearance' is not null`);
          if (selected.some((other) => other.key !== key)) throw new ExtensionError(409, "请先停用其他品牌扩展，再启用此包");
        }
        if (candidate) {
          const version = candidate.manifest.version;
          if (history.some((a) => a.version === version && a.digest !== digest))
            throw new ExtensionError(409, "同版本内容不同，请更新版本号");
          await tx
            .insert(artifact)
            .values({ ...candidate, key, version })
            .onConflictDoNothing();
        } else if (digest && !history.some((a) => a.digest === digest)) throw changed();
        await tx
          .update(installation)
          .set({ revision: revision + 1, desired: digest, failure: null })
          .where(eq(installation.id, row.id));
        await audit(tx, row.id, digest ? "select" : "disable", digest, actorId);
        return { id: row.id, revision: revision + 1 };
      });
    },
    async publish(rows: Row[], active: DirectoryActivation[], failures: Map<string, string>) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(78269134)`);
        for (const row of rows) {
          const item = active.find((a) => a.id === row.id);
          const [current] = await tx.select().from(installation).where(eq(installation.id, row.id)).for("update");
          if (current.revision !== row.revision || current.configRevision !== row.configRevision) throw changed();
          await tx
            .update(installation)
            .set({
              generation: item ? String(item.generation) : null,
              running: item?.digest ?? null,
              failure: failures.get(row.id) ?? null,
            })
            .where(eq(installation.id, row.id));
          if (row.desired || row.running)
            await audit(tx, row.id, item ? "activate" : failures.has(row.id) ? "failed" : "disabled", row.desired);
        }
        await syncDirectorySources(tx, active);
      });
    },
    async configure(row: Row, actorId: string, sealed: string, expectedRevision: number) {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(installation).where(eq(installation.id, row.id)).for("update");
        if (
          !row.generation ||
          current.generation !== row.generation ||
          current.configRevision !== expectedRevision ||
          row.configRevision !== expectedRevision
        )
          throw changed();
        await tx
          .update(installation)
          .set({ sealed, configRevision: expectedRevision + 1 })
          .where(eq(installation.id, row.id));
        await audit(tx, row.id, "configure", row.running, actorId);
        return expectedRevision + 1;
      });
    },
  };
}
