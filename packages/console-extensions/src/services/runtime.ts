import { can } from "@mothership/authorization";
import { isDeepStrictEqual } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import { validateGroupSet } from "@mothership/console-sdk";
import type { Activate, Contribution } from "@mothership/console-sdk/server";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import { restartReason, type CatalogItem, type SelectionResult } from "../../contracts";
import { installations, type Row } from "../repositories/installations";
import { ExtensionError, type Dependencies, type ExtensionActor } from "../types";
import { readArchive } from "./archive";
import { extensionStorage } from "./storage";
import { configuration, permitted, invoke, organizationEntry, modelAccess } from "./operations";

type Archive = Awaited<ReturnType<typeof readArchive>>;
type Live = Archive & {
  generation: string;
  id: string;
  contribution: Contribution;
  fiber: { dispose(): Promise<unknown> | void };
  abort: AbortController;
};
function matches(keys: { key: string }[], handlers: Record<string, unknown> = {}) {
  return (
    keys.length === Object.keys(handlers).length &&
    keys.every((k) => Object.hasOwn(handlers, k.key) && typeof handlers[k.key] === "function")
  );
}

// 清理不占用管理写入计数。超时不是成功：同键直到真正退出或受控重启才能复用。
function cleanupTracker() {
  const pending = new Map<string, { message: string; done: Promise<boolean> }>();
  function track(key: string, work: Promise<unknown>) {
    const prior = pending.get(key);
    const state = { message: "正在清理旧实例", done: Promise.resolve(true) };
    pending.set(key, state);
    const timer = setTimeout(() => { state.message = "旧实例清理超时，请等待退出或重启控制台"; }, 5_000);
    state.done = Promise.all([prior?.done, work]).then(([ok]) => {
      if (ok === false) { state.message = prior!.message; return false; }
      if (pending.get(key) === state) pending.delete(key);
      return true;
    }, () => { state.message = "旧实例清理失败，请重启控制台"; return false; }).finally(() => clearTimeout(timer));
  }
  function retire(item: Live) {
    item.abort.abort();
    track(item.manifest.key, Promise.resolve().then(async () => {
      try { await item.contribution.dispose?.(); } finally { await item.fiber.dispose(); }
    }));
  }
  return { track, retire, status: (key: string) => pending.get(key)?.message };
}

