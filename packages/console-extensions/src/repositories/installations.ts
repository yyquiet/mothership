import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { directoryRepository, syncDirectorySources, type DirectoryActivation } from "@mothership/authorization";
import { installation, artifact, extensionEvent } from "../../db/schema";
import { restartReason, type Candidate, type Installation } from "../../contracts";
import { removeArchive, saveArchive, verifyOrRepairArchive } from "../services/archive";
import { validateReinstall, validateSelection } from "../services/selection";
import { ExtensionError, type Dependencies } from "../types";

/** A generation belongs to one successful activation, including restarts of identical code. */
export type Row = typeof installation.$inferSelect;
type DB = PostgresJsDatabase;
const changed = () => new ExtensionError(409, "扩展状态已变化，请刷新后重试");
const pending = () => new ExtensionError(409, "扩展包清理未完成，请重试清理后再安装");
const selectionLock = sql`select pg_advisory_xact_lock(78269134)`;

/** 管理端保留停用与历史记录；事务调用只锁请求涉及的安装，按 ID 排序。 */
export async function modelInstallations(db: DB, ids?: string[]) {
  const query = db.select({ id: installation.id, key: installation.key, desired: installation.desired, installationRevision: installation.revision,
    running: installation.running, generation: installation.generation, uninstalled: installation.uninstalled,
    digest: artifact.digest, available: artifact.available })
    .from(installation).innerJoin(artifact, eq(artifact.key, installation.key))
    .where(and(ids ? inArray(installation.id, ids) : undefined, sql`${artifact.manifest}->'requires' @> '["models"]'::jsonb`))
    .orderBy(installation.id);
  const rows = await (ids ? query.for("share", { of: installation }) : query);
  const options = new Map<string, { id: string; key: string; installationRevision: number; installed: boolean; active: boolean; generation: string | null }>();
  for (const row of rows) {
    const option = options.get(row.id) ?? { id: row.id, key: row.key, installationRevision: row.installationRevision,
      installed: false, active: false, generation: row.generation };
    if (!row.uninstalled && row.available) {
      option.installed ||= !row.desired || row.desired === row.digest || row.running === row.digest;
      option.active ||= !!row.desired && row.running === row.digest && !!row.generation;
    }
    options.set(row.id, option);
  }
  return [...options.values()];
}

