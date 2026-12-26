import { can } from "@mothership/authorization";
import { ObjectStoreError } from "@mothership/oss";
import { isDeepStrictEqual } from "node:util";
import { ExtensionWorker } from "./worker/supervisor";
import { workerReleased } from "./worker/lock";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import { requestIdFor } from "@mothership/api/server";
import { featureDependencies } from "@mothership/console-sdk";
import { blockingIssues, featureProjection, grants, publicState, type AdmissionContext } from "./features";
import { recordDenial } from "../repositories/events";
import type { CatalogItem, ServiceLink, ThemeConfirmation } from "../../contracts";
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
import { emptyPolicy, propagate, publishedPolicy, requiredFailure, resolveServices } from "./service-plan";
import { serviceAvailability, serviceRouter } from "./service-rpc";
import { themeService } from "./themes";

type Archive = Awaited<ReturnType<typeof readArchive>>;
type Live = Archive & {
  graph: ReturnType<typeof featureDependencies>;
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
  return { ...archive, generation, id: row.id, worker, scope, graph: featureDependencies(manifest.features) };
}

/** 资源注册只按显式必选服务过滤，实际派发另验权限。 */
export function featureCheck(features: Archive["manifest"]["features"], available: (alias: string) => boolean) {
  return (key?: string) => !key || (features?.[key]?.requires?.every(dep => !dep.startsWith("services.") || available(dep.slice(9))) ?? true);
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const builtins = deps.services ?? [];
  const repo = installations(deps.db, deps, builtins);
  const live = new Map<string, Live>();
  const tickets = fileTickets();
  // 发布事务成功之前，暂存实例仍由宿主持有，不能假定数据库已有清理标记。
  const retiring = new Map<string, GenerationScope>();
  // 仅连续的在线授权操作可推进生效修订，不能跳过其他绑定或制品的待重启变更。
  let routingRevision = 0;
  let bindingWrite = Promise.resolve();
  let plan = resolveServices(builtins, emptyPolicy());
  let router: ReturnType<typeof serviceRouter> | undefined;
  const cleanup = runtimeCleanup(repo);
  const requestedDigests = new Map<string, string>();
  const failedTargets = new Map<string, LoadFailure>();
  const failedRequirements = new Map<string, string>();
  function dependencyFailure(id: string) {
    const { link, failure } = requiredFailure(plan, id);
    if (link) failedRequirements.set(id, link.id);
    return failure;
  }
  const manage = management(deps, repo, id => live.get(id)?.worker?.health, cleanup.status, () => ({
    revision: routingRevision,
    failures: failedBindings(),
    async pendingProviders() {
      const { revision, links } = await serviceBindings();
      const providers = new Map<string, string>();
      for (const link of links) {
        if (failedRequirements.get(link.consumer) !== link.id || !link.previousFailure) continue;
        const choice = link.choices.find(c => c.id === link.provider);
        if (choice) providers.set(link.consumer, choice.key);
      }
      return { revision, providers };
    },
  }));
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
    const state = await repo.bindings.snapshot();
    const rows = await repo.all();
    const failures = new Map<string, LoadFailure>();
    const retainedThemes = new Map<string, LoadFailure>();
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
        const failure = error instanceof ObjectStoreError && error.code === "missing"
          ? loadFailure("EXTENSION_ARCHIVE_MISSING") : activationFailure(error, "EXTENSION_ARCHIVE_READ_FAILED");
        // Only the previously running static theme may survive a failed swap. Never scan
        // history or revive a disabled generation, executable extension or missing archive.
        if (row.running && await repo.canRetainTheme(row)) {
          const prior = await readArchive(deps.objectStore, row.running).catch(() => null);
          if (prior?.manifest.theme && prior.manifest.key === row.key) {
            archives.set(row.id, prior);
            retainedThemes.set(row.id, failure);
            continue;
          }
        }
        failures.set(row.id, failure);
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
    // 候选集取自已确认的制品。归档暂时不可读也不能把多实现误判成唯一实现。
    const { nodes: declared, policy } = state;
    plan = resolveServices(declared, policy);
    for (const node of declared) if (node.digest) requestedDigests.set(node.id, node.digest);
    const published = Promise.withResolvers<boolean>();
    const staged = new Map<string, Live>();
    const selected = new Map(rows.map(row => [row.id, row]));
    const disconnected = new Error("Staged extension disconnected");
    const lost = (item: Live) => !!item.worker && item.worker.health !== "running";
    function assertReady() {
      for (const item of staged.values()) if (lost(item)) throw disconnected;
    }
    // 各安装只尝试一次目标包。预检失败的提供方仍占据原选择，不能因启动顺序临时改投。
    async function stage(id: string, dependencies: Promise<void>[]) {
      if (plan.blocked.has(id)) return;
      if (dependencies.length) await Promise.all(dependencies);
      for (const route of plan.routes.get(id)?.values() ?? []) {
        if (route.optional) continue;
        const provider = staged.get(route.node.id);
        if (plan.blocked.has(route.node.id) || (provider && lost(provider))) {
          plan.blocked.add(id);
          return;
        }
      }
      const row = selected.get(id);
      if (!row) return; // 内置模块已由 Cordis 装配，但它的必选依赖仍须就绪。
      const archive = archives.get(id)!;
      try {
        configuration(deps.secret, row, archive.manifest);
      } catch (error) {
        plan.blocked.add(id);
        failures.set(id, activationFailure(error, "EXTENSION_CONFIG_DECRYPT_FAILED"));
        return;
      }
      try {
        staged.set(id, await activateLive(row, archive, async generation =>
          await published.promise && live.get(id)?.generation === generation && await repo.active(id, generation)));
      } catch (error) {
        plan.blocked.add(id);
        failures.set(id, activationFailure(error, "EXTENSION_ACTIVATION_FAILED"));
        if (!workerReleased(id)) blocked.add(id);
      }
    }
    async function prepare() {
      for (const cycle of plan.cycles) {
        const failure = loadFailure("EXTENSION_SERVICE_CYCLE", { services: cycle.map(id => plan.names.get(id)).join(" → ") });
        for (const id of cycle) if (archives.has(id)) failures.set(id, failure);
      }
      let branded = false;
      for (const { id } of rows) {
        const archive = archives.get(id);
        if (archive?.manifest.appearance && !failures.has(id) && !plan.blocked.has(id)) {
          if (branded) failures.set(id, loadFailure("EXTENSION_BRAND_ACTIVE"));
          branded = true;
        }
        if (!archive || failures.has(id)) plan.blocked.add(id);
      }
      // 后序遍历保证提供方的启动任务已登记。仅等待自己的必选边，不给独立插件设置全局屏障。
      const launches = new Map<string, Promise<void>>();
      for (const id of plan.order) {
        if (plan.blocked.has(id)) continue;
        const dependencies = [];
        for (const route of plan.routes.get(id)!.values()) {
          const launch = launches.get(route.node.id);
          if (!route.optional && launch) dependencies.push(launch);
        }
        launches.set(id, stage(id, dependencies));
      }
      for (const id of archives.keys()) if (!plan.routes.has(id)) launches.set(id, stage(id, []));
      await Promise.all(launches.values());

      // 发布前失联只摘除故障节点及其必选上游，不重启任何代码。事务结果未知时不得重放。
      for (;;) {
        for (const [id, item] of staged) if (lost(item)) {
          plan.blocked.add(id);
          failures.set(id, loadFailure("EXTENSION_ACTIVATION_FAILED"));
        }
        propagate(plan.links, plan.blocked);
        const active = [];
        for (const { id, configRevision } of rows) {
          const item = staged.get(id);
          if (plan.blocked.has(id)) {
            if (archives.has(id) && !failures.has(id)) failures.set(id, dependencyFailure(id));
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
          // Audit the rejected target and the retained running digest in the same transaction.
          await repo.publish(rows, active, new Map([...retainedThemes, ...failures]), blocked, {
            revision: state.revision, policy: publishedPolicy(policy, plan), assertReady,
          });
          break;
        } catch (error) {
          if (error !== disconnected) throw error;
        }
      }
      for (const [id, failure] of failures) failedTargets.set(id, failure);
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
    routingRevision = state.revision;
    router = serviceRouter(plan, live, builtins, repo.active, deps.identity, async (id, alias, feature, subject, signal) => {
      const item = live.get(id);
      if (!item) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
      const background = subject.actor.kind === "service";
      const actorId = subject.actor.kind === "user" ? subject.actor.userId : subject.operator;
      const entry = "services." + alias;
      const capabilities = await admit(item, feature, actorId, subject.requestId, entry, { background }, signal);
      return { capabilities, denied: denialRecorder(item, actorId, subject.requestId, entry, feature) };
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
  type Snapshot = Awaited<ReturnType<typeof current>>;
  function brandOf(entries: Snapshot) {
    return entries.find(({ item }) => item.manifest.appearance)?.item.manifest.appearance ?? null;
  }
  function activeThemes(entries: Snapshot) {
    return entries.flatMap(({ row, item }) => {
      const { manifest } = item;
      const theme = manifest.theme;
      if (!theme || row.uninstalled || !executable(row, item)) return [];
      return [{ key: manifest.key, name: manifest.name, digest: item.digest, theme }];
    });
  }
  function hasLiveTheme(target?: "login" | "workbench") {
    return !deps.safe && Array.from(live.values()).some(item => {
      const theme = item.manifest.theme;
      return theme && !item.scope.signal.aborted && (!target || theme.targets?.[target] === true);
    });
  }
  const themes = themeService(deps.db, {
    hasLive: hasLiveTheme,
    async active(db) { return hasLiveTheme() ? activeThemes(await current(db)) : []; },
  }, deps.identity.activePlatformPermission);
  // Both legacy and modern workbenches can request just the brand. An HTTP
  // deadline alone does not release a connection waiting on the installation table.
  async function appearance() {
    if (!Array.from(live.values()).some(item => item.manifest.appearance)) return null;
    return themes.brand(async tx => brandOf(await current(tx)));
  }
  // Preserve the deployment brand if a later policy or preference read times out.
  // Never share installation rows or a resolved selection across requests.
  async function workbenchAppearance(userId: string) {
    if (!hasLiveTheme("workbench")) return { brand: await appearance(), theme: null };
    let brand: ReturnType<typeof brandOf> = null;
    const theme = await themes.workbench(userId, async db => {
      const entries = await current(db);
      brand = brandOf(entries);
      return activeThemes(entries);
    });
    return { brand, theme };
  }
  async function find(id: string) {
    const match = (await current()).find((v) => v.row.id === id);
    if (!match) throw new ExtensionError(404, "扩展未生效", "EXTENSION_INACTIVE");
    return match;
  }
  const registry: ResourceRegistry = async (db, actor, mode) =>
    (await current(db)).flatMap(({ row, item }) => {
      if (!executable(row, item) || !item.manifest.resources.length) return [];
      const enabled = featuresFor(item);
      return item.manifest.resources
        .filter(r => (mode === "invocation" || enabled(r.feature)) && (!actor || !r.pageKey || item.manifest.pages.some(p =>
          p.key === r.pageKey && enabled(p.feature) && permitted(actor, p))))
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
          canSaveDraft: tx => repo.canSaveDraft(tx, item.id, item.generation, r),
          recordUnavailable: mode === "invocation" && !enabled(r.feature) ? (actorId, requestId) => {
            const missing = r.feature && item.graph[r.feature].some(dep => !dep.optional &&
              dep.key.startsWith("services.") && !plan.routes.get(item.id)?.has(dep.key.slice(9)));
            return recordDenial(deps.db, item, actorId, requestId, "resources." + r.key, r.feature,
              enabled() ? "EXTENSION_FEATURE_BLOCKED" : "EXTENSION_SERVICE_UNAVAILABLE", [missing ? "serviceMissing" : "serviceDown"]);
          } : undefined,
          download: r.storage ? async (token, binding, request, authorize) => {
            const { subject, transfer } = tickets.resolve(token, request.method, item.id, item.generation);
            if (subject.kind !== "resource" || subject.key !== r.key || subject.binding !== binding || transfer.method !== "GET" || !deps.objectStore)
              throw invalidTicket();
            const response = await transferFile(deps.objectStore, repo.files, item, transfer, request, async () => {
              await authorize();
              tickets.resolve(token, request.method, item.id, item.generation);
            });
            if (!(response instanceof Response)) throw invalidTicket();
            return response;
          } : undefined,
          async run({ definition, input, signal, actorId, requestId, authorize, workspace }) {
            // 发布服务可能已持有旧的资源描述；执行时再核对停用与运行代次。
            if (!await repo.active(item.id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
            await admit(item, r.feature, actorId, requestId, "resources." + r.key, { background: false }, signal);
            // 宿主检查依赖期间可能撤销发布授权或 Agent 固定版本，不能先把定义交给 Worker。
            await authorize();
            const storage = r.storage;
            const result = await item.worker!.channel.request({ kind: "resource", key: r.key, definition, input },
              AbortSignal.any([signal, item.scope.signal]), storage && workspace ? active => {
                const issue = tickets.issuer({ kind: "resource", id: item.id, generation: item.generation, key: r.key, ...workspace });
                const files = storageFor(deps.objectStore, repo.files, item, active, false, item.manifest, storage.space, issue)!;
                // 只暴露已核验空间的只读操作，不注册通用读写代理。
                return { authorize, resourceStorage: {
                  list: files.list, read: files.read, readBytes: files.readBytes,
                  stat: files.stat!, createDownloadTicket: files.createDownloadTicket!,
                } };
              } : undefined);
            if (typeof result !== "string") throw new ExtensionError(502, "资源返回格式无效", "EXTENSION_OUTPUT_INVALID");
            return result;
          },
        }));
    });
  function featuresFor(item: Live) {
    const routes = plan.routes.get(item.id);
    const available = serviceAvailability(plan, live);
    // 只暂停新业务，保留调用方进程和任务注册。不能把纯页面包当成失联的 Worker。
    for (const route of routes?.values() ?? []) {
      if (!route.optional && !available(route.node.id)) return () => false;
    }
    return featureCheck(item.manifest.features, alias => {
      const route = routes?.get(alias);
      return !!route && available(route.node.id);
    });
  }
  function failedBindings() {
    const available = serviceAvailability(plan, live);
    return plan.links.filter(link => bindingStatus(link, false, available).status === "failed")
      .map(link => `${link.key}/${link.alias}`);
  }
  function bindingStatus(link: ServiceLink, pending: boolean, available: (id: string) => boolean): Pick<ServiceLink, "active" | "status"> {
    const route = plan.routes.get(link.consumer)?.get(link.alias);
    // 调用方其他别名的故障不应算在这条边上；提供方则必须具备整条必选链。
    const item = live.get(link.consumer);
    const running = link.consumer.startsWith("builtin:") || (item?.worker?.health === "running" && !item.scope.signal.aborted);
    const active = route?.offer.contract === link.contract && running && !plan.blocked.has(link.consumer) && available(route.node.id)
      ? { id: route.node.id, key: route.node.key, version: route.offer.version, background: route.background } : undefined;
    const target = link.choices.find(c => c.id === link.provider);
    if (link.optional && link.provider === null) return { active, status: active ? "pending" : undefined };
    // 已停用的提供方仍保留选择，不能把记住的 ID 当成一次启动失败。已选实现实际启动失败则仍需报警。
    if (link.optional && !target && !active && (!link.provider || link.issue === "missing"))
      return { status: "degraded" };
    const mismatch = target ? active?.id !== target.id || active.version !== target.version || !isDeepStrictEqual(active.background, link.background)
      : !!active || !link.optional || !!link.provider;
    // 同一调用方因其他必选边被阻塞，不将健康的提供方标为故障。
    if (!pending && target && !running && available(target.id) && failedRequirements.has(link.consumer) &&
      failedRequirements.get(link.consumer) !== link.id) return {};
    return { active, status: pending ? "pending" : mismatch ? "failed" : undefined };
  }
  // 数据库选择锁在提交时释放；把切版和授权的内存发布一起串行化，防止旧授权晚于撤权到达。
  async function writeBinding<T>(write: () => Promise<T>) {
    const previous = bindingWrite;
    const done = Promise.withResolvers<void>();
    bindingWrite = done.promise;
    await previous;
    try { return await write(); } finally { done.resolve(); }
  }
  function select(...args: Parameters<typeof repo.select>) {
    return writeBinding(async () => {
      const { id, revision, retained } = await repo.select(...args);
      if (args[1] === null) themes.invalidateLogin();
      // 只在事务提交后收缩运行授权。已从目标版本移除的依赖没有对应项，旧代理也必须失效。
      if (retained && router) for (const link of plan.links) {
        if (!link.background.length) continue;
        const allowed = retained.get(link.id);
        if (allowed && link.background.every(method => allowed.includes(method))) continue;
        const route = plan.routes.get(link.consumer)?.get(link.alias);
        if (!route) continue;
        const methods = allowed ? link.background.filter(method => allowed.includes(method)) : [];
        router.setBackground(route, methods);
        link.background = methods;
      }
      return { id, revision };
    });
  }
  function configureBinding(input: unknown, actorId: string) {
    return writeBinding(async () => {
      const { revision, kind, link, nodes } = await repo.bindings.configure(input, actorId);
      const running = plan.links.find(l => l.id === link.id);
      const route = running && plan.routes.get(running.consumer)?.get(running.alias);
      if (!router || !running || !route) return { revision };
      function currentInstance(id: string) {
        if (id.startsWith("builtin:")) return true;
        const item = live.get(id);
        const target = nodes.find(n => n.id === id);
        return item && !item.scope.signal.aborted && item.digest === target?.digest && item.generation === target.generation;
      }
      // 同一安装可换包且服务版本不变。只有两端仍是保存时的实例，才可把新权限交给当前路由。
      const sameProvider = route.node.id === link.provider;
      const online = kind === "background" && sameProvider && currentInstance(link.consumer) && currentInstance(route.node.id);
      const methods = online ? link.background : sameProvider ? route.background.filter(m => link.background.includes(m)) : [];
      router.setBackground(route, methods);
      running.background = methods;
      if (online && revision === routingRevision + 1) routingRevision = revision;
      return { revision };
    });
  }
  async function serviceBindings() {
    const { bindings, nodes } = await repo.bindings.overview(routingRevision);
    const requested = new Map(plan.links.map(link => [link.id, link]));
    const changed = new Set(nodes.filter(n => n.digest !== requestedDigests.get(n.id)).map(n => n.id));
    const available = serviceAvailability(plan, live);
    const desired = new Set<string>();
    for (const link of bindings.links) {
      desired.add(link.id);
      const prior = requested.get(link.id);
      const targetChanged = !prior || prior.provider !== link.provider || prior.issue !== link.issue ||
        changed.has(link.consumer) || (!!link.provider && changed.has(link.provider));
      const pending = bindings.pending && (targetChanged || !isDeepStrictEqual(prior.background, link.background));
      Object.assign(link, bindingStatus(link, pending, available));
      if (link.status === "pending" && targetChanged && prior && !link.issue && !link.optional) link.previousFailure = prior.diagnostic ??
        (prior.provider ? failedTargets.get(prior.provider) : undefined);
      if (link.status === "failed" && !link.diagnostic) link.diagnostic =
        (link.provider ? failedTargets.get(link.provider) : undefined) ?? failedTargets.get(link.consumer) ??
        loadFailure("EXTENSION_SERVICE_UNAVAILABLE");
    }
    // 目标包可能已移除或改名某条依赖。只补充仍绑定的运行路由，不把历史候选混入可编辑的选择。
    for (const link of plan.links) {
      if (desired.has(link.id)) continue;
      const item = live.get(link.consumer);
      const route = plan.routes.get(link.consumer)?.get(link.alias);
      if (!item || item.scope.signal.aborted || !route || plan.blocked.has(route.node.id)) continue;
      const { node, offer, background } = route;
      if (live.get(node.id)?.scope.signal.aborted) continue;
      // 熔断期间绑定仍占用依赖关系，不能让管理员误以为可以停用提供方。
      const healthy = item.worker?.health === "running" && available(node.id);
      bindings.links.push({ ...link, choices: [],
        runtimeOnly: { version: item.manifest.version },
        active: { id: node.id, key: node.key, version: offer.version, background },
        status: healthy ? undefined : "degraded",
      });
    }
    return bindings;
  }
  // 哪个位置先完成就继续取下一项，不让一个慢安装卡住整批。网关整体最多等待两轮，结果仍按原目录排列。
  async function preview<T>(items: T[], projectItem: (item: T, evaluate: ReturnType<typeof featureProjection>) => Promise<void>) {
    const evaluate = featureProjection(deps, plan, live, AbortSignal.timeout(2400));
    const pending = items.values();
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
      for (const item of pending) await projectItem(item, evaluate);
    }));
  }
  // 每个处理器调用独立归因，避免回调抛错、流监控和外层捕获重复记录同一次拒绝。
  function denialRecorder(item: Live, actorId: string | undefined, trace: string, entry: string, feature?: string) {
    const recorded = new Set<string>();
    return async (code: string) => {
      if (recorded.has(code)) return;
      recorded.add(code);
      await recordDenial(deps.db, item, actorId, trace, entry, feature, code);
    };
  }
  async function admit(item: Live, feature: string | undefined, actorId: string | undefined, trace: string, entry: string,
    context: AdmissionContext, signal: AbortSignal) {
    signal.throwIfAborted();
    if (feature) {
      const reasons = await blockingIssues(deps, plan, serviceAvailability(plan, live), item, feature, context);
      signal.throwIfAborted();
      if (reasons.length) {
        await recordDenial(deps.db, item, actorId, trace, entry, feature, "EXTENSION_FEATURE_BLOCKED", reasons);
        throw new ExtensionError(503, "Required feature dependency unavailable.", "EXTENSION_FEATURE_BLOCKED");
      }
    }
    if (!featuresFor(item)()) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
    return grants(item.graph, feature);
  }
  function project(actor: ExtensionActor, item: Live): CatalogItem {
    const enabled = featuresFor(item);
    const { id, digest, generation, manifest } = item;
    // 入口权限与功能状态分开；局部受限时仍保留导航及已挂载组件。
    const allow = (entry: Parameters<typeof permitted>[1]) => permitted(actor, entry) && enabled();
    const pages = manifest.pages.filter(allow).flatMap((page) => {
      const type = manifest.resources.find((r) => r.pageKey === page.key);
      if (!type) return [page];
      return enabled(type.feature) && can(actor, "extensionResource.read") ? [{ ...page, resourceType: manifest.key + "." + type.key }] : [];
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
        async admit(runId, actorId, signal) {
          if (item.scope.signal.aborted || !await repo.active(id, item.generation)) return false;
          try {
            await admit(item, task.feature, actorId, runId, "schedules." + task.key,
              { background: true, admittedTask: true }, AbortSignal.any([signal, item.scope.signal]));
            return true;
          } catch (error) {
            if (!(error instanceof ExtensionError)) throw error;
            if (error.code === "EXTENSION_FEATURE_BLOCKED") return false;
            // 包级必选服务可能未列在任务功能里。只在派发前转为依赖跳过，执行中的异常仍算失败。
            if (error.code !== "EXTENSION_SERVICE_UNAVAILABLE") throw error;
            await recordDenial(deps.db, item, actorId, runId, "schedules." + task.key, task.feature, error.code, ["serviceDown"]);
            return false;
          }
        },
        async execute(context) {
          if (item.scope.signal.aborted) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const currentRow = await repo.running(id, item.generation);
          if (!currentRow.desired || live.get(id) !== item) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const { runId, scheduledAt, trigger } = context;
          // 调度器已在当前执行位置复核依赖，实际调用时仍由能力提供方鉴权。
          const scope = grants(item.graph, task.feature);
          const descendants = new Set<Promise<unknown>>();
          await item.worker!.channel.request({ kind: "schedule", key: task.key, task: { runId, scheduledAt, trigger } },
            AbortSignal.any([context.signal, item.scope.signal]), signal => {
              // 仅首次访问时解密任务分派时的配置，避免并发轮换造成地址和密钥跨版本混用。
              let snapshot: ReturnType<typeof configuration> | undefined;
              const config = () => snapshot ??= configuration(deps.secret, currentRow, manifest);
              return {
                denied: denialRecorder(item, context.actorId, runId, "schedules." + task.key, task.feature),
                async authorize() {
                  if (!await repo.active(id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
                },
                config: { read: async () => config().read() },
                secrets: { get: async name => config().get(name) },
                rpc: router?.scope(id)(signal, { actor: { kind: "service", installationId: id }, requestId: runId, operator: context.actorId, descendants,
                  async refresh() {
                    if (!await repo.active(id, item.generation)) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
                    return null;
                  } }, scope),
                storage: storageFor(deps.objectStore, repo.files, currentRow, signal, true, manifest, task.storage),
                models: modelAccess(deps.models, manifest, currentRow, signal, manage.retain, scope),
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
    themes,
    select,
    serviceBindings,
    configureBinding,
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
    disable(row: Row, revision: number, actorId: string, configRevision?: number, confirmedTheme?: ThemeConfirmation) {
      const item = live.get(row.id);
      const commit = async () => {
        // 重启前仍按已发布的图保护正在运行的消费者，不能先改期望绑定再绕过停用检查。
        const consumers = plan.links.filter(link => link.provider === row.id && !link.optional &&
          (link.consumer.startsWith("builtin:") || live.get(link.consumer)?.scope.signal.aborted === false));
        if (item && !item.scope.signal.aborted && consumers.length)
          throw loadError(409, "EXTENSION_SERVICE_REQUIRED", { services: consumers.map(link => link.key).join(", ") });
        try {
          const result = await select(row.key, null, revision, actorId, undefined, configRevision, confirmedTheme);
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
      return (await current()).some(({ row, item }) => item.manifest.directory && executable(row, item) && featuresFor(item)());
    },
    workbenchAppearance,
    appearance,
    async summary(actor: ExtensionActor) {
      const summary = await manage.summary(actor);
      await preview(summary.items, async (row, evaluate) => {
        const item = live.get(row.id);
        if (!item?.manifest.features || item.generation !== row.generation) return;
        row.features = {};
        for (const key of Object.keys(item.graph)) row.features[key] = await evaluate(item, key, true);
      });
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
      await preview(entries, async (result, evaluate) => {
        const item = live.get(result.id)!;
        // 用户仅能看到已通过权限过滤的入口所关联的状态，不能枚举后台任务和依赖详情。
        for (const entry of [...result.pages, ...result.slots, ...result.operations]) {
          if (!entry.feature) continue;
          result.features ??= {};
          result.features[entry.feature] ??= publicState(await evaluate(item, entry.feature));
        }
      });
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
      // 先拒绝冒用票据的请求，避免以签发者身份触发依赖检查和审计。
      checkPrincipal(actor);
      const authorize = async () => {
        await admit(item, op.feature, userId, requestIdFor(request), "operations." + op.key, { background: false }, request.signal);
        if (!await repo.active(id, item.generation)) throw invalidTicket();
        // 依赖检查可能等待模型授权或预算查询，开始传输和最终交付都不能复用等待前的权限。
        checkPrincipal(await principal());
      };
      await authorize();
      if (transfer.method === "PUT") tickets.consume(token, ticket);
      return transferFile(deps.objectStore, repo.files, row, transfer, request, async () => {
        await authorize();
        if (transfer.method === "GET") tickets.resolve(token, request.method, id, item.generation);
      });
    },
    async call(principal: () => Promise<ExtensionActor>, request: Request, id: string, operation: string, input: unknown, streaming = false) {
      const actor = await principal();
      const { row, item } = await find(id);
      const trace = requestIdFor(request);
      const op = item.manifest.operations.find(o => o.key === operation);
      const denied = op && denialRecorder(item, actor.userId, trace, "operations." + operation, op.feature);
      try {
        if (request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
        if (!executable(row, item)) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
        const member = op && organizationEntry(op) ? actor.member : undefined;
        const issue = op?.transfers ? tickets.issuer({ kind: "operation", id, generation: item.generation, key: operation,
          userId: actor.userId, member: member && { id: member.id, organizationId: member.organizationId, generation: member.generation } }) : undefined;
        return await invoke(repo, deps, row, item.manifest, item.contracts, item.worker, actor, request, operation, input,
          manage.retain, principal, streaming ? manage.trackStream : undefined, item.scope.signal, router?.scope(id),
          (feature, signal) => admit(item, feature, actor.userId, trace, "operations." + operation, { background: false }, signal), denied, issue);
      } catch (error) {
        if (error instanceof ExtensionError && error.code !== "EXTENSION_FEATURE_BLOCKED" && error.code !== "EXTENSION_CALL_CANCELLED" &&
          (error.status === 401 || error.status === 403 || error.status === 409 || error.status === 503)) await denied?.(error.code);
        throw error;
      }
    },
  };
}
