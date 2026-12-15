import { can } from "@mothership/authorization";
import { isDeepStrictEqual } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import { validateGroupSet } from "@mothership/console-sdk";
import type { Activate, Contribution } from "@mothership/console-sdk/server";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import { requiresRestart, type CatalogItem, type SelectionResult } from "../../contracts";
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

/** Each package owns one Cordis fiber. Failed activations never publish partial contributions. */
async function activateLive(context: Context, row: Row, archive: Archive, generation: string): Promise<Live> {
  let contribution: Contribution | undefined;
  async function load(): Promise<Contribution> {
    const module: { activate: Activate } | undefined = archive.server
      ? await import("data:text/javascript;base64," + Buffer.from(archive.server + "\n// " + generation).toString("base64"))
      : undefined;
    return module ? module.activate({ installationId: row.id }) : {};
  }
  const fiber = await context.plugin({
    name: row.key,
    async apply(ctx) {
      // A pending asynchronous initializer must not block login and the recovery UI.
      const pending = load();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const api = await Promise.race([
          pending,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 10_000);
          }),
        ]);
        if (api === null) {
          void pending.then((late) => late?.dispose?.()).catch(() => {});
          return;
        }
        ctx.effect(() => async () => {
          try {
            await api?.dispose?.();
          } catch {
            console.warn("Extension cleanup failed: %s", row.key);
          }
        });
        if (api && matches(archive.manifest.operations, api.handlers) && matches(archive.manifest.resources, api.resources) &&
            matches(archive.manifest.schedules ?? [], api.schedules))
          contribution = api;
      } catch {
        /* Third-party errors can include secrets. Only report the stage. */
      } finally {
        clearTimeout(timer);
      }
    },
  });
  if (!contribution) {
    await fiber.dispose();
    throw new ExtensionError(422, "激活失败，请检查服务端入口和处理器声明");
  }
  return { ...archive, generation, id: row.id, contribution, fiber, abort: new AbortController() };
}