/** 每代独立的 Cordis 上下文，迟到的激活只能清理，不能重新发布。 */
async function activateLive(row: Row, archive: Archive, cleanup: ReturnType<typeof cleanupTracker>): Promise<Live> {
  const generation = crypto.randomUUID();
  const context = new Context();
  let contribution: Contribution | undefined;
  async function load(): Promise<Contribution> {
    const module: { activate: Activate } | undefined = archive.server
      ? await import("data:text/javascript;base64," + Buffer.from(archive.server + "\n// " + generation).toString("base64"))
      : undefined;
    return module ? module.activate({ installationId: row.id }) : {};
  }
  await context.plugin({
    name: row.key,
    async apply() {
      const pending = load();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const api = await Promise.race([
          pending,
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 10_000); }),
        ]);
        if (api === null) {
          cleanup.track(row.key, pending.then(late => late?.dispose?.(), () => undefined));
        } else if (api && matches(archive.manifest.operations, api.handlers) && matches(archive.manifest.resources, api.resources) &&
            matches(archive.manifest.schedules ?? [], api.schedules)) {
          contribution = api;
        } else if (api?.dispose) cleanup.track(row.key, Promise.resolve().then(() => api.dispose?.()));
      } catch {
        // 扩展异常可能含密钥，只对外报告阶段。
      } finally {
        clearTimeout(timer);
      }
    },
  });
  if (!contribution) {
    await context.fiber.dispose();
    throw new ExtensionError(422, "激活失败，请检查服务端入口和处理器声明");
  }
  return { ...archive, generation, id: row.id, contribution, fiber: context.fiber, abort: new AbortController() };
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const repo = installations(deps.db, deps);
  const cleanup = cleanupTracker();
  const live = new Map<string, Live>();
  const changing = new Set<string>();
  const publishing = new Set<string>();
  let hasOrganizationEntries = false;
  async function exclusive<T>(key: string, work: () => Promise<T>) {
    if (changing.has(key)) throw new ExtensionError(409, "扩展正在变更，请刷新后重试");
    changing.add(key);
    try { return await work(); } finally { changing.delete(key); }
  }
  async function start() {
    const rows = await repo.all();
    const failures = new Map<string, string>();
    // Validate all selected groups before importing modules. A conflict disables both owners.
    const archives = new Map<string, Archive>();
    for (const row of rows) {
      if (!row.desired) continue;
      if (deps.safe) {
        failures.set(row.id, "安全模式，已跳过外部代码");
        continue;
      }
      try {
        const archive = await readArchive(deps.objectStore, row.desired);
        if (row.key !== archive.manifest.key) throw new ExtensionError(422, "包键不符");
        archives.set(row.id, archive);
      } catch (error) {
        failures.set(row.id, error instanceof ExtensionError ? error.message : "归档读取失败");
      }
    }
    type Group = NonNullable<Archive["manifest"]["groups"]>[number];
    const owners = new Map<string, { id: string; group: Group }[]>();
    for (const [id, archive] of archives)
      for (const group of archive.manifest.groups ?? []) {
        const entries = owners.get(group.key) ?? [];
        entries.push({ id, group });
        owners.set(group.key, entries);
      }
    for (const entries of owners.values()) {
      const definition = entries[0]!.group;
      if (entries.some(({ group }) => !isDeepStrictEqual(group, definition))) {
        for (const { id } of entries) failures.set(id, "导航分组冲突 " + definition.key + "，请调整扩展版本");
      }
    }
    for (const row of rows) {
      const archive = archives.get(row.id);
      if (!archive || failures.has(row.id)) continue;
      try {
        if (archive.manifest.appearance && [...live.values()].some((v) => v.manifest.appearance))
          throw new ExtensionError(409, "已有生效的品牌扩展");
        configuration(deps.secret, row, archive.manifest);
        live.set(row.id, await activateLive(row, archive, cleanup));
        const { pages, slots, operations } = archive.manifest;
        hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry);
      } catch (error) {
        failures.set(row.id, error instanceof ExtensionError ? error.message : "归档读取或配置解密失败");
      }
    }
    await repo.publish(
      rows,
      [...live.values()].map(({ id, digest, generation, manifest }) => ({
        id,
        digest,
        generation,
        directory: manifest.directory,
        knowledgePolicy: manifest.knowledgePolicy,
        name: manifest.key,
        configRevision: rows.find((r) => r.id === id)!.configRevision,
      })),
      failures,
    );
  }
  async function current(db = deps.db) {
    if (!live.size) return [];
    return (await installations(db).all()).flatMap((row) => {
      const item = live.get(row.id);
      return item && !publishing.has(row.id) && row.running === item.digest && row.generation === item.generation ? [{ row, item }] : [];
    });
  }
  async function find(id: string) {
    const match = (await current()).find((v) => v.row.id === id);
    if (!match?.row.desired) throw new ExtensionError(404, "扩展未生效");
    return match;
  }
  const registry: ResourceRegistry = async (db, actor) =>
    (await current(db)).flatMap(({ item }) =>
      item.manifest.resources
        .filter((r) => !actor || !r.pageKey || item.manifest.pages.some((p) => p.key === r.pageKey && permitted(actor, p)))
        .map((r) => ({
          ...r,
          groups: item.manifest.groups?.filter((group) => group.key === r.group),
          installationId: item.id,
          generation: item.generation,
          packageKey: item.manifest.key,
          run: item.contribution.resources![r.key],
        })),
    );
  function project(actor: ExtensionActor, item: Live): CatalogItem {
    const { id, digest, generation, manifest } = item;
    const allow = (entry: Parameters<typeof permitted>[1]) => permitted(actor, entry);
    const pages = manifest.pages.filter(allow).flatMap((page) => {
      const type = manifest.resources.find((r) => r.pageKey === page.key);
      if (!type) return [page];
      return can(actor, "extensionResource.read") ? [{ ...page, resourceType: manifest.key + "." + type.key }] : [];
    });
    const slots = manifest.slots.filter(allow);
    const operations = manifest.operations.filter(allow);
    const scoped = pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry);
    return {
      id,
      digest,
      generation,
      key: manifest.key,
      organizationId: scoped ? actor.member?.organizationId : undefined,
      directory: manifest.directory && can(actor, "extension.manage"),
      groups: manifest.groups?.filter((group) => pages.some((page) => page.group === group.key)),
      pages,
      slots,
      operations,
    };
  }
  async function scheduleProvider(item: Live): Promise<Provider | undefined> {
    const { manifest, id } = item;
    if (!manifest.schedules?.length) return;
    return {
      source: "extension",
      ownerId: id,
      owner: manifest.key,
      version: manifest.version,
      reinstall: await repo.latestReinstall(id),
      blocked: () => publishing.has(id),
      tasks: manifest.schedules.map(task => ({
        ...task,
        async execute(context) {
          const currentRow = (await repo.all()).find((entry) => entry.id === id);
          if (!currentRow || !currentRow.desired || currentRow.running !== item.digest || currentRow.generation !== item.generation ||
              live.get(id) !== item) throw new ExtensionError(409, "扩展已停用");
          const signal = AbortSignal.any([context.signal, item.abort.signal]);
          signal.throwIfAborted();
          const config = configuration(deps.secret, currentRow, manifest);
          await item.contribution.schedules![task.key]({
            ...context,
            signal,
            installationId: id,
            scheduleKey: task.key,
            config: { read() { signal.throwIfAborted(); return config.read(); } },
            secrets: { get(name) { signal.throwIfAborted(); return config.get(name); } },
            ...(manifest.requires.includes("storage") && { storage: extensionStorage(deps.objectStore, id, signal, true) }),
            ...(manifest.requires.includes("models") && { models: modelAccess(deps.models, currentRow, signal) }),
          });
        },
      })),
    };
  }

  async function apply(row: Row, actorId: string, confirm: () => Promise<void>) {
    const { id, desired } = row;
    const old = live.get(id);
    let next: Live | undefined;
    let publish: (() => void) | undefined;
    let stage = "归档读取失败";
    try {
      if (desired) {
        const archive = await readArchive(deps.objectStore, desired);
        if (row.key !== archive.manifest.key) throw new ExtensionError(422, "包键不符");
        configuration(deps.secret, row, archive.manifest);
        stage = "激活失败，请检查服务端入口和处理器声明";
        next = await activateLive(row, archive, cleanup);
      }
      stage = "任务准备或发布失败，请检查调度中心后重试";
      const provider = next && deps.prepareSchedules ? await scheduleProvider(next) : null;
      await confirm();
      if (next?.manifest.groups) {
        validateGroupSet([next.manifest, ...[...live.values()].filter(item => item !== old).map(item => item.manifest)]);
      }
      publishing.add(id);
      publish = await repo.settle(row, { running: desired, generation: next?.generation ?? null, failure: null }, actorId,
        async (tx, current) => {
          // 候选只收到安装 ID。旧代次在激活期间保存的配置必须按新声明重新解密校验。
          if (next && current.configRevision !== row.configRevision) configuration(deps.secret, current, next.manifest);
          if (provider || old?.manifest.schedules) return deps.prepareSchedules?.(tx, id, provider ?? null);
        });
    } catch (error) {
      if (next) cleanup.retire(next);
      const failure = error instanceof ExtensionError ? error.message :
        error instanceof Error && error.message.startsWith("导航") ? error.message : stage;
      try {
        await repo.settle(row, { running: row.running, generation: row.generation, failure }, actorId);
      } finally {
        publishing.delete(id);
      }
      if (error instanceof ExtensionError && (error.status === 401 || error.status === 403)) throw error;
      return { applied: false, failure };
    }
    // 提交后到换表之间没有 await。若进程中断，启动时从期望状态重建，不复用旧代次。
    if (next) {
      live.set(id, next);
      const { pages, slots, operations } = next.manifest;
      hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry);
    } else live.delete(id);
    publish?.();
    publishing.delete(id);
    if (old) cleanup.retire(old);
    return { applied: true };
  }

  return {
    start,
    repo,
    registry,
    cleanupStatus: cleanup.status,
    async select(
      key: string,
      digest: string | null,
      revision: number,
      actorId: string,
      confirm: () => Promise<void>,
      candidate?: Parameters<typeof repo.select>[4],
      configRevision?: number,
    ): Promise<SelectionResult> {
      return exclusive(key, async () => {
        const blocked = cleanup.status(key);
        if (digest && blocked) throw new ExtensionError(409, blocked);
        const saved = await repo.select(key, digest, revision, actorId, candidate, configRevision);
        const row = (await repo.all()).find(entry => entry.id === saved.id)!;
        const old = live.get(saved.id);
        if (!digest) {
          old?.abort.abort();
          deps.scheduleAvailability?.(saved.id, false);
        }
        const target = digest ? candidate?.manifest ?? (await repo.list()).find(i => i.id === row.id)?.history.find(h => h.digest === digest)?.manifest : undefined;
        const reason = restartReason(!!deps.safe, old?.manifest, target);
        if (reason) {
          if (digest && old?.abort.signal.aborted) {
            old.abort = new AbortController();
            deps.scheduleAvailability?.(row.id, true);
          }
          return { ...saved, applied: false, requiresRestart: true };
        }
        // 同摘要只有在实际代次和任务都完整时才是幂等命中。
        if (old && old.digest === digest && row.running === digest && row.generation === old.generation &&
            !old.abort.signal.aborted && !row.failure && deps.schedulesReady?.(row.id) !== false)
          return { ...saved, applied: true, requiresRestart: false };
        return { ...saved, requiresRestart: false, ...await apply(row, actorId, confirm) };
      });
    },
    async uninstall(id: string, revision: number, actorId: string) {
      const row = (await repo.all()).find(entry => entry.id === id);
      if (!row) throw new ExtensionError(404, "未安装此扩展");
      return exclusive(row.key, () => {
        const blocked = cleanup.status(row.key);
        if (blocked) throw new ExtensionError(409, blocked);
        return repo.uninstall(id, revision, actorId);
      });
    },
    async schedules(): Promise<Provider[]> {
      const providers: Provider[] = [];
      for (const { item } of await current()) {
        const provider = await scheduleProvider(item);
        if (provider) providers.push(provider);
      }
      return providers;
    },
    hasOrganizationEntries: () => hasOrganizationEntries,
    async close() {
      const closing = [...live.values()];
      live.clear();
      await Promise.all(closing.map(async item => {
        item.abort.abort();
        try { await item.contribution.dispose?.(); } catch { console.warn("扩展清理失败：%s", item.manifest.key); }
        finally { await item.fiber.dispose(); }
      }));
    },
    async hasDirectory() {
      return (await current()).some(({ item }) => item.manifest.directory);
    },
    async appearance() {
      return (await current()).find((v) => v.item.manifest.appearance)?.item.manifest.appearance ?? null;
    },
    async catalog(actor: ExtensionActor) {
      return (await current()).filter(({ row }) => row.desired).map(({ item }) => project(actor, item)).filter((c) => c.pages.length || c.slots.length);
    },
    async asset(actor: ExtensionActor, id: string, digest: string) {
      const { item } = await find(id);
      const view = project(actor, item);
      if (digest !== item.digest || !item.web) throw new ExtensionError(404, "入口不存在");
      if (!(view.pages.length || view.slots.length)) throw new ExtensionError(403, "无页面权限");
      return new Response(item.web, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
    async call(actor: ExtensionActor, request: Request, id: string, operation: string, input: unknown,
      stream?: { principal(): Promise<ExtensionActor>; track(signal: AbortSignal): void }) {
      const { row, item } = await find(id);
      if (request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面");
      return invoke(repo, deps, row, item.manifest, item.contribution, actor, request, operation, input, stream, item.abort.signal);
    },
  };
}
