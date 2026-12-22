import { compileServices, mismatch, type Extension } from "@mothership/console-sdk";
import type { Clients, ServiceActor, ServiceInvocation, TypedServices } from "@mothership/console-sdk/server";
import { requestIdFor } from "@mothership/api/server";
import type { Dependencies, ExtensionActor } from "../types";
import { ExtensionError, loadError } from "../errors";
import type { Plan, Route, ServiceNode } from "./service-plan";
import { permitted } from "./operations";
import type { Access } from "./worker/capabilities";
import type { ExtensionWorker } from "./worker/supervisor";

type Rpc = NonNullable<Access["rpc"]>;
type Definition = NonNullable<Extension["services"]>;
type Declared<S extends Definition> = Omit<Extension, "services"> & { services: S };
/** 只由普通 HTTP 操作持有。所有子调用共用预算，回调不能捕获已结束的 RPC 信号或结果。 */
export type ServiceDelivery = { checks: ReturnType<typeof serviceAuthorization>[]; calls: number; bytes: number };
type Subject = {
  actor: ServiceActor;
  requestId: string;
  /** 手动任务的发起者只用于宿主审计，不向处理器提供用户身份。 */
  operator?: string;
  refresh(): Promise<ExtensionActor | null>;
  delivery?: ServiceDelivery;
  /** 同一任务的每一跳共享；超时只终止结果交付，不代表处理器已经退出。 */
  descendants?: Set<Promise<unknown>>;
};
export type ServiceScope = (signal: AbortSignal, subject: Subject, allowed: ReadonlySet<string>) => Rpc | undefined;
type Provider = { generation: string; worker?: ExtensionWorker; scope: { signal: AbortSignal } };
export type BuiltinServices<S extends Definition = Definition> = ServiceNode & {
  declaration: S;
  handlers: Record<string, Record<string, (request: ServiceInvocation) => unknown>>;
  authorize(actor: ExtensionActor | null, alias: string, method: string, input: Record<string, unknown>): Promise<boolean> | boolean;
};

/** 由内置模块持有资源归属与 ACL 判定。未列出的方法、内部对象和数据库连接均不能通过代理访问。 */
export function exposeServices<const S extends Definition>(key: string, declaration: S,
  handlers: TypedServices<Declared<S>>, authorize: BuiltinServices["authorize"], replaceable: readonly string[] = []): BuiltinServices<S> {
  const { signatures, services } = compileServices(declaration);
  for (const [alias, offer] of Object.entries(services?.provides ?? {})) {
    const table = (handlers as BuiltinServices["handlers"])[alias];
    if (!table || offer.methods.some((method: string) => !Object.hasOwn(table, method) || typeof table[method] !== "function"))
      throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
  }
  return { key, id: `builtin:${key}`, declaration, services, signatures, handlers: handlers as BuiltinServices["handlers"], authorize, replaceable };
}

// 第一跳的调用方链为空，只在实际派发时计算跳数。
const maxServiceHops = 8;
const denied = () => new ExtensionError(403, "Service access denied.", "PERMISSION_DENIED");
const unavailable = () => loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
const cancelled = () => new ExtensionError(503, "Service call cancelled.", "EXTENSION_CALL_CANCELLED");
function clients(rpc?: Rpc): Clients<Extension> {
  return Object.fromEntries(Object.entries(rpc?.methods ?? {}).map(([key, methods]) => [key,
    Object.fromEntries(methods.map(method => [method, (input: unknown, options?: { timeoutMs?: number }) =>
      rpc!.call(key, method, input, options?.timeoutMs)]))]));
}

// 仅保留宿主核验资源所需的原始输入。纯 Worker 服务没有宿主资源 ACL，不保留其业务参数。
function serviceAuthorization(route: Route, method: string, builtin: BuiltinServices | undefined, guard: BuiltinServices | undefined,
  input: Record<string, unknown> | undefined, generation: string | undefined, generationSignal: AbortSignal | undefined,
  active: (id: string, generation: string) => Promise<boolean>) {
  const { offer } = route;
  function permission(actor: ExtensionActor | null) {
    // 代次信号在停用时撤销；单次 RPC 信号在正常返回后也会中止，不能用于 HTTP 交付。
    if (generationSignal?.aborted) throw unavailable();
    if (actor && !permitted(actor, { access: offer.access, requires: offer.requires ?? [] })) throw denied();
  }
  async function authorize(actor: ExtensionActor | null) {
    permission(actor);
    if (builtin && !await builtin.authorize(actor, route.alias, method, input!)) throw denied();
    if (route.guard && (!guard || !await guard.authorize(actor, route.guard.alias, method, input!))) throw denied();
    if (generation && !await active(route.node.id, generation)) throw unavailable();
  }
  return { authorize, permission };
}

