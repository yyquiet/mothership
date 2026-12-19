import { compileServices, mismatch, type Extension } from "@mothership/console-sdk";
import type { Clients, ServiceActor, ServiceInvocation, TypedServices } from "@mothership/console-sdk/server";
import { requestIdFor } from "@mothership/api/server";
import type { Dependencies, ExtensionActor } from "../types";
import { ExtensionError, loadError } from "../errors";
import type { Plan, ServiceNode } from "./service-plan";
import { permitted } from "./operations";
import type { Access } from "./worker/capabilities";
import type { ExtensionWorker } from "./worker/supervisor";

type Rpc = NonNullable<Access["rpc"]>;
type Definition = NonNullable<Extension["services"]>;
type Declared<S extends Definition> = Omit<Extension, "services"> & { services: S };
type Subject = {
  actor: ServiceActor;
  requestId: string;
  refresh(): Promise<ExtensionActor | null>;
  /** 同一任务的每一跳共享；超时只终止结果交付，不代表处理器已经退出。 */
  descendants?: Set<Promise<unknown>>;
};
export type ServiceScope = (signal: AbortSignal, subject: Subject) => Rpc | undefined;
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

const denied = () => new ExtensionError(403, "Service access denied.", "PERMISSION_DENIED");
const unavailable = () => loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
const cancelled = () => new ExtensionError(503, "Service call cancelled.", "EXTENSION_CALL_CANCELLED");
function clients(rpc?: Rpc): Clients<Extension> {
  return Object.fromEntries(Object.entries(rpc?.methods ?? {}).map(([key, methods]) => [key,
    Object.fromEntries(methods.map(method => [method, (input: unknown, options?: { timeoutMs?: number }) =>
      rpc!.call(key, method, input, options?.timeoutMs)]))]));
}

/** 只使用启动事务发布的路由。调用树继承原始主体、请求编号和上游整个生命周期，不能由 IPC 指定目标。 */
export function serviceRouter(plan: Plan, live: Map<string, Provider>, builtins: BuiltinServices[],
  active: (id: string, generation: string) => Promise<boolean>, identity: Dependencies["identity"]) {
  const lifetime = new AbortController();
  const busy = new Map<string, number>();
  function bind(id: string, parent: AbortSignal, subject: Subject, chain: string[] = [],
    verify: () => Promise<ExtensionActor | null> = subject.refresh): Rpc | undefined {
    const routes = plan.routes.get(id);
    if (!routes?.size) return;
    const methods: Record<string, string[]> = Object.create(null);
    for (const [alias, route] of routes) {
      const target = live.get(route.node.id);
      if (plan.blocked.has(route.node.id) || (!route.node.id.startsWith("builtin:") && (!target || target.scope.signal.aborted))) continue;
      const allowed = subject.actor.kind === "service" ? route.background : route.methods;
      if (allowed.length && (!route.optional || !target || target.worker?.health === "running")) methods[alias] = allowed;
    }
    return { methods, async call(alias, method, input, timeout) {
      const route = routes.get(alias);
      if (!route || !methods[alias]?.includes(method)) throw denied();
      if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000))
        throw new ExtensionError(422, "Invalid service deadline.", "EXTENSION_CONTRACT_INVALID");
      if (chain.length >= 8 || chain.includes(route.node.id) || id === route.node.id) throw loadError(409, "EXTENSION_SERVICE_CYCLE");
      const { node, offer } = route;
      const signature = node.signatures[route.alias][method];
      const location = mismatch(signature.input, input, "input");
      if (location) throw new ExtensionError(422, "Invalid service input.", "EXTENSION_CONTRACT_INVALID", { location });
      // Worker 入参已由 IPC 复制；内置调用方仍持有原对象，异步鉴权和派发必须使用同一份快照。
      const data = (id.startsWith("builtin:") ? structuredClone(input) : input) as Record<string, unknown>;
      const builtin = builtins.find(b => b.id === node.id);
      const guard = route.guard && builtins.find(b => b.id === route.guard!.id);
      const target = live.get(node.id);
      if (target && target.worker?.health !== "running") throw unavailable();
      const channel = target?.worker?.channel;
      if (!builtin && !channel) throw unavailable();
      const local = new AbortController();
      const signal = AbortSignal.any([parent, local.signal, lifetime.signal, ...(channel ? [channel.signal, target!.scope.signal] : []),
        ...(timeout ? [AbortSignal.timeout(timeout)] : [])]);
      const check = async () => {
        if (signal.aborted) throw cancelled();
        const actor = await verify();
        if (subject.actor.kind === "user") {
          if (!actor || actor.userId !== subject.actor.userId || !permitted(actor, { access: offer.access, requires: offer.requires ?? [] })) throw denied();
        } else if (!route.background.includes(method)) throw denied();
        if (Object.hasOwn(data, "organizationId") && (!actor?.member || data.organizationId !== actor.member.organizationId)) throw denied();
        if (builtin && !await builtin.authorize(actor, route.alias, method, data)) throw denied();
        if (route.guard && (!guard || !await guard.authorize(actor, route.guard.alias, method, data))) throw denied();
        if (target && (live.get(node.id) !== target || !await active(node.id, target.generation))) throw unavailable();
        if (signal.aborted) throw cancelled();
        return actor;
      };
      const invoke = async () => {
        await check();
        const nested = (child: AbortSignal) => bind(node.id, child, subject, [...chain, id], check);
        if (signal.aborted) throw cancelled();
        const result = channel ? await channel.request({ kind: "service", key: route.alias, method, actor: subject.actor,
          input: data, requestId: subject.requestId }, signal, child => ({ rpc: nested(child), authorize: async () => { await check(); } }))
          : await builtin!.handlers[route.alias][method]({ actor: Object.freeze(subject.actor), signal, input: data, services: clients(nested(signal)) });
        await check();
        const output = mismatch(signature.output, result, "output");
        if (output) throw new ExtensionError(502, "Invalid service output.", "EXTENSION_CONTRACT_INVALID", { location: output });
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
    scope: (id: string): ServiceScope => (signal, subject) => bind(id, signal, subject),
    async clients<S extends Definition>(source: BuiltinServices<S>, request: Request, organizationId?: string) {
      if (!builtins.includes(source) || plan.blocked.has(source.id) || lifetime.signal.aborted) throw unavailable();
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
