import { can } from "@mothership/authorization";
import { ObjectStoreError } from "@mothership/oss";
import { isDeepStrictEqual } from "node:util";
import { ExtensionWorker } from "./worker/supervisor";
import { workerReleased } from "./worker/lock";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import { requestIdFor } from "@mothership/api/server";
import { recordDenial } from "../repositories/events";
import type { CatalogItem } from "../../contracts";
import { installations, type Row } from "../repositories/installations";
import { ExtensionError, type Dependencies, type ExtensionActor } from "../types";
import { loadError, activationFailure, loadFailure, type LoadFailure } from "../errors";
import { readArchive } from "./archive";
import { invalidTicket, storageFor, transferFile } from "./storage";
import { fileTickets } from "./file-tickets";
import { configuration } from "../configuration";
import { canConfigure, settings, permitted, invoke, organizationEntry, modelAccess } from "./operations";
import type { ConfigScope } from "@mothership/console-sdk";
import { management } from "./management";
import { GenerationScope } from "./lifecycle/scope";
import { runtimeCleanup } from "./lifecycle/cleanup";
import { resolveServices } from "./service-plan";
import { providerReady, serviceRouter } from "./service-rpc";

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
    services: Object.fromEntries(Object.entries(manifest.services?.provides ?? {}).map(([alias, service]) => [alias, service.methods])),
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
  const builtins = deps.services ?? [];
  const repo = installations(deps.db, deps, builtins);
  const live = new Map<string, Live>();
  const tickets = fileTickets();
  // 发布事务成功之前，暂存实例仍由宿主持有，不能假定数据库已有清理标记。
  const retiring = new Map<string, GenerationScope>();
  let plan = resolveServices(builtins);
  let router: ReturnType<typeof serviceRouter> | undefined;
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
    plan = resolveServices([...builtins, ...Array.from(archives, ([id, { manifest, contracts }]) => ({
      id, key: manifest.key, services: manifest.services, signatures: contracts.services,
    }))]);
    const published = Promise.withResolvers<boolean>();
    const staged = new Map<string, Live>();
    const disconnected = new Error("Staged extension disconnected");
    const lost = (item: Live) => !!item.worker && item.worker.health !== "running";
    function assertReady() {
      for (const item of staged.values()) if (lost(item)) throw disconnected;
    }
    // 激活期没有业务代理，各安装独立握手，启动失败不影响调用方。
    async function stage(row: Row) {
      const { id } = row;
      const archive = archives.get(id);
      if (!archive || failures.has(id)) return;
      try {
        configuration(deps.secret, row, archive.manifest);
      } catch (error) {
        failures.set(id, activationFailure(error, "EXTENSION_CONFIG_DECRYPT_FAILED"));
        return;
      }
      try {
        staged.set(id, await activateLive(row, archive, async generation =>
          await published.promise && live.get(id)?.generation === generation && await repo.active(id, generation)));
      } catch (error) {
        failures.set(id, activationFailure(error, "EXTENSION_ACTIVATION_FAILED"));
        if (!workerReleased(id)) blocked.add(id);
      }
    }
    async function prepare() {
      let branded = false;
      for (const { id } of rows) {
        const archive = archives.get(id);
        if (archive?.manifest.appearance && !failures.has(id)) {
          if (branded) failures.set(id, loadFailure("EXTENSION_BRAND_ACTIVE"));
          branded = true;
        }
      }
      await Promise.all(rows.map(stage));

      // 发布前失联只摘除故障安装。事务结果未知时不得重放。
      for (;;) {
        for (const [id, item] of staged) if (lost(item)) {
          failures.set(id, loadFailure("EXTENSION_ACTIVATION_FAILED"));
        }
        const active = [];
        for (const { id, configRevision } of rows) {
          const item = staged.get(id);
          if (failures.has(id)) {
            if (!item) continue;
            staged.delete(id);
            if (await item.scope.retire()) {
              retiring.set(id, item.scope);
              blocked.add(id);
            }
          } else if (item) {
            const { digest, generation, manifest } = item;
            active.push({ id, digest, generation, configRevision, directory: manifest.directory,
              knowledgePolicy: manifest.knowledgePolicy, name: manifest.key });
          }
        }
        try {
          assertReady();
          await repo.publish(rows, active, failures, blocked, {
            assertReady,
          });
          break;
        } catch (error) {
          if (error !== disconnected) throw error;
        }
      }
      for (const [id, item] of staged) {
        const { pages, slots, operations, config } = item.manifest;
        live.set(id, item);
        hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) ||
          Object.values(config).some(field => field.scope === "organization");
      }
    }
    async function abort(error: unknown): Promise<never> {
      published.resolve(false);
      for (const [id, item] of staged) retiring.set(id, item.scope);
      await close();
      throw error;
    }
    await prepare().catch(abort);
    staged.clear();
    router = serviceRouter(plan, live, builtins, repo.active, deps.identity, (id, alias, subject) => {
      const item = live.get(id);
      const actorId = subject.actor.kind === "user" ? subject.actor.userId : subject.operator;
      return item && denialRecorder(item, actorId, subject.requestId, "services." + alias);
    });
    published.resolve(true);
    for (const row of rows) {
      if (row.runtimeCleanup) cleanup.start(row.id, row.revision, row.runtimeCleanup);
      else if (blocked.has(row.id)) cleanup.start(row.id, row.revision, { retries: 0 }, retiring.get(row.id));
    }
    retiring.clear();
  }
  async function close() {
    // 已停用实例归清理队列所有，关机不能重放失败的释放或插件 dispose。
    for (const [id, item] of live) if (!item.scope.signal.aborted) retiring.set(id, item.scope);
    router?.close();
    live.clear();
    for (const timer of reconciling.values()) clearTimeout(timer);
    reconciling.clear();
    // 发布失败时没有可依赖的清理回执。只重试尚未释放的句柄，超时仍保留给下一次 close。
    const pending = Array.from(retiring, async ([id, scope]) => {
      if (!await scope.retire()) retiring.delete(id);
    });
    await Promise.all([...pending, cleanup.close(), manage.drainModels()]);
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
    (await current(db)).flatMap(({ row, item }) => {
      if (!executable(row, item) || !item.manifest.resources.length) return [];
      return item.manifest.resources
        .filter(r => !actor || !r.pageKey || item.manifest.pages.some(p => p.key === r.pageKey && permitted(actor, p)))
        .map(r => ({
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
          canSaveDraft: tx => repo.canSaveDraft(tx, item.id, item.generation, r),
          download: r.storage ? async (token, binding, request, authorize) => {
            const { subject, transfer } = tickets.resolve(token, request.method, item.id, item.generation);
            if (subject.kind !== "resource" || subject.key !== r.key || subject.binding !== binding || transfer.method !== "GET" || !deps.objectStore)
              throw invalidTicket();
            const response = await transferFile(deps.objectStore, repo.files, item, transfer, request, item.scope, manage.trackStream, async () => {
              await authorize();
              tickets.resolve(token, request.method, item.id, item.generation);
            });
            if (!(response instanceof Response)) throw invalidTicket();
            return response;
          } : undefined,
          async run({ protocol, definition, input, signal, authorize, workspace }) {
            // 发布服务可能已持有旧的资源描述；执行时再核对停用与运行代次。
            if (!await repo.active(item.id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
            // 在发送定义前复核发布授权和 Agent 固定版本。
            await authorize();
            const storage = r.storage;
            const result = await item.worker!.channel.request({ kind: "resource", key: r.key, protocol, definition, input },
              AbortSignal.any([signal, item.scope.signal]), storage && workspace ? active => {
                const issue = tickets.issuer({ kind: "resource", id: item.id, generation: item.generation, key: r.key, ...workspace });
                const files = storageFor(deps.objectStore, repo.files, item, active, false, item.manifest, storage, issue)!;
                // 只暴露已核验空间的只读操作，不注册通用读写代理。
                return { authorize, resourceStorage: {
                  list: files.list, read: files.read, readBytes: files.readBytes,
                  stat: files.stat, createDownloadTicket: files.createDownloadTicket!,
                } };
              } : undefined);
            if (typeof result !== "string") throw new ExtensionError(502, "资源返回格式无效", "EXTENSION_OUTPUT_INVALID");
            return result;
          },
        }));
    });
  // 每个处理器调用独立归因，避免回调抛错、流监控和外层捕获重复记录同一次拒绝。
  function denialRecorder(item: Live, actorId: string | undefined, trace: string, entry: string) {
    const recorded = new Set<string>();
    return async (code: string) => {
      if (recorded.has(code)) return;
      recorded.add(code);
      await recordDenial(deps.db, item, actorId, trace, entry, code);
    };
  }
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
      operations: operations.map(({ services: _, models: _models, ...op }) => op),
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
        async admit() {
          return !item.scope.signal.aborted && await repo.active(id, item.generation);
        },
        async execute(context) {
          if (item.scope.signal.aborted) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const currentRow = await repo.running(id, item.generation);
          if (!currentRow.desired || live.get(id) !== item) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const { runId, scheduledAt, trigger } = context;
          const descendants = new Set<Promise<unknown>>();
          await item.worker!.channel.request({ kind: "schedule", key: task.key, task: { runId, scheduledAt, trigger } },
            AbortSignal.any([context.signal, item.scope.signal]), signal => {
              // 仅首次访问时解密任务分派时的配置，避免并发轮换造成地址和密钥跨版本混用。
              let snapshot: ReturnType<typeof configuration> | undefined;
              const config = () => snapshot ??= configuration(deps.secret, currentRow, manifest);
              return {
                denied: denialRecorder(item, context.actorId, runId, "schedules." + task.key),
                async authorize() {
                  if (!await repo.active(id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
                },
                config: { read: async () => config().read() },
                secrets: { get: async name => config().get(name) },
                rpc: router?.scope(id)(signal, { actor: { kind: "service", installationId: id }, requestId: runId, operator: context.actorId, descendants,
                  async refresh() {
                    if (!await repo.active(id, item.generation)) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
                    return null;
                  } }, task.services ?? []),
                storage: storageFor(deps.objectStore, repo.files, currentRow, signal, true, manifest, task.storage),
                models: modelAccess(task.models ? deps.models : undefined, currentRow, signal, manage.retain),
              };
            }).finally(async () => {
              // 根调用终态已撤销代理，不再接收新请求。等下游实际退出后才归还调度槽。
              if (descendants.size) await Promise.allSettled(descendants);
            });
        },
      })),
    };
  }

  return {
    start,
    manage,
    repo,
    select: repo.select,
    clients: ((...args: Parameters<ReturnType<typeof serviceRouter>["clients"]>) => {
      if (!router) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
      return router.clients(...args);
    }) as ReturnType<typeof serviceRouter>["clients"],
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
    async summary(actor: ExtensionActor) {
      const summary = await manage.summary(actor);
      for (const row of summary.items) {
        const item = live.get(row.id);
        if (!item || item.generation !== row.generation) continue;
        if (item.manifest.schedules && deps.scheduleEnabled) {
          row.schedules = Object.fromEntries(item.manifest.schedules.map(task =>
            [task.key, !!deps.scheduleEnabled!(item.id, task.key)]));
        }
        row.services = plan.links.filter(link => link.consumer === item.id).map(link => ({
          alias: link.alias, contract: link.contract, provider: link.provider && plan.names.get(link.provider),
          diagnostic: link.diagnostic ?? (link.provider && !providerReady(live, link.provider)
            ? loadFailure("EXTENSION_SERVICE_UNAVAILABLE") : undefined),
        }));
      }
      return summary;
    },
    async catalog(actor: ExtensionActor) {
      const entries: CatalogItem[] = [];
      for (const { row, item } of await current()) {
        const result = project(actor, item);
        // 停用至重启期间保留静态导航，但不能把已撤销代次的操作和配置投影给旧页面。
        if (!executable(row, item)) {
          result.operations = [];
          result.configScopes = [];
        }
        if (result.pages.length || result.slots.length) entries.push(result);
      }
      return entries;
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
    async transfer(principal: () => Promise<ExtensionActor>, request: Request, id: string, token: string) {
      const actor = await principal();
      const { row, item } = await find(id);
      const ticket = tickets.resolve(token, request.method, id, item.generation);
      const { subject, transfer } = ticket;
      if (subject.kind !== "operation" || !executable(row, item) || !deps.objectStore) throw invalidTicket();
      const op = item.manifest.operations.find(o => o.key === subject.key && o.transfers);
      if (!op) throw invalidTicket();
      const { userId, member } = subject;
      const checkPrincipal = (current: ExtensionActor) => {
        if (current.userId !== userId || !permitted(current, op) || (member &&
          (current.member?.id !== member.id || current.member.organizationId !== member.organizationId || current.member.generation !== member.generation)))
          throw invalidTicket();
      };
      checkPrincipal(actor);
      const authorize = async () => {
        request.signal.throwIfAborted();
        if (!await repo.active(id, item.generation)) throw invalidTicket();
        checkPrincipal(await principal());
      };
      await authorize();
      if (transfer.method === "PUT") tickets.consume(token, ticket);
      return transferFile(deps.objectStore, repo.files, row, transfer, request, item.scope, manage.trackStream, async () => {
        await authorize();
        if (transfer.method === "GET") tickets.resolve(token, request.method, id, item.generation);
      });
    },
    async call(principal: () => Promise<ExtensionActor>, request: Request, id: string, operation: string, input: unknown, streaming = false) {
      const actor = await principal();
      const { row, item } = await find(id);
      const trace = requestIdFor(request);
      const op = item.manifest.operations.find(o => o.key === operation);
      const denied = op && denialRecorder(item, actor.userId, trace, "operations." + operation);
      try {
        if (request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
        if (!executable(row, item)) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
        const member = op && organizationEntry(op) ? actor.member : undefined;
        const issue = op?.transfers ? tickets.issuer({ kind: "operation", id, generation: item.generation, key: operation,
          userId: actor.userId, member: member && { id: member.id, organizationId: member.organizationId, generation: member.generation } }) : undefined;
        return await invoke(repo, deps, row, item.manifest, item.contracts, item.worker, actor, request, operation, input,
          manage.retain, principal, streaming ? manage.trackStream : undefined, item.scope.signal, router?.scope(id), denied, issue);
      } catch (error) {
        if (error instanceof ExtensionError && error.code !== "EXTENSION_CALL_CANCELLED" &&
          (error.status === 401 || error.status === 403 || error.status === 409 || error.status === 503)) await denied?.(error.code);
        throw error;
      }
    },
  };
}