/** 只在一次同步投影内共享结果。启动时已阻塞环路；可选边不传播故障，恢复无需重建路由。 */
export function serviceAvailability(plan: Plan, live: ReadonlyMap<string, Provider>) {
  let cache: Map<string, boolean> | undefined;
  function available(id: string): boolean {
    if (plan.blocked.has(id)) return false;
    if (!id.startsWith("builtin:")) {
      const item = live.get(id);
      if (!item || item.scope.signal.aborted || item.worker?.health !== "running") return false;
    }
    const routes = plan.routes.get(id);
    if (!routes?.size) return true;
    const known = cache?.get(id);
    if (known !== undefined) return known;
    let healthy = true;
    for (const route of routes.values()) {
      if (!route.optional && !available(route.node.id)) { healthy = false; break; }
    }
    (cache ??= new Map()).set(id, healthy);
    return healthy;
  }
  return available;
}

/** 只使用启动事务发布的路由。调用树继承原始主体、请求编号和上游整个生命周期，不能由 IPC 指定目标。 */
export function serviceRouter(plan: Plan, live: Map<string, Provider>, builtins: BuiltinServices[],
  active: (id: string, generation: string) => Promise<boolean>, identity: Dependencies["identity"],
  checkProvider?: (id: string, alias: string, feature: string | undefined, subject: Subject, signal: AbortSignal) =>
    Promise<{ capabilities: ReadonlySet<string>; denied: (code: string) => Promise<void> }>) {
  const lifetime = new AbortController();
  const busy = new Map<string, number>();
  // 只记录每个方法最后一次撤权的序号。恢复授权不能复活旧代理，也不能误伤同组未撤权的方法。
  let grantEpoch = 0;
  const revoked = new Map<Route, Map<string, number>>();
  function setBackground(route: Route, methods: string[]) {
    for (const method of route.background) {
      if (methods.includes(method)) continue;
      let history = revoked.get(route);
      if (!history) revoked.set(route, history = new Map());
      history.set(method, ++grantEpoch);
    }
    route.background = methods;
  }
  function bind(id: string, parent: AbortSignal, subject: Subject, chain: string[] = [],
    verify: () => Promise<ExtensionActor | null> = subject.refresh, capabilities?: ReadonlySet<string>): Rpc | undefined {
    const routes = plan.routes.get(id);
    if (!routes?.size) return;
    const methods: Record<string, string[]> = Object.create(null);
    const boundAt = grantEpoch;
    const available = serviceAvailability(plan, live);
    for (const [alias, route] of routes) {
      if (capabilities && !capabilities.has("services." + alias)) continue;
      // 必选代理保留类型约定，调用时返回服务不可用；可选代理直接省略。
      const allowed = subject.actor.kind === "service" ? route.background : route.methods;
      if (allowed.length && (!route.optional || available(route.node.id))) methods[alias] = allowed;
    }
    return { methods, async call(alias, method, input, timeout) {
      const route = routes.get(alias);
      if (!route || !methods[alias]?.includes(method)) throw denied();
      // 代理只代表取得时的上限；旧代理和等待异步鉴权的请求都必须服从当前授权。
      const checkGrant = () => {
        if (subject.actor.kind === "service" && (revoked.get(route)?.get(method) ?? 0) > boundAt) throw denied();
      };
      checkGrant();
      if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000))
        throw new ExtensionError(422, "Invalid service deadline.", "EXTENSION_CONTRACT_INVALID");
      if (chain.length >= maxServiceHops || chain.includes(route.node.id) || id === route.node.id) throw loadError(409, "EXTENSION_SERVICE_CYCLE");
      const { node } = route;
      const signature = node.signatures[route.alias][method];
      const location = mismatch(signature.input, input, "input");
      if (location) throw new ExtensionError(422, "Invalid service input.", "EXTENSION_CONTRACT_INVALID", { location });
      // Worker 入参已由 IPC 复制；内置调用方仍持有原对象，异步鉴权和派发必须使用同一份快照。
      const data = (id.startsWith("builtin:") ? structuredClone(input) : input) as Record<string, unknown>;
      const builtin = builtins.find(b => b.id === node.id);
      const guard = route.guard && builtins.find(b => b.id === route.guard!.id);
      const target = live.get(node.id);
      // 存量代理不能复用绑定时的健康快照。两端共享本轮遍历，下一次检查重新读取。
      function requireReady() {
        const ready = serviceAvailability(plan, live);
        if (!ready(id) || !ready(node.id)) throw unavailable();
      }
      requireReady();
      const channel = target?.worker?.channel;
      if (!builtin && !channel) throw unavailable();
      const resource = builtin || guard ? data : undefined;
      const authorization = serviceAuthorization(route, method, builtin, guard, resource, target?.generation, target?.scope.signal, active);
      const local = new AbortController();
      const signal = AbortSignal.any([parent, local.signal, lifetime.signal, ...(channel ? [channel.signal, target!.scope.signal] : []),
        ...(timeout ? [AbortSignal.timeout(timeout)] : [])]);
      const check = async () => {
        if (signal.aborted) throw cancelled();
        const actor = await verify();
        if (subject.actor.kind === "user") {
          if (!actor || actor.userId !== subject.actor.userId) throw denied();
        }
        if (Object.hasOwn(data, "organizationId") && (!actor?.member || data.organizationId !== actor.member.organizationId)) throw denied();
        await authorization.authorize(actor);
        if (target && live.get(node.id) !== target) throw unavailable();
        if (signal.aborted) throw cancelled();
        // 等待鉴权或下游结果期间，任意必选节点都可能失联。
        checkGrant();
        requireReady();
        return actor;
      };
      const invoke = async () => {
        await check();
        // 服务处理器使用自己的声明，不能沿用上游操作或其他服务持有的能力。
        const delegated = target && checkProvider ? await checkProvider(node.id, route.alias, route.offer.feature, subject, signal) : undefined;
        // 等待提供方依赖时，上游身份和原模块资源 ACL 都可能失效。
        if (delegated && route.offer.feature) await check();
        const nested = (child: AbortSignal) => bind(node.id, child, subject, [...chain, id], check, delegated?.capabilities);
        if (signal.aborted) throw cancelled();
        // Worker 的 bind 在取得调用槽后、发送前执行；被通道拒绝的请求不消耗额度。
        const delivery = subject.delivery;
        function reserve() {
          checkGrant();
          if (!delivery) return;
          const bytes = resource ? Buffer.byteLength(JSON.stringify(resource)) : 0;
          if (delivery.calls >= 256 || delivery.bytes + bytes > 4 * 1024 * 1024)
            throw new ExtensionError(422, "Service recheck budget exceeded.", "EXTENSION_SERVICE_RECHECK_LIMIT");
          delivery.calls++;
          delivery.bytes += bytes;
        }
        let result: unknown;
        if (channel) {
          result = await channel.request({ kind: "service", key: route.alias, method, actor: subject.actor,
            input: data, requestId: subject.requestId }, signal, child => {
            reserve();
            return { rpc: nested(child), denied: delegated?.denied, authorize: async () => { await check(); } };
          });
        } else {
          reserve();
          result = await builtin!.handlers[route.alias][method]({ actor: Object.freeze(subject.actor), signal,
            input: structuredClone(data), services: clients(nested(signal)) });
        }
        await check();
        const output = mismatch(signature.output, result, "output");
        if (output) throw new ExtensionError(502, "Invalid service output.", "EXTENSION_CONTRACT_INVALID", { location: output });
        // 只有已通过契约、将交给调用方的结果才需要复核。不能截断授权记录后继续交付数据。
        delivery?.checks.push(authorization);
        // SDK 的服务输出根节点只允许严格对象；上面的校验已拒绝其他类型。
        return result as Record<string, unknown>;
      };
      const count = busy.get(node.id) ?? 0;
      if (count >= 32) throw new ExtensionError(429, "Service at capacity.", "EXTENSION_CALL_LIMIT");
      busy.set(node.id, count + 1);
      const abort = Promise.withResolvers<never>();
      const stop = () => abort.reject(cancelled());
      signal.addEventListener("abort", stop, { once: true });
      try {
        const work = invoke().finally(() => {
          busy.set(node.id, busy.get(node.id)! - 1);
          subject.descendants?.delete(work);
        });
        subject.descendants?.add(work);
        return await Promise.race([work, abort.promise]);
      } catch (error) {
        if (channel?.signal.aborted || target?.scope.signal.aborted) throw unavailable();
        if (error instanceof ExtensionError) throw error;
        throw new ExtensionError(502, "Service call failed.", "EXTENSION_CALL_FAILED");
      } finally {
        signal.removeEventListener("abort", stop);
        local.abort();
      }
    } };
  }
  return {
    close: () => lifetime.abort(),
    setBackground,
    scope: (id: string): ServiceScope => (signal, subject, allowed) => bind(id, signal, subject, [], subject.refresh, allowed),
    async clients<S extends Definition>(source: BuiltinServices<S>, request: Request, organizationId?: string) {
      if (!builtins.includes(source) || !serviceAvailability(plan, live)(source.id) || lifetime.signal.aborted) throw unavailable();
      const user = await identity.actor(request.headers);
      if (!user) throw denied();
      const member = organizationId ? await identity.membership(organizationId, user.userId) : null;
      if (organizationId && !member) throw denied();
      const actor: ServiceActor = { kind: "user", userId: user.userId, ...(member && { organizationId, memberId: member.id, generation: member.generation }) };
      const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(10000)]);
      return clients(bind(source.id, signal, { actor, requestId: requestIdFor(request), async refresh() {
        const current = await identity.actor(request.headers);
        if (current?.userId !== user.userId) throw denied();
        if (!member) return current;
        const now = await identity.membership(member.organizationId, user.userId);
        if (now?.id !== member.id || now.generation !== member.generation || now.organizationId !== member.organizationId) throw denied();
        return { ...current, member: now };
      } })) as Clients<Declared<S>>;
    },
  };
}