async function disposeLive(item: Live) {
  item.abort.abort();
  try {
    await item.fiber.dispose();
  } catch {
    console.warn("Extension cleanup failed: %s", item.manifest.key);
  }
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const repo = installations(deps.db, deps);
  const context = new Context();
  const live = new Map<string, Live>();
  let hasOrganizationEntries = false;
  // Selection and hot lifecycle transitions share one queue; non-hot selections still use it so revisions stay ordered.
  let queue: Promise<unknown> = Promise.resolve();
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.then(() => undefined, () => undefined);
    return run;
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
        live.set(row.id, await activateLive(context, row, archive, crypto.randomUUID()));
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
      return item && row.running === item.digest && row.generation === item.generation ? [{ row, item }] : [];
    });
  }
  async function find(id: string) {
    const match = (await current()).find((v) => v.row.id === id);
    if (!match) throw new ExtensionError(404, "扩展未生效");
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
  async function scheduleProvider(item: Live, row: Row): Promise<Provider | undefined> {
    const { manifest, id } = item;
    if (!manifest.schedules?.length) return;
    return {
      source: "extension",
      ownerId: id,
      owner: manifest.key,
      version: manifest.version,
      reinstall: await repo.latestReinstall(id),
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

  async function syncSchedules(id: string, provider: Provider | null) {
    try {
      await deps.scheduleSwap?.(id, provider);
    } catch {
      console.warn("Extension schedule sync failed: %s", id);
    }
  }
  const failureState = (liveItem: Live | undefined, failure: string) => ({
    running: liveItem?.digest ?? null,
    generation: liveItem?.generation ?? null,
    failure,
  });

  /** Bring live code and durable row in line for hot-capable packages. The old generation stays active until replacement succeeds. */
  async function reconcileInner(id: string, actorId?: string): Promise<{ applied: boolean; requiresRestart?: boolean; failure?: string }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = (await repo.all()).find((entry) => entry.id === id);
      const liveItem = live.get(id);
      if (!row || row.uninstalled) {
        if (liveItem) {
          live.delete(id);
          await syncSchedules(id, null);
          await disposeLive(liveItem);
        }
        return { applied: true };
      }
      if (deps.safe) return { applied: false, requiresRestart: true, failure: "安全模式，已跳过外部代码" };
      const targetDigest = row.desired;
      if (!targetDigest) {
        if (liveItem) {
          live.delete(id);
          liveItem.abort.abort();
          await syncSchedules(id, null);
          await disposeLive(liveItem);
        }
        if (liveItem || row.running || row.generation || row.failure) {
          const settled = await repo.settle(id, null, row.revision, { running: null, generation: null, failure: null }, actorId);
          if (!settled) continue;
        }
        return { applied: true };
      }
      let archive: Archive;
      try {
        archive = await readArchive(deps.objectStore, targetDigest);
        if (row.key !== archive.manifest.key) throw new ExtensionError(422, "包键不符");
        if (requiresRestart(archive.manifest)) return { applied: false, requiresRestart: true };
      } catch (error) {
        const message = error instanceof ExtensionError ? error.message : "归档读取失败";
        const settled = await repo.settle(id, targetDigest, row.revision, failureState(liveItem, message), actorId);
        if (!settled) continue;
        return { applied: false, failure: message };
      }
      if (liveItem && liveItem.digest === targetDigest) {
        if (row.running !== liveItem.digest || row.generation !== liveItem.generation || row.failure !== null) {
          const settled = await repo.settle(id, targetDigest, row.revision, {
            running: liveItem.digest, generation: liveItem.generation, failure: null,
          }, actorId);
          if (!settled) continue;
        }
        return { applied: true };
      }
      let newLive: Live | undefined;
      try {
        configuration(deps.secret, row, archive.manifest);
        const others = [...live.entries()].filter(([key]) => key !== id).map(([, item]) => item.manifest);
        validateGroupSet([archive.manifest, ...others]);
        newLive = await activateLive(context, row, archive, crypto.randomUUID());
      } catch (error) {
        const message = error instanceof ExtensionError ? error.message :
          error instanceof Error && error.message.startsWith("导航") ? error.message : "激活失败，请检查服务端入口和处理器声明";
        const settled = await repo.settle(id, targetDigest, row.revision, failureState(liveItem, message), actorId);
        if (!settled) continue;
        return { applied: false, failure: message };
      }
      let settled: boolean;
      try {
        settled = await repo.settle(id, targetDigest, row.revision, {
          running: newLive.digest, generation: newLive.generation, failure: null,
        }, actorId);
      } catch (error) {
        await disposeLive(newLive);
        throw error;
      }
      if (!settled) {
        await disposeLive(newLive);
        continue;
      }
      live.set(id, newLive);
      const { pages, slots, operations } = archive.manifest;
      hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry);
      if (liveItem) liveItem.abort.abort();
      const provider = await scheduleProvider(newLive, row);
      await syncSchedules(id, provider ?? null);
      if (liveItem) await disposeLive(liveItem);
      return { applied: true };
    }
    return { applied: false, failure: "扩展状态已变化，请刷新后重试" };
  }

  return {
    start,
    repo,
    registry,
    async select(
      key: string,
      digest: string | null,
      revision: number,
      actorId: string,
      candidate?: Parameters<typeof repo.select>[4],
      configRevision?: number,
    ): Promise<SelectionResult> {
      return serialize(async () => {
        const before = (await repo.list()).find((entry) => entry.key === key);
        const liveItem = before ? live.get(before.id) : undefined;
        const runningDigest = liveItem?.digest ?? before?.running ?? null;
        const runningManifest = liveItem?.manifest ?? (runningDigest ? before?.history.find((h) => h.digest === runningDigest)?.manifest : undefined);
        const targetManifest = digest ? candidate?.manifest ?? before?.history.find((h) => h.digest === digest)?.manifest : undefined;
        const restartRequired = !!deps.safe || (!!runningManifest && requiresRestart(runningManifest)) ||
          (!!targetManifest && requiresRestart(targetManifest));
        const saved = await repo.select(key, digest, revision, actorId, candidate as Parameters<typeof repo.select>[4], configRevision);
        if (restartRequired) {
          deps.scheduleAvailability?.(saved.id, !!digest);
          return { ...saved, applied: false, requiresRestart: true };
        }
        const outcome = await reconcileInner(saved.id, actorId);
        if (outcome.requiresRestart) {
          deps.scheduleAvailability?.(saved.id, !!digest);
          return { ...saved, applied: false, requiresRestart: true };
        }
        return { ...saved, applied: outcome.applied, requiresRestart: false, ...(outcome.failure ? { failure: outcome.failure } : {}) };
      });
    },
    async uninstall(id: string, revision: number, actorId: string) {
      // Do not queue archive cleanup: a blocked object store must not block unrelated selection previews/uploads.
      const result = await repo.uninstall(id, revision, actorId);
      const liveItem = live.get(id);
      if (liveItem) {
        live.delete(id);
        await syncSchedules(id, null);
        await disposeLive(liveItem);
      }
      return result;
    },
    async schedules(): Promise<Provider[]> {
      const providers: Provider[] = [];
      for (const { row, item } of await current()) {
        const provider = await scheduleProvider(item, row);
        if (provider) providers.push(provider);
      }
      return providers;
    },
    hasOrganizationEntries: () => hasOrganizationEntries,
    async close() {
      for (const item of live.values()) item.abort.abort();
      live.clear();
      await context.fiber.dispose();
    },
    async hasDirectory() {
      return (await current()).some(({ item }) => item.manifest.directory);
    },
    async appearance() {
      return (await current()).find((v) => v.item.manifest.appearance)?.item.manifest.appearance ?? null;
    },
    async catalog(actor: ExtensionActor) {
      return (await current()).map(({ item }) => project(actor, item)).filter((c) => c.pages.length || c.slots.length);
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
