import { can } from "@mothership/authorization";
import { ObjectStoreError } from "@mothership/oss";
import { isDeepStrictEqual } from "node:util";
import { ExtensionWorker } from "./worker/supervisor";
import { workerReleased } from "./worker/lock";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import type { CatalogItem } from "../../contracts";
import { installations, type Row } from "../repositories/installations";
import { ExtensionError, type Dependencies, type ExtensionActor } from "../types";
import { loadError, activationFailure, loadFailure, type LoadFailure } from "../errors";
import { readArchive } from "./archive";
import { storageFor } from "./storage";
import { configuration } from "../configuration";
import { canConfigure, settings, permitted, invoke, organizationEntry, modelAccess } from "./operations";
import type { ConfigScope } from "@mothership/console-sdk";
import { management } from "./management";
import { GenerationScope } from "./lifecycle/scope";
import { runtimeCleanup } from "./lifecycle/cleanup";

type Archive = Awaited<ReturnType<typeof readArchive>>;
type Live = Archive & {
  generation: string;
  id: string;
  worker?: ExtensionWorker;
  scope: GenerationScope;
};

/** 纯页面和声明式包不创建进程。服务端代码只能由受监督的子进程导入。 */
async function activateLive(row: Row, archive: Archive, canRecover: (generation: string) => Promise<boolean>): Promise<Live> {
  const { server, manifest } = archive;
  const scope = new GenerationScope();
  const { generation } = scope;
  const worker = server ? new ExtensionWorker({
    installationId: row.id, source: server,
    handlers: manifest.operations.map(op => op.key),
    resources: manifest.resources.map(resource => resource.key),
    schedules: manifest.schedules?.map(task => task.key) ?? [],
  }, `${row.key}@${manifest.version}`, () => canRecover(generation)) : undefined;
  if (worker) {
    await worker.start();
    scope.own("worker", () => worker.close());
    scope.own("storage", () => worker.drainWrites());
  }
  return { ...archive, generation, id: row.id, worker, scope };
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const repo = installations(deps.db, deps);
  const live = new Map<string, Live>();
  const cleanup = runtimeCleanup(repo);
  const manage = management(deps, repo, id => live.get(id)?.worker?.health, cleanup.status);
  let hasOrganizationEntries = false;
  const reconciling = new Map<string, ReturnType<typeof setTimeout>>();

  // 只有确认停用已提交才撤销作用域。断线期间每个安装至多保留一个对账工作，不重放停用事务。
  async function reconcile(item: Live) {
    const { id, scope } = item;
    const row = await repo.deactivation(id).catch(() => {
      if (live.get(id) === item && !scope.signal.aborted && !reconciling.has(id)) {
        reconciling.set(id, setTimeout(() => {
          reconciling.delete(id);
          void reconcile(item);
        }, 1000));
      }
    });
    if (!row || row.desired !== null || row.generation !== null || !row.runtimeCleanup || live.get(id) !== item) return;
    if (!scope.signal.aborted) cleanup.start(id, row.revision, row.runtimeCleanup, scope);
    return { id, revision: row.revision };
  }
  async function start() {
    const rows = await repo.all();
    const failures = new Map<string, LoadFailure>();
    const blocked = new Set<string>();
    // Validate all selected groups before importing modules. A conflict disables both owners.
    const archives = new Map<string, Archive>();
    for (const row of rows) {
      // 锁属于安装而非候选版本。即使换成纯页面、进入安全模式或归档损坏，也不能遗失旧进程。
      if (row.runtimeCleanup) continue;
      if ((row.desired || row.running) && !workerReleased(row.id)) {
        blocked.add(row.id);
        continue;
      }
      if (!row.desired) continue;
      if (deps.safe) {
        failures.set(row.id, loadFailure("EXTENSION_SAFE_MODE"));
        continue;
      }
      try {
        const archive = await readArchive(deps.objectStore, row.desired);
        if (row.key !== archive.manifest.key) throw loadError(422, "EXTENSION_KEY_MISMATCH");
        archives.set(row.id, archive);
      } catch (error) {
        failures.set(row.id, error instanceof ObjectStoreError && error.code === "missing"
          ? loadFailure("EXTENSION_ARCHIVE_MISSING") : activationFailure(error, "EXTENSION_ARCHIVE_READ_FAILED"));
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
        for (const { id } of entries)
          failures.set(id, loadFailure("EXTENSION_GROUP_CONFLICT", { group: definition.key }));
      }
    }
    // 并行握手，按安装顺序发布。品牌仍由首个成功激活的安装独占。
    const published = Promise.withResolvers<boolean>();
    const staged = await Promise.all(rows.map(async row => {
      const archive = archives.get(row.id);
      if (!archive || failures.has(row.id)) return;
      try {
        configuration(deps.secret, row, archive.manifest);
      } catch (error) {
        failures.set(row.id, activationFailure(error, "EXTENSION_CONFIG_DECRYPT_FAILED"));
        return;
      }
      try {
        return await activateLive(row, archive, async generation =>
          await published.promise && live.get(row.id)?.generation === generation && await repo.active(row.id, generation));
      } catch (error) {
        // 预检与 Worker 握手之间仍可能出现锁竞争。普通激活失败不应留下清理限制。
        if (!workerReleased(row.id)) blocked.add(row.id);
        else failures.set(row.id, activationFailure(error, "EXTENSION_ACTIVATION_FAILED"));
      }
    }));
    let branded = false;
    for (const item of staged) {
      if (!item) continue;
      const { appearance, pages, slots, operations, config } = item.manifest;
      if (branded && appearance) {
        failures.set(item.id, loadFailure("EXTENSION_BRAND_ACTIVE"));
        await item.scope.retire();
        continue;
      }
      branded ||= !!appearance;
      live.set(item.id, item);
      hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) ||
        Object.values(config).some(field => field.scope === "organization");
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
      blocked,
    ).catch(async error => {
      published.resolve(false);
      await close();
      throw error;
    });
    published.resolve(true);
    for (const row of rows) {
      if (row.runtimeCleanup) cleanup.start(row.id, row.revision, row.runtimeCleanup);
      else if (blocked.has(row.id)) cleanup.start(row.id, row.revision, { retries: 0 });
    }
  }
  async function close() {
    // 已停用实例归清理队列所有，关机不能重放失败的释放或插件 dispose。
    const workers = Array.from(live.values(), item => item.scope.signal.aborted ? undefined : item.scope.retire());
    live.clear();
    for (const timer of reconciling.values()) clearTimeout(timer);
    reconciling.clear();
    await Promise.all([...workers, cleanup.close(), manage.drainModels()]);
  }
  async function current(db = deps.db) {
    if (!live.size) return [];
    return (await installations(db).all()).flatMap((row) => {
      const item = live.get(row.id);
      // 静态装配跟随运行摘要，停用提交至对账完成之间也不摘掉页面、入口文件和品牌。
      return item && row.running === item.digest ? [{ row, item }] : [];
    });
  }
  // 数据库先于内存撤销代次；重新选用同一摘要也不能使旧实例重新取得执行权。
  function executable(row: Row, item: Live) {
    return !!row.desired && row.generation === item.generation && !item.scope.signal.aborted;
  }
  async function find(id: string) {
    const match = (await current()).find((v) => v.row.id === id);
    if (!match) throw new ExtensionError(404, "扩展未生效", "EXTENSION_INACTIVE");
    return match;
  }
  const registry: ResourceRegistry = async (db, actor) =>
    (await current(db)).flatMap(({ row, item }) =>
      !executable(row, item) ? [] : item.manifest.resources
        .filter((r) => !actor || !r.pageKey || item.manifest.pages.some((p) => p.key === r.pageKey && permitted(actor, p)))
        .map((r) => ({
          ...r,
          groups: item.manifest.groups?.filter(group => group.key === r.group).map(group => {
            // 纯资源包不进入页面目录，只投影当前分组对应的词条。
            const key = "groups." + group.key;
            const translations = Object.entries(item.manifest.locales ?? {}).filter(([, dict]) => dict[key]);
            return translations.length ? { ...group, locales: Object.fromEntries(
              translations.map(([language, dict]) => [language, { [key]: dict[key] }]),
            ) } : group;
          }),
          installationId: item.id,
          generation: item.generation,
          packageKey: item.manifest.key,
          async run({ definition, input, signal }) {
            // 发布服务可能已持有旧的资源描述；执行时再核对停用与运行代次。
            if (!await repo.active(item.id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
            const result = await item.worker!.channel.request({ kind: "resource", key: r.key, definition, input },
              AbortSignal.any([signal, item.scope.signal]));
            if (typeof result !== "string") throw new ExtensionError(502, "资源返回格式无效", "EXTENSION_OUTPUT_INVALID");
            return result;
          },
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
    const configScopes = [...new Set(Object.values(manifest.config).map(field => field.scope))]
      .filter(scope => canConfigure(actor, scope));
    const scoped = pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) || configScopes.includes("organization");
    return {
      id,
      digest,
      generation,
      key: manifest.key,
      locales: manifest.locales,
      configScopes,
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
    if (!manifest.schedules?.length || !executable(row, item)) return;
    return {
      source: "extension",
      ownerId: id,
      owner: manifest.key,
      version: manifest.version,
      reinstall: await repo.latestReinstall(id),
      onRegistered: release => item.scope.own("schedule", release),
      tasks: manifest.schedules.map(task => ({
        ...task,
        async execute(context) {
          if (item.scope.signal.aborted) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const currentRow = await repo.running(id, item.generation);
          if (!currentRow.desired || live.get(id) !== item) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const { runId, scheduledAt, trigger } = context;
          await item.worker!.channel.request({ kind: "schedule", key: task.key, task: { runId, scheduledAt, trigger } },
            AbortSignal.any([context.signal, item.scope.signal]), signal => {
              // 仅首次访问时解密任务分派时的配置，避免并发轮换造成地址和密钥跨版本混用。
              let snapshot: ReturnType<typeof configuration> | undefined;
              const config = () => snapshot ??= configuration(deps.secret, currentRow, manifest);
              return {
                async authorize() {
                  if (!await repo.active(id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
                },
                config: { read: async () => config().read() },
                secrets: { get: async name => config().get(name) },
                storage: storageFor(deps.objectStore, repo.files, currentRow, signal, true, manifest, task.storage),
                models: modelAccess(deps.models, manifest, currentRow, signal, manage.retain),
              };
            });
        },
      })),
    };
  }

  return {
    start,
    manage,
    repo,
    registry,
    async schedules(): Promise<Provider[]> {
      const providers: Provider[] = [];
      for (const { row, item } of await current()) {
        const provider = await scheduleProvider(item, row);
        if (provider) providers.push(provider);
      }
      return providers;
    },
    hasOrganizationEntries: () => hasOrganizationEntries,
    close,
    disable(row: Row, revision: number, actorId: string, configRevision?: number) {
      const item = live.get(row.id);
      const commit = async () => {
        try {
          const result = await repo.select(row.key, null, revision, actorId, undefined, configRevision);
          if (item && !item.scope.signal.aborted) cleanup.start(row.id, result.revision, { retries: 0 }, item.scope);
          return result;
        } catch (error) {
          if (item && !item.scope.signal.aborted && !(error instanceof ExtensionError)) {
            const result = await reconcile(item);
            if (result?.revision === revision + 1) return result;
          }
          throw error;
        }
      };
      return item?.worker ? item.worker.exclusive(commit) : commit();
    },
    retryCleanup(id: string, revision: number, actorId: string) {
      return cleanup.retry(id, revision, actorId);
    },
    async retryWorker(id: string, generation: string, actorId: string) {
      const { item, row } = await find(id);
      if (!executable(row, item) || generation !== item.generation || item.worker?.health !== "tripped")
        throw new ExtensionError(409, "扩展状态已变化", "EXTENSION_STATE_CHANGED");
      await item.worker.retry(() => repo.auditWorkerRetry(id, generation, actorId));
      return { id, generation };
    },
    async hasDirectory() {
      return (await current()).some(({ row, item }) => item.manifest.directory && executable(row, item));
    },
    async appearance() {
      return (await current()).find((v) => v.item.manifest.appearance)?.item.manifest.appearance ?? null;
    },
    async catalog(actor: ExtensionActor) {
      return (await current()).map(({ item }) => project(actor, item)).filter((c) => c.pages.length || c.slots.length);
    },
    async configurationFor(actor: ExtensionActor, request: Request, id: string, scope: ConfigScope) {
      const { row, item } = await find(id);
      if (!executable(row, item) || request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
      const view = project(actor, item);
      if (!view.configScopes?.includes(scope) || !(view.pages.length || view.slots.length || (scope === "platform" && can(actor, "extension.manage"))))
        throw new ExtensionError(403, "没有配置权限", "EXTENSION_CONFIG_ACCESS_DENIED");
      return settings(repo, deps.secret, row, item.manifest, actor, scope);
    },
    async asset(actor: ExtensionActor, id: string, digest: string) {
      const { item } = await find(id);
      const view = project(actor, item);
      if (digest !== item.digest || !item.web) throw new ExtensionError(404, "入口不存在", "EXTENSION_ENTRY_NOT_FOUND");
      if (!(view.pages.length || view.slots.length)) throw new ExtensionError(403, "无页面权限", "PERMISSION_DENIED");
      return new Response(item.web, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
    async call(principal: () => Promise<ExtensionActor>, request: Request, id: string, operation: string, input: unknown, streaming = false) {
      const actor = await principal();
      const { row, item } = await find(id);
      if (request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
      if (!executable(row, item)) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
      return invoke(repo, deps, row, item.manifest, item.contracts, item.worker, actor, request, operation, input,
        manage.retain, principal, streaming ? manage.trackStream : undefined, item.scope.signal);
    },
  };
}