/** Serialize intent changes with activation without holding locks while importing code. */
export function installations(db: DB, deps?: Pick<Dependencies, "secret" | "objectStore" | "safe" | "protocols" | "models">) {
  const all = () => db.select().from(installation).orderBy(installation.key);
  const store = deps?.objectStore ?? null;
  async function audit(tx: DB, installationId: string, action: string, digest: string | null, actorId?: string) {
    await tx.insert(extensionEvent).values({ installationId, action, digest, actorId });
  }

  /** Previews and locked confirmations apply the same rules to the prospective selection. */
  async function check(tx: DB, row: Row | undefined, candidate: Candidate, history: Candidate[]) {
    if (row?.cleanupDigests.length) throw pending();
    const selected = await tx
      .select({ manifest: artifact.manifest })
      .from(installation)
      .innerJoin(artifact, eq(artifact.digest, installation.desired))
      .where(ne(installation.key, candidate.manifest.key))
      .orderBy(installation.key);
    validateSelection(
      candidate,
      history,
      selected.map((item) => item.manifest),
    );
    if (row?.uninstalled) {
      if (!deps) throw new ExtensionError(503, "无法检查保留数据");
      const protocols = deps.protocols ? await deps.protocols(row.id, tx) : history.flatMap((item) => item.manifest.resources);
      validateReinstall(deps.secret, row, candidate.manifest, protocols);
    }
  }

  /** A commit acknowledgement can be lost. Never remove bytes referenced by a successful or concurrent confirmation. */
  async function discardUpload(key: string, digest: string, actorId: string) {
    await db.transaction(async (tx) => {
      const [owner] = await tx
        .select({ id: artifact.id })
        .from(artifact)
        .where(and(eq(artifact.digest, digest), eq(artifact.available, true)));
      if (owner) return;
      try {
        await removeArchive(store, digest);
      } catch (error) {
        const [row] = await tx.select().from(installation).where(eq(installation.key, key)).for("update");
        if (!row?.uninstalled) throw error;
        const cleanupDigests = [...new Set([...row.cleanupDigests, digest])];
        await tx.update(installation).set({ cleanupDigests }).where(eq(installation.id, row.id));
        await audit(tx, row.id, "cleanup-failed", digest, actorId);
      }
    });
  }

  return {
    all,
    async latestReinstall(id: string) {
      const [event] = await db.select({ id: extensionEvent.id }).from(extensionEvent)
        .where(and(eq(extensionEvent.installationId, id), eq(extensionEvent.action, "reinstall")))
        .orderBy(desc(extensionEvent.at)).limit(1);
      return event?.id ?? null;
    },
    async active(id: string, generation: string) {
      const [row] = await db.select({ id: installation.id }).from(installation).where(and(
        eq(installation.id, id), eq(installation.generation, generation), sql`${installation.desired} is not null`));
      return !!row;
    },
    async list(): Promise<Installation[]> {
      const [rows, history, policies] = await Promise.all([
        all(),
        db.select().from(artifact).orderBy(artifact.key, artifact.version, artifact.digest),
        directoryRepository(db).boundResources(),
      ]);
      return rows.map(({ id, key, revision, configRevision, uninstalled, cleanupDigests, desired, running, failure }) => {
        const versions = history.filter(a => a.key === key);
        const current = versions.find(a => a.digest === running)?.manifest;
        const reason = (target?: Candidate["manifest"]) => restartReason(!!deps?.safe, current, target);
        return {
          id,
          key,
          revision,
          configRevision,
          uninstalled,
          cleanupPending: cleanupDigests.length > 0,
          desired,
          running,
          failure,
          bindings: policies.filter((p) => p.policy?.sourceId === id).length,
          disableReason: reason(),
          history: versions.map(({ manifest, digest, available }) => ({ manifest, digest, available, restartReason: reason(manifest) })),
        };
      });
    },
    async preview(candidate: Candidate) {
      const key = candidate.manifest.key;
      const [row] = await db.select().from(installation).where(eq(installation.key, key));
      const history = await db.select().from(artifact).where(eq(artifact.key, key));
      await check(db, row, candidate, history);
      const current = history.find(a => a.digest === row?.running)?.manifest;
      return { revision: row?.revision ?? 0, configRevision: row?.configRevision ?? 0,
        restartReason: restartReason(!!deps?.safe, current, candidate.manifest) };
    },
    async select(
      key: string,
      digest: string | null,
      revision: number,
      actorId: string,
      candidate?: Candidate & { bytes: Uint8Array },
      configRevision?: number,
    ) {
      if (candidate && (!digest || candidate.digest !== digest || candidate.manifest.key !== key))
        throw new ExtensionError(422, "确认摘要不匹配");
      let upload: string | undefined;
      try {
        return await db.transaction(async (tx) => {
          if (candidate) await tx.insert(installation).values({ key }).onConflictDoNothing();
          // A preview taken during cleanup must not silently become valid when deletion releases its lock.
          const [row] = await tx
            .select()
            .from(installation)
            .where(eq(installation.key, key))
            .for("update", candidate ? { skipLocked: true } : {});
          if (!row) throw candidate ? changed() : new ExtensionError(404, "未安装此扩展");
          if (row.cleanupDigests.length) throw pending();
          if (row.uninstalled && !candidate) throw new ExtensionError(409, "此扩展已卸载，请重新上传并确认信任");
          if (configRevision !== undefined && row.configRevision !== configRevision) throw changed();
          if (row.desired === digest) {
            if (candidate && row.revision === revision) await verifyOrRepairArchive(store, candidate.bytes, candidate.digest);
            return { id: row.id, revision: row.revision };
          }
          if (row.revision !== revision) throw changed();
          if (digest) {
            const history = await tx.select().from(artifact).where(eq(artifact.key, key));
            const existing = history.find((item) => item.digest === digest);
            const target = candidate ?? (existing?.available ? existing : undefined);
            if (!target) throw changed();
            await check(tx, row, target, history);
            if (candidate && existing?.available) await verifyOrRepairArchive(store, candidate.bytes, candidate.digest);
            else if (candidate) {
              if (!store) throw new ExtensionError(503, "未配置对象存储");
              const { manifest } = candidate;
              if (existing) await tx.update(artifact).set({ available: true }).where(eq(artifact.id, existing.id));
              else await tx.insert(artifact).values({ key, version: manifest.version, digest, manifest });
              upload = digest;
              await saveArchive(store, candidate.bytes, digest);
            }
            // 对象存储只占本安装的行锁。进入短临界区后再检查其他包的导航和品牌选择。
            await tx.execute(selectionLock);
            await check(tx, row, target, history);
          }
          await tx.update(installation)
            .set({ revision: revision + 1, desired: digest, failure: null, uninstalled: false })
            .where(eq(installation.id, row.id));
          await audit(tx, row.id, row.uninstalled ? "reinstall" : digest ? "select" : "disable", digest, actorId);
          return { id: row.id, revision: revision + 1 };
        });
      } catch (error) {
        if (!upload) throw error;
        await discardUpload(key, upload, actorId).catch(() => {
          throw new ExtensionError(503, "未能确认扩展包清理结果，请检查对象存储");
        });
        if (error instanceof ExtensionError) throw error;
        throw new ExtensionError(503, "保存扩展包失败，请检查对象存储");
      }
    },

    /** Commit revocation before deleting ZIPs. The same installation lock fences retries from trusted re-uploads. */
    async uninstall(id: string, revision: number, actorId: string) {
      if (deps?.safe) throw new ExtensionError(409, "请退出安全模式并确认已停用后再卸载");
      const next = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(installation).where(eq(installation.id, id)).for("update");
        if (!row) throw new ExtensionError(404, "未安装此扩展");
        if (row.revision !== revision) throw changed();
        if (row.uninstalled) return row.revision;
        if (row.desired || row.running || row.generation) throw new ExtensionError(409, "请先停用扩展并重启，确认停用后再卸载");
        await deps?.models?.uninstall(tx, id, actorId);
        const removed = await tx
          .update(artifact)
          .set({ available: false })
          .where(and(eq(artifact.key, row.key), eq(artifact.available, true)))
          .returning({ digest: artifact.digest });
        const digests = removed.map((a) => a.digest).sort();
        const digest = new Bun.CryptoHasher("sha256").update(JSON.stringify(digests)).digest("hex");
        await tx
          .update(installation)
          .set({
            revision: revision + 1,
            uninstalled: true,
            cleanupDigests: digests,
            failure: null,
          })
          .where(eq(installation.id, id));
        await audit(tx, id, "uninstall", digest, actorId);
        return revision + 1;
      });
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(installation).where(eq(installation.id, id)).for("update");
        if (!row.uninstalled || row.revision !== next) throw changed();
        if (row.cleanupDigests.length) {
          // Each digest is unique across installations. Retrying a missing ZIP is a no-op.
          try {
            for (const digest of row.cleanupDigests) await removeArchive(store, digest);
          } catch {
            await audit(tx, id, "cleanup-failed", null, actorId);
            return { id, revision: next, cleanupPending: true };
          }
          await tx.update(installation).set({ cleanupDigests: [] }).where(eq(installation.id, id));
          await audit(tx, id, "cleanup", null, actorId);
        }
        return { id, revision: next, cleanupPending: false };
      });
    },
    async auditRestart(actorId: string, requestId: string) {
      const [event] = await db
        .insert(extensionEvent)
        .values({ actorId, requestId, action: "restart" })
        .onConflictDoNothing({ target: extensionEvent.requestId })
        .returning({ id: extensionEvent.id });
      if (!event) throw new ExtensionError(409, "该重启请求已受理，请重新检查状态");
    },
    async publish(rows: Row[], active: DirectoryActivation[], failures: Map<string, string>) {
      await db.transaction(async (tx) => {
        await tx.execute(selectionLock);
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
    /** 在同一安装行锁内复核运行代次及最新配置，任务与代次一起提交或一起回滚。 */
    async settle(expected: Row, state: { running: string | null; generation: string | null; failure: string | null },
      actorId: string, prepare?: (tx: DB, current: Row) => Promise<(() => void) | undefined>) {
      const { id } = expected;
      return db.transaction(async tx => {
        const [row] = await tx.select().from(installation).where(eq(installation.id, id)).for("update");
        if (!row || row.uninstalled || row.desired !== expected.desired || row.revision !== expected.revision ||
            row.generation !== expected.generation || row.running !== expected.running) throw changed();
        const publish = await prepare?.(tx, row);
        await tx.update(installation).set(state).where(eq(installation.id, id));
        if (state.failure) await audit(tx, id, "failed", row.desired, actorId);
        else if (state.running) await audit(tx, id, "activate", state.running, actorId);
        else if (row.running) await audit(tx, id, "disabled", null, actorId);
        return publish;
      });
    },
    async configure(row: Row, actorId: string, sealed: string, expectedRevision: number) {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(installation).where(eq(installation.id, row.id)).for("update");
        if (
          !row.generation ||
          !current.desired || current.generation !== row.generation ||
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
