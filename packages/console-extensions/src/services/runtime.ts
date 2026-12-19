import { can } from "@mothership/authorization";
import { ObjectStoreError } from "@mothership/oss";
import { isDeepStrictEqual } from "node:util";
import { ExtensionWorker } from "./worker/supervisor";
import { workerReleased } from "./worker/lock";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import type { CatalogItem, ServiceLink } from "../../contracts";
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
import { emptyPolicy, publishedPolicy, recoverBindings, requiredFailure, resolveServices } from "./service-plan";
import { planRecovery } from "./recovery";
import { validateSelection } from "./selection";
import { serviceAvailability, serviceRouter } from "./service-rpc";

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

/** 缓存只属于一次投影；下一次请求要重新检查 Worker 健康状态。依赖无环由 SDK 保证。 */
export function featureCheck(features: Archive["manifest"]["features"], available: (alias: string) => boolean) {
  if (!features) return () => true;
  const results = new Map<string, boolean>();
  function enabled(feature?: string): boolean {
    if (!feature) return true;
    const known = results.get(feature);
    if (known !== undefined) return known;
    const ok = features?.[feature]?.requires?.every(dep => dep.startsWith("features.") ? enabled(dep.slice(9)) :
      !dep.startsWith("services.") || available(dep.slice(9))) ?? true;
    results.set(feature, ok);
    return ok;
  }
  return enabled;
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const builtins = deps.services ?? [];
  const repo = installations(deps.db, deps, builtins);
  const live = new Map<string, Live>();
  // 发布事务成功之前，暂存实例仍由宿主持有，不能假定数据库已有清理标记。
  const retiring = new Map<string, GenerationScope>();
  let activeRevision = 0;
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
    revision: activeRevision,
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
    // 候选集取自已确认的制品。归档暂时不可读也不能把多实现误判成唯一实现。
    const { nodes: declared, policy } = state;
    plan = resolveServices(declared, policy);
    for (const node of declared) if (node.digest) requestedDigests.set(node.id, node.digest);
    // unavailable 只记录本次启动已排除的目标，图上暂时缺少依赖的调用方仍可补启。
    const unavailable = new Set<string>();
    const published = Promise.withResolvers<boolean>();
    const staged = new Map<string, Live>();
    const previous = new Map<string, Archive>();
    const checked = new Set<string>();
    const recoverable = new Set(["EXTENSION_ACTIVATION_FAILED", "EXTENSION_ACTIVATION_TIMEOUT",
      "EXTENSION_CONFIG_DECRYPT_FAILED", "EXTENSION_CONFIG_TYPE_CHANGED"]);
    async function loadPrevious(row: Row) {
      const { id, lastGood } = row;
      const target = archives.get(id);
      if (!lastGood || lastGood === row.desired || !target || checked.has(id) || blocked.has(id)) return;
      if (unavailable.has(id) && !recoverable.has(failures.get(id)?.code ?? "")) return;
      checked.add(id);
      try {
        const archive = await readArchive(deps.objectStore, lastGood);
        if (archive.manifest.key !== row.key || (!archive.manifest.services && !target.manifest.services)) return;
        // 单包契约和各作用域配置只查一次。共享分组、品牌和服务约束必须在最终组合上检查。
        validateSelection(archive, [], []);
        await repo.checkRollback(row, archive);
        previous.set(id, archive);
      } catch {
        // 无法验证旧包或配置时保留目标的失败原因，其他安装仍能独立恢复。
        return;
      }
    }
    async function retireStaged(item: Live) {
      staged.delete(item.id);
      if (!await item.scope.retire()) return true;
      retiring.set(item.id, item.scope);
      blocked.add(item.id);
      unavailable.add(item.id);
      previous.delete(item.id);
      return false;
    }
    async function stage(row: Row, archive: Archive) {
      const { id } = row;
      const rollback = archive.digest !== row.desired;
      if (!rollback) {
        try {
          configuration(deps.secret, row, archive.manifest);
        } catch (error) {
          unavailable.add(id);
          failures.set(id, activationFailure(error, "EXTENSION_CONFIG_DECRYPT_FAILED"));
          return false;
        }
      }
      try {
        staged.set(id, await activateLive(row, archive, async generation =>
          await published.promise && live.get(id)?.generation === generation && await repo.active(id, generation)));
        return true;
      } catch (error) {
        if (rollback) previous.delete(id);
        else {
          unavailable.add(id);
          failures.set(id, activationFailure(error, "EXTENSION_ACTIVATION_FAILED"));
        }
        if (!workerReleased(id)) {
          blocked.add(id);
          unavailable.add(id);
          previous.delete(id);
        }
        return false;
      }
    }
    // 暂存阶段的监督器必须等发布后才能重连；已失联的实例不能靠自动拉起通过本轮检查。
    const disconnected = new Error("Staged extension disconnected");
    const lost = (item: Live) => !!item.worker && item.worker.health !== "running";
    function assertReady() {
      for (const item of staged.values()) if (lost(item)) throw disconnected;
    }
    async function discardLost() {
      for (const [id, item] of staged) {
        if (!lost(item)) continue;
        if (previous.get(id)?.digest === item.digest) previous.delete(id);
        else {
          unavailable.add(id);
          failures.set(id, loadFailure("EXTENSION_ACTIVATION_FAILED"));
        }
        await retireStaged(item);
      }
    }
    async function prepare() {
      // 先尝试目标。按已确认的声明判断依赖，不让归档缺失的提供方改变多实现选择。
      await Promise.all(rows.map(row => {
        // 停用不是启动故障。数据库仍需在发布时清理该行，但不能据此恢复另一家服务。
        if (!row.desired) return;
        const archive = archives.get(row.id);
        const cycle = plan.cycles.find(c => c.includes(row.id));
        if (cycle && archive) failures.set(row.id, loadFailure("EXTENSION_SERVICE_CYCLE", {
          services: cycle.map(key => plan.names.get(key)).join(" → "),
        }));
        if (!archive || failures.has(row.id)) unavailable.add(row.id);
        else if (!plan.blocked.has(row.id)) return stage(row, archive);
      }));
      let branded = false;
      for (const { id } of rows) if (staged.get(id)?.manifest.appearance) {
        if (branded) {
          unavailable.add(id);
          failures.set(id, loadFailure("EXTENSION_BRAND_ACTIVE"));
        }
        branded = true;
      }
      // 只有握手或释放失败才重算；每次失败永久排除至少一个候选。已握手的同版实例直接复用。
      for (;;) {
        plan = recoverBindings(declared, policy, plan, unavailable, failures);
        for (const row of rows) if (plan.blocked.has(row.id)) await loadPrevious(row);
        const retained = new Set<string>();
        for (const [id, item] of staged) if (previous.get(id)?.digest === item.digest) retained.add(id);
        const result = planRecovery(declared, policy, archives, previous, unavailable, plan, retained);
        const ready = await Promise.all(rows.map(async row => {
          const { id } = row;
          if (!row.desired || result.plan.blocked.has(id)) return true;
          const rollback = result.selected.has(id);
          const archive = rollback ? previous.get(id)! : archives.get(id)!;
          const current = staged.get(id);
          if (current?.digest === archive.digest) return true;
          if (current) {
            // 安装锁和写入队列均归原代次；不能在释放完成前启动另一个版本。
            if (rollback) {
              failures.set(id, dependencyFailure(id));
              unavailable.add(id);
            } else previous.delete(id);
            if (!await retireStaged(current)) return false;
          }
          return stage(row, archive);
        }));
        if (!ready.every(Boolean)) {
          await discardLost();
          plan = resolveServices(declared, policy);
          continue;
        }
        // 暂存回执与最终诊断分开。事务撤回后，不能让上一轮的依赖错误污染下一轮路由。
        const diagnostics = new Map(failures);
        const required = new Map<string, string>();
        const active = [];
        for (const { id, configRevision } of rows) {
          const item = staged.get(id);
          const rejected = result.plan.blocked.has(id);
          if ((rejected || result.selected.has(id)) && archives.has(id) && !diagnostics.has(id)) {
            const cause = requiredFailure(rejected ? result.plan : plan, id);
            diagnostics.set(id, cause.failure);
            if (cause.link) required.set(id, cause.link.id);
          }
          if (!item) continue;
          if (rejected) {
            // 若发布前又有其他进程失联，已释放的版本也不能在重算中再次启动。
            if (previous.get(id)?.digest === item.digest) previous.delete(id);
            else {
              unavailable.add(id);
              if (!failures.has(id)) failures.set(id, dependencyFailure(id));
            }
            await retireStaged(item);
          } else {
            const { digest, generation, manifest } = item;
            active.push({ id, digest, generation, configRevision, directory: manifest.directory,
              knowledgePolicy: manifest.knowledgePolicy, name: manifest.key });
          }
        }
        try {
          assertReady();
          await repo.publish(rows, active, diagnostics, blocked, {
            revision: state.revision, policy: publishedPolicy(policy, result.plan, result.selected), assertReady,
          });
        } catch (error) {
          // 只有明确的暂存失联才允许重算。提交结果未知或修订冲突时不能重放发布。
          if (error !== disconnected) throw error;
          await discardLost();
          plan = resolveServices(declared, policy);
          continue;
        }
        plan = result.plan;
        for (const [id, link] of required) failedRequirements.set(id, link);
        for (const [id, failure] of diagnostics) failedTargets.set(id, failure);
        for (const { id } of active) {
          const item = staged.get(id)!;
          const { pages, slots, operations, config } = item.manifest;
          live.set(id, item);
          hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) ||
            Object.values(config).some(field => field.scope === "organization");
        }
        return;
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
    activeRevision = state.revision;
    router = serviceRouter(plan, live, builtins, repo.active, deps.identity);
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
      const enabled = featuresFor(item);
      return item.manifest.resources
        .filter(r => enabled(r.feature) && (!actor || !r.pageKey || item.manifest.pages.some(p =>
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
          async run({ definition, input, signal }) {
            // 发布服务可能已持有旧的资源描述；执行时再核对停用与运行代次。
            if (!await repo.active(item.id, item.generation)) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
            const result = await item.worker!.channel.request({ kind: "resource", key: r.key, definition, input },
              AbortSignal.any([signal, item.scope.signal]));
            if (typeof result !== "string") throw new ExtensionError(502, "资源返回格式无效", "EXTENSION_OUTPUT_INVALID");
            return result;
          },
        }));
    });
  function featuresFor(item: Live) {
    const routes = plan.routes.get(item.id);
    const available = serviceAvailability(plan, live);
    return featureCheck(item.manifest.features, alias => {
      const route = routes?.get(alias);
      return !!route && available(route.node.id);
    });
  }
  function failedBindings() {
    const available = serviceAvailability(plan, live);
    return Array.from(plan.requested.values()).filter(link => bindingStatus(link, false, available).status === "failed")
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
    // 已停用的提供方仍保留选择，不能把记住的 ID 当成一次启动失败。已选实现实际启动失败则仍需报警。
    if (link.optional && !target && !active && (!link.provider || link.issue === "missing"))
      return { status: "degraded" };
    const mismatch = target ? active?.id !== target.id || active.version !== target.version || !isDeepStrictEqual(active.background, link.background)
      : !!active || !link.optional || !!link.provider;
    // 调用方回退后，仍在正常工作的其他别名不属于这次依赖失败。
    const failed = target && (failedTargets.has(target.id) || failedRequirements.get(link.consumer) === link.id);
    return { active, status: mismatch || failed ? pending ? "pending" : "failed" : undefined };
  }
  async function serviceBindings() {
    const { bindings, nodes } = await repo.bindings.overview(activeRevision);
    // 全局修订只用于重启确认。比较本次启动请求的目标而不是回退后的实际路由。
    const changed = new Set(nodes.filter(n => n.digest !== requestedDigests.get(n.id)).map(n => n.id));
    const available = serviceAvailability(plan, live);
    const desired = new Set<string>();
    for (const link of bindings.links) {
      desired.add(link.id);
      const prior = plan.requested.get(link.id);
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
        runtimeOnly: { reason: failedTargets.has(item.id) ? "rollback" : "pending", version: item.manifest.version },
        active: { id: node.id, key: node.key, version: offer.version, background },
        status: healthy ? undefined : "degraded",
      });
    }
    return bindings;
  }
  function project(actor: ExtensionActor, item: Live): CatalogItem {
    const enabled = featuresFor(item);
    const { id, digest, generation, manifest } = item;
    const allow = (entry: Parameters<typeof permitted>[1] & { feature?: string }) =>
      permitted(actor, entry) && enabled(entry.feature);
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
        async execute(context) {
          if (item.scope.signal.aborted) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const currentRow = await repo.running(id, item.generation);
          if (!currentRow.desired || live.get(id) !== item) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const { runId, scheduledAt, trigger } = context;
          if (!featuresFor(item)(task.feature)) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
          const descendants = new Set<Promise<unknown>>();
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
                rpc: router?.scope(id)(signal, { actor: { kind: "service", installationId: id }, requestId: runId, descendants,
                  async refresh() {
                    if (!await repo.active(id, item.generation)) throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
                    return null;
                  } }),
                storage: storageFor(deps.objectStore, repo.files, currentRow, signal, true, manifest, task.storage),
                models: modelAccess(deps.models, manifest, currentRow, signal, manage.retain),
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
    serviceBindings,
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
        // 重启前仍按已发布的图保护正在运行的消费者，不能先改期望绑定再绕过停用检查。
        const consumers = plan.links.filter(link => link.provider === row.id && !link.optional &&
          (link.consumer.startsWith("builtin:") || live.get(link.consumer)?.scope.signal.aborted === false));
        if (item && !item.scope.signal.aborted && consumers.length)
          throw loadError(409, "EXTENSION_SERVICE_REQUIRED", { services: consumers.map(link => link.key).join(", ") });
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
        manage.retain, principal, streaming ? manage.trackStream : undefined, item.scope.signal, router?.scope(id),
        feature => featuresFor(item)(feature));
    },
  };
}
