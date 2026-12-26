import { and, desc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { directoryRepository, syncDirectorySources, type DirectoryActivation } from "@mothership/authorization";
import { isSupportedManifest, type Manifest } from "@mothership/console-sdk";
import { installation, artifact, extensionEvent, scopedConfig } from "../../db/schema";
import { configuration, type Owner } from "../configuration";
import { fileIndex } from "./files";
import { selectionLock, serviceBindings } from "./service-bindings";
import { requireThemeManager, revokeTheme, withThemeStorage } from "./themes";
import type { ServiceNode } from "../services/service-plan";
import { declaresModels, type BindingPolicy, type Candidate, type Installation, type RuntimeCleanup, type ThemeConfirmation } from "../../contracts";
import { loadError, publicLoadFailure, type LoadFailure } from "../errors";
import { removeArchive, saveArchive, verifyOrRepairArchive } from "../services/archive";
import { changesStorage, validateRetainedResources, validateSelection } from "../services/selection";
import { ExtensionError, type Dependencies } from "../types";

/** A generation belongs to one successful activation, including restarts of identical code. */
export type Row = typeof installation.$inferSelect;
type DB = PostgresJsDatabase;
const changed = () => new ExtensionError(409, "扩展状态已变化，请刷新后重试", "EXTENSION_STATE_CHANGED");
const pending = () => new ExtensionError(409, "扩展包清理未完成，请重试清理后再安装", "EXTENSION_CLEANUP_PENDING");
const cleaning = () => new ExtensionError(409, "Runtime cleanup is incomplete. Retry after cleanup.", "EXTENSION_RUNTIME_CLEANUP_PENDING");

/** 管理端保留停用与历史记录；事务调用只锁请求涉及的安装，按 ID 排序。 */
export async function modelInstallations(db: DB, ids?: string[]) {
  const query = db.select({ id: installation.id, key: installation.key, desired: installation.desired, installationRevision: installation.revision,
    running: installation.running, generation: installation.generation, uninstalled: installation.uninstalled,
    digest: artifact.digest, available: artifact.available, manifest: artifact.manifest })
    // Static themes cannot declare models. Keep legacy model manifests for historical grant revocation.
    .from(installation).leftJoin(artifact, and(eq(artifact.key, installation.key), sql`not (${artifact.manifest} ? 'theme')`))
    .where(ids ? inArray(installation.id, ids) : undefined)
    .orderBy(installation.id);
  const rows = await (ids ? query.for("share", { of: installation }) : query);
  const canGrant = ({ available, manifest }: typeof rows[number]) =>
    available && !!manifest && declaresModels(manifest) && isSupportedManifest(manifest);
  type Option = { id: string; key: string; installationRevision: number; installed: boolean; active: boolean;
    generation: string | null; everModels: boolean };
  const options = new Map<string, Option>();
  const states = new Map<string, { desired: string | null; running: string | null; uninstalled: boolean }>();
  for (const row of rows) {
    const option = options.get(row.id) ?? { id: row.id, key: row.key, installationRevision: row.installationRevision,
      installed: false, active: false, generation: row.generation, everModels: false };
    states.set(row.id, { desired: row.desired, running: row.running, uninstalled: row.uninstalled });
    // 不兼容的历史包仍需显示名称和修订，以便保留或撤销已有授权。
    const history: { format: number; requires?: string[] } | null = row.manifest;
    if (declaresModels(row.manifest) || (history?.format === 1 && history.requires?.includes("models"))) option.everModels = true;
    if (!row.uninstalled && row.digest && (row.desired === row.digest || row.running === row.digest) && canGrant(row)) {
      option.installed = true;
      if (row.desired && row.running === row.digest && row.generation) option.active = true;
    }
    options.set(row.id, option);
  }
  // 无 desired/running 时按最近一次确认的版本判断能力，避免历史旧版本被误认为当前仍声明 models。
  const disabled = [...options.values()].filter((option) => {
    const state = states.get(option.id);
    return state ? !state.uninstalled && state.desired === null && state.running === null : false;
  });
  if (disabled.length) {
    const selected = await db.select({ installationId: extensionEvent.installationId, digest: extensionEvent.digest })
      .from(extensionEvent)
      .where(and(
        inArray(extensionEvent.installationId, disabled.map((option) => option.id)),
        inArray(extensionEvent.action, ["select", "reinstall"]),
        isNotNull(extensionEvent.digest),
      ))
      .orderBy(desc(extensionEvent.at));
    const latest = new Map<string, string>();
    for (const event of selected) {
      if (event.installationId && event.digest && !latest.has(event.installationId))
        latest.set(event.installationId, event.digest);
    }
    for (const option of disabled) {
      const digest = latest.get(option.id);
      option.installed = rows.some(row => row.id === option.id && (digest === undefined || row.digest === digest) && canGrant(row));
    }
  }
  return [...options.values()].filter((option) => option.everModels).map(({ everModels: _, ...option }) => option);
}

/** Serialize intent changes with activation without holding locks while importing code. */
export function installations(db: DB, deps?: Pick<Dependencies, "identity" | "secret" | "objectStore" | "safe" | "protocols" | "models">, builtins: ServiceNode[] = []) {
  const bindings = serviceBindings(db, builtins);
  const all = () => db.select().from(installation).orderBy(installation.key);
  const store = deps?.objectStore ?? null;
  async function scoped(tx: DB, id: string, owner: Owner) {
    const [stored] = await tx.select().from(scopedConfig).where(and(eq(scopedConfig.installationId, id),
      eq(scopedConfig.scope, owner.scope), eq(scopedConfig.ownerId, owner.id)));
    return stored;
  }

  async function audit(tx: DB, installationId: string, action: string, digest: string | null, actorId?: string) {
    await tx.insert(extensionEvent).values({ installationId, action, digest, actorId });
  }

  /** 确认时持有安装行锁，和所有配置写入互斥；逐批解密，避免一次加载全部成员密文。 */
  async function checkConfigurations(tx: DB, secret: string, row: Row, { manifest }: Candidate) {
    const platform = configuration(secret, row, manifest);
    if (row.uninstalled) platform.validateRetained();
    const batchSize = 100;
    let cursor: string | undefined;
    for (;;) {
      const batch = await tx.select().from(scopedConfig).where(and(eq(scopedConfig.installationId, row.id),
        cursor ? gt(scopedConfig.id, cursor) : undefined)).orderBy(scopedConfig.id).limit(batchSize);
      for (const stored of batch) {
        const { scope, ownerId } = stored;
        if (scope !== "organization" && scope !== "user") throw changed();
        const config = configuration(secret, row, manifest, { scope, id: ownerId }, stored);
        if (row.uninstalled) config.validateRetained();
      }
      if (batch.length < batchSize) return;
      cursor = batch[batchSize - 1].id;
    }
  }

  // Validation of the selected archive still uses its complete immutable manifest.
  // The history and conflict checks only need metadata from the other versions.
  const summaryManifest = sql<Candidate["manifest"]>`${artifact.manifest} #- '{theme,assets}' #- '{theme,copy}'
    #- '{appearance,logo}' #- '{appearance,favicon}' #- '{appearance,loginBackground}'`;
  function historyFor(tx: DB, key: string) {
    return tx.select({ id: artifact.id, digest: artifact.digest, available: artifact.available,
      serviceSignatures: artifact.serviceSignatures, manifest: summaryManifest }).from(artifact).where(eq(artifact.key, key));
  }

  async function hasThemeHistory(tx: DB, key: string) {
    const [theme] = await tx.select({ id: artifact.id }).from(artifact)
      .where(and(eq(artifact.key, key), sql`${artifact.manifest} ? 'theme'`)).limit(1);
    return !!theme;
  }

  /** Previews and locked confirmations apply the same rules to the prospective selection. */
  async function check(tx: DB, row: Row | undefined, candidate: Candidate, history: Candidate[]) {
    if (row?.cleanupDigests.length) throw pending();
    if (row?.runtimeCleanup) throw cleaning();
    if (deps && row) {
      // 历史字段不能通过换作用域变成其他账号或组织的公开配置。
      for (const entry of history) {
        if (entry.manifest.format !== 2) continue;
        for (const [name, field] of Object.entries(entry.manifest.config)) {
          const next = candidate.manifest.config[name];
          if (next && (field.scope !== next.scope || field.type !== next.type))
            throw new ExtensionError(409, "配置类型或范围不兼容，请使用新字段", "EXTENSION_CONFIG_INVALID", { location: "config." + name });
        }
      }
      await checkConfigurations(tx, deps.secret, row, candidate);
    }
    const selected = await tx
      .select({ manifest: summaryManifest })
      .from(installation)
      .innerJoin(artifact, eq(artifact.digest, installation.desired))
      .where(ne(installation.key, candidate.manifest.key))
      .orderBy(installation.key);
    validateSelection(
      candidate,
      history,
      selected.map((item) => item.manifest),
    );
    if (row && (row.uninstalled || history.some(h => h.manifest.resources.some(r => changesStorage(candidate.manifest, r))))) {
      if (!deps) throw new ExtensionError(503, "无法检查保留数据", "EXTENSION_RETAINED_DATA_UNAVAILABLE");
      const protocols = deps.protocols ? await deps.protocols(row.id, tx) : history.flatMap((item) => item.manifest.resources);
      validateRetainedResources(candidate.manifest, protocols, row.uninstalled);
    }
  }

  /** A commit acknowledgement can be lost. Never remove bytes referenced by a successful or concurrent confirmation. */
  async function discardUpload(key: string, digest: string, actorId: string) {
    await db.transaction(async (tx) => {
      await tx.execute(selectionLock);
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
    files: fileIndex(db),
    bindings,
    async latestReinstall(id: string) {
      // 重装和下一次升级可能在同一次重启前确认，不能用当前运行包推断重装时的任务范围。
      const [event] = await db.select({ id: extensionEvent.id, manifest: artifact.manifest }).from(extensionEvent)
        .innerJoin(artifact, eq(artifact.digest, extensionEvent.digest))
        .where(and(eq(extensionEvent.installationId, id), eq(extensionEvent.action, "reinstall")))
        .orderBy(desc(extensionEvent.at)).limit(1);
      return event ? { id: event.id, taskKeys: event.manifest.schedules?.map(task => task.key) ?? [] } : null;
    },
    async running(id: string, generation: string) {
      const [row] = await db.select().from(installation).where(and(eq(installation.id, id), eq(installation.generation, generation)));
      if (!row) throw changed();
      return row;
    },
    async deactivation(id: string) {
      // 等原事务释放行锁后再读；普通快照可能在 COMMIT 完成前读到旧代次。
      const [row] = await db.select({ revision: installation.revision, desired: installation.desired,
        generation: installation.generation, runtimeCleanup: installation.runtimeCleanup })
        .from(installation).where(eq(installation.id, id)).for("update");
      return row;
    },
    // 安装修订单调递增。旧回执绝不能覆盖下一次停用，也不能复活已完成的清理。
    async recordCleanup(id: string, revision: number, state: RuntimeCleanup | null, actorId?: string) {
      await db.transaction(async tx => {
        const [row] = await tx.update(installation).set({ runtimeCleanup: state }).where(and(
          eq(installation.id, id), eq(installation.revision, revision), isNotNull(installation.runtimeCleanup),
        )).returning({ running: installation.running });
        if (!row) throw changed();
        await audit(tx, id, !state ? "runtime-cleaned" : state.failure ? "runtime-cleanup-failed" : "runtime-cleanup-retry", row.running, actorId);
      });
    },
    async auditWorkerRetry(id: string, generation: string, actorId: string) {
      await db.transaction(async tx => {
        const [row] = await tx.select().from(installation).where(eq(installation.id, id)).for("update");
        if (!row?.desired || row.generation !== generation) throw changed();
        await audit(tx, id, "worker-retry", row.running, actorId);
      });
    },
    // 与换包确认共用安装行锁，避免确认后、重启前旧代次再写入冲突的草稿。
    async canSaveDraft(tx: DB, id: string, generation: string, resource: Manifest["resources"][number]) {
      const [current] = await tx.select({ generation: installation.generation, desired: installation.desired, running: installation.running })
        .from(installation).where(eq(installation.id, id)).for("update");
      if (!current?.desired || current.generation !== generation) return false;
      if (current.desired === current.running) return true;
      const [target] = await tx.select({ manifest: artifact.manifest }).from(artifact).where(eq(artifact.digest, current.desired));
      if (!target) return false;
      return !changesStorage(target.manifest, resource);
    },
    async active(id: string, generation: string) {
      const [row] = await db.select({ id: installation.id }).from(installation).where(and(
        eq(installation.id, id), eq(installation.generation, generation), sql`${installation.desired} is not null`));
      return !!row;
    },
    async list(): Promise<Installation[]> {
      const [rows, history, policies] = await Promise.all([
        all(),
        // Stripping obsolete copy must not make an incompatible historical package selectable.
        db.select({ key: artifact.key, digest: artifact.digest,
          available: sql<boolean>`${artifact.available} and (${artifact.manifest} #> '{theme,copy}') is null`,
          manifest: summaryManifest,
        }).from(artifact).orderBy(artifact.key, artifact.version, artifact.digest),
        directoryRepository(db).boundResources(),
      ]);
      return rows.map(({ id, key, revision, configRevision, uninstalled, cleanupDigests, runtimeCleanup, desired, running, generation, failure }) => ({
        generation,
        id,
        key,
        revision,
        configRevision,
        uninstalled,
        cleanupPending: cleanupDigests.length > 0,
        runtimeCleanup: runtimeCleanup ?? undefined,
        desired,
        running,
        failure: publicLoadFailure(failure),
        bindings: policies.filter((p) => p.policy?.sourceId === id).length,
        history: history.filter((a) => a.key === key).map(({ manifest, digest, available }) => ({
          manifest, digest, available: available && isSupportedManifest(manifest, "history"),
        })),
      }));
    },
    async canRetainTheme(row: Row) {
      if (!row.desired || !row.running || !row.generation || row.desired === row.running || row.uninstalled) return false;
      const versions = await db.select({ digest: artifact.digest }).from(artifact)
        .where(and(eq(artifact.key, row.key), inArray(artifact.digest, [row.running, row.desired]),
          eq(artifact.available, true), sql`${artifact.manifest} ? 'theme'`));
      return versions.length === 2;
    },
    async themePreview(id: string, digest: string) {
      const [version] = await db.select({ manifest: artifact.manifest }).from(installation)
        .innerJoin(artifact, eq(installation.key, artifact.key))
        .where(and(eq(installation.id, id), eq(artifact.digest, digest), eq(artifact.available, true),
          eq(installation.uninstalled, false))).limit(1);
      if (!version?.manifest.theme) throw changed();
      if (!isSupportedManifest(version.manifest))
        throw new ExtensionError(422, "请按当前契约重新构建扩展", "EXTENSION_CONTRACT_INVALID");
      return version.manifest.theme;
    },
    async preview(candidate: Candidate) {
      const key = candidate.manifest.key;
      const [row] = await db.select().from(installation).where(eq(installation.key, key));
      const history = await historyFor(db, key);
      await check(db, row, candidate, history);
      await bindings.selection(db, { id: row?.id ?? crypto.randomUUID(), key,
        services: candidate.manifest.services, signatures: candidate.contracts?.services ?? {} }, true);
      return { revision: row?.revision ?? 0, configRevision: row?.configRevision ?? 0 };
    },
    async select(
      key: string,
      digest: string | null,
      revision: number,
      actorId: string,
      candidate?: Candidate & { bytes: Uint8Array },
      configRevision?: number,
      confirmedTheme?: ThemeConfirmation,
    ) {
      if (candidate && (!digest || candidate.digest !== digest || candidate.manifest.key !== key))
        throw new ExtensionError(422, "确认摘要不匹配", "EXTENSION_CONFIRMATION_MISMATCH");
      // Artifacts are immutable by (key, digest). Validate historical manifests before taking selectionLock
      // so full PNG inflation never blocks concurrent member theme updates, while preserving all lock-time error precedence.
      let prefetchedHistory: Candidate & { supported: boolean } | undefined;
      if (!candidate && digest) {
        const [prefetched] = await db.select({ digest: artifact.digest, available: artifact.available, manifest: artifact.manifest })
          .from(artifact).where(and(eq(artifact.key, key), eq(artifact.digest, digest))).limit(1);
        if (prefetched?.available) {
          prefetchedHistory = { digest: prefetched.digest, manifest: prefetched.manifest, supported: isSupportedManifest(prefetched.manifest) };
        }
      }
      let upload: string | undefined;
      try {
        const change = async (tx: DB) => {
          await tx.execute(selectionLock);
          if (candidate) await tx.insert(installation).values({ key }).onConflictDoNothing();
          // A preview taken during cleanup must not silently become valid when deletion releases its lock.
          const [row] = await tx
            .select()
            .from(installation)
            .where(eq(installation.key, key))
            .for("update", candidate ? { skipLocked: true } : {});
          if (!row) throw candidate ? changed() : new ExtensionError(404, "未安装此扩展", "EXTENSION_NOT_INSTALLED");
          if (row.cleanupDigests.length) throw pending();
          // 已停用时仍接受重复停用。残留进程的清理按原修订重试，不能用停用递增修订来绕过它。
          if (row.runtimeCleanup && (digest || row.desired)) throw cleaning();
          if (row.uninstalled && !candidate) throw new ExtensionError(409, "此扩展已卸载，请重新上传并确认信任", "EXTENSION_UNINSTALLED");
          if (configRevision !== undefined && row.configRevision !== configRevision) throw changed();
          // A same-digest upload can repair a missing archive without changing the revision.
          if (candidate?.manifest.theme) await requireThemeManager(tx, actorId, deps?.identity.activePlatformPermission);
          if (row.desired === digest) {
            if (candidate && row.revision === revision) await verifyOrRepairArchive(store, candidate.bytes, candidate.digest);
            return { id: row.id, revision: row.revision, retained: undefined };
          }
          if (row.revision !== revision) throw changed();
          let features: string[] = [];
          let retained: Map<string, string[]> | undefined;
          if (digest) {
            const history = await historyFor(tx, key);
            const existing = history.find((item) => item.digest === digest);
            const target = candidate ?? (existing?.available ? prefetchedHistory : undefined);
            if (!target) throw changed();
            // 历史选择直接使用数据库清单，不经过上传时的 ZIP 预检。
            if (!candidate) {
              if (prefetchedHistory?.digest !== target.digest) throw changed();
              if (!prefetchedHistory.supported)
                throw new ExtensionError(422, "请按当前契约重新构建扩展", "EXTENSION_CONTRACT_INVALID");
            }
            if (!candidate && target.manifest.theme) await requireThemeManager(tx, actorId, deps?.identity.activePlatformPermission);
            await check(tx, row, target, history);
            features = Object.keys(target.manifest.features ?? {});
            const serviceSignatures = candidate?.contracts?.services ?? existing?.serviceSignatures ?? {};
            retained = await bindings.selection(tx, { id: row.id, key, services: target.manifest.services, signatures: serviceSignatures });
            if (candidate && existing?.available) await verifyOrRepairArchive(store, candidate.bytes, candidate.digest);
            else if (candidate) {
              if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
              const { manifest } = candidate;
              if (existing) await tx.update(artifact).set({ available: true }).where(eq(artifact.id, existing.id));
              else await tx.insert(artifact).values({ key, version: manifest.version, digest, manifest, serviceSignatures });
              upload = digest;
            }
          } else {
            retained = await bindings.selection(tx, row.id);
            // A disabled or failed theme may have no live generation in safe mode.
            if (await hasThemeHistory(tx, key)) {
              await requireThemeManager(tx, actorId, deps?.identity.activePlatformPermission);
              await revokeTheme(tx, key, actorId, confirmedTheme);
            }
          }
          await tx
            .update(installation)
            .set({ revision: revision + 1, desired: digest, failure: null, uninstalled: false,
              // 保留运行包摘要供重启前的静态页面和卸载检查，不能靠重选同摘要恢复旧代次。
              ...(!digest && row.generation && { generation: null, runtimeCleanup: { retries: 0 } }),
            })
            .where(eq(installation.id, row.id));
          if (digest) {
            await tx.insert(extensionEvent).values({ installationId: row.id, digest, actorId, action: row.uninstalled ? "reinstall" : "select", details: { features } });
          } else await audit(tx, row.id, "disable", null, actorId);
          if (upload && candidate) await saveArchive(store, candidate.bytes, upload);
          return { id: row.id, revision: revision + 1, retained };
        };
        return await db.transaction(async tx => {
          // Bound the whole disable, including advisory and row locks, even for old clients
          // omitting the policy revision. Recheck under the lock before revoking anything.
          if (digest === null && (confirmedTheme !== undefined || await hasThemeHistory(tx, key)))
            return withThemeStorage(tx, () => change(tx));
          return change(tx);
        });
      } catch (error) {
        if (!upload) throw error;
        await discardUpload(key, upload, actorId).catch(() => {
          throw new ExtensionError(503, "未能确认扩展包清理结果，请检查对象存储", "EXTENSION_CLEANUP_UNKNOWN");
        });
        if (error instanceof ExtensionError) throw error;
        throw new ExtensionError(503, "保存扩展包失败，请检查对象存储", "EXTENSION_ARCHIVE_SAVE_FAILED");
      }
    },

    /** Commit revocation before deleting ZIPs. The same installation lock fences retries from trusted re-uploads. */
    async uninstall(id: string, revision: number, actorId: string) {
      if (deps?.safe) throw new ExtensionError(409, "请退出安全模式并确认已停用后再卸载", "EXTENSION_UNINSTALL_SAFE_MODE");
      const next = await db.transaction(async (tx) => {
        await tx.execute(selectionLock);
        const [row] = await tx.select().from(installation).where(eq(installation.id, id)).for("update");
        if (!row) throw new ExtensionError(404, "未安装此扩展", "EXTENSION_NOT_INSTALLED");
        if (row.revision !== revision) throw changed();
        if (row.runtimeCleanup) throw cleaning();
        if (row.uninstalled) return row.revision;
        if (row.desired || row.running || row.generation) throw new ExtensionError(409, "请先停用扩展并重启，确认停用后再卸载", "EXTENSION_UNINSTALL_ACTIVE");
        await bindings.selection(tx, id);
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
            return { id, revision: next, cleanupPending: true, code: "EXTENSION_CLEANUP_FAILED",
              message: "已卸载，安装包清理未完成，请重试清理" };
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
      if (!event) throw new ExtensionError(409, "该重启请求已受理，请重新检查状态", "EXTENSION_RESTART_ACCEPTED");
    },
    async publish(rows: Row[], active: DirectoryActivation[], failures: ReadonlyMap<string, LoadFailure>, blocked: ReadonlySet<string>,
      plan?: { revision: number; policy: BindingPolicy; assertReady(): void }) {
      await db.transaction(async (tx) => {
        await tx.execute(selectionLock);
        if (plan) await bindings.publish(tx, plan.revision, plan.policy);
        for (const row of rows) {
          const item = active.find((a) => a.id === row.id);
          const failure = row.desired ? failures.get(row.id) : undefined;
          const [current] = await tx.select().from(installation).where(eq(installation.id, row.id)).for("update");
          if (current.revision !== row.revision || current.configRevision !== row.configRevision) throw changed();
          await tx
            .update(installation)
            .set({
              generation: item ? String(item.generation) : null,
              running: item?.digest ?? null,
              failure: failure ?? null,
              // 撤销旧代次时同步留下待清理标记；后续重启不覆盖已有失败和重试进度。
              ...(blocked.has(row.id) && { runtimeCleanup: { retries: 0 } }),
            })
            .where(eq(installation.id, row.id));
          if (failure) await audit(tx, row.id, "failed", row.desired);
          if (item) await audit(tx, row.id, "activate", item.digest);
          else if (!failure && (row.desired || row.running)) await audit(tx, row.id, "disabled", row.desired);
        }
        await syncDirectorySources(tx, active);
        // 等待数据库锁和同步目录期间，已握手的进程可能退出。提交前最后一次同步检查，失败连同审计和成功摘要一起回滚。
        plan?.assertReady();
      });
    },
    async scoped(row: Row, owner: Owner) {
      return scoped(db, row.id, owner);
    },
    async configure(row: Row, actorId: string, sealed: string, expectedRevision: number, owner?: Owner, signal?: AbortSignal) {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(installation).where(eq(installation.id, row.id)).for("update");
        if (!row.generation || !current?.desired || current.generation !== row.generation) throw changed();
        // 运行版已校验过补丁。切版前仍可保存，但新密文也必须能被目标版本读取。
        if (current.desired !== current.running) {
          const [target] = await tx.select({ manifest: artifact.manifest }).from(artifact).where(eq(artifact.digest, current.desired));
          if (!deps || !target) throw changed();
          if (owner) configuration(deps.secret, current, target.manifest, owner, { sealed, revision: expectedRevision + 1 });
          else configuration(deps.secret, { ...current, sealed }, target.manifest);
        }
        signal?.throwIfAborted();
        if (owner) {
          const previous = await scoped(tx, row.id, owner);
          if ((previous?.revision ?? 0) !== expectedRevision) throw changed();
          const values = { sealed, revision: expectedRevision + 1 };
          if (previous) await tx.update(scopedConfig).set(values).where(eq(scopedConfig.id, previous.id));
          else await tx.insert(scopedConfig).values({ ...values, installationId: row.id, ownerId: owner.id, scope: owner.scope });
        } else {
          if (current.configRevision !== expectedRevision || row.configRevision !== expectedRevision) throw changed();
          await tx.update(installation).set({ sealed, configRevision: expectedRevision + 1 }).where(eq(installation.id, row.id));
        }
        await audit(tx, row.id, "configure", row.running, actorId);
        signal?.throwIfAborted();
        return expectedRevision + 1;
      });
    },
  };
}
