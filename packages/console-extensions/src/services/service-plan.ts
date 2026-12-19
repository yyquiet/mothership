import type { Contracts, Manifest, WireSchema } from "@mothership/console-sdk";
import { compareServiceVersions, satisfiesService } from "@mothership/console-sdk";
import { isDeepStrictEqual } from "node:util";
import type { BindingPolicy, ServiceLink } from "../../contracts";
import { loadError, loadFailure, type LoadFailure } from "../errors";

export type ServiceNode = {
  id: string;
  key: string;
  /** 识别同一安装、同一服务版本的修复包；内置实现没有归档摘要。 */
  digest?: string;
  services: Manifest["services"];
  signatures: Contracts["services"];
  // 仅宿主装配时可指定，不能由 ZIP 声明可替换的官方服务。
  replaceable?: readonly string[];
};
type Offer = NonNullable<NonNullable<Manifest["services"]>["provides"]>[string];
export type Route = { node: ServiceNode; alias: string; offer: Offer; methods: string[]; background: string[]; optional: boolean;
  guard?: { id: string; alias: string } };
export type Plan = ReturnType<typeof resolveServices>;
export const emptyPolicy = (): BindingPolicy => ({ defaults: {}, overrides: {}, pins: {}, applied: {}, grants: {} });

// 平台权限与组织权限检查的主体不同，不能用排序把两者当成可互换的等级。
function preserves(offer: Offer, floor: { access?: string; requires?: string[]; background?: string[] }, methods: string[]) {
  const access = offer.access ?? "platform";
  if (floor.access && floor.access !== access && !(floor.access === "organization" && access === "organizationAdmin") &&
      !(floor.access === "authenticated" && (!floor.requires?.length || access === "platform"))) return false;
  return !floor.requires?.some(action => !offer.requires?.includes(action)) &&
    !offer.background?.some(m => methods.includes(m) && floor.background && !floor.background.includes(m));
}

// JSON Schema 的必填字段和枚举值是集合。只在比较时忽略顺序，不改写已签名归档。
function sameValues(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  if (a.every((value, i) => value === b[i])) return true;
  return isDeepStrictEqual(new Set(a), new Set(b));
}

function sameSchema(a: WireSchema, b: WireSchema): boolean {
  if (a === b) return true;
  if ("anyOf" in a || "anyOf" in b) return "anyOf" in a && "anyOf" in b && sameSchema(a.anyOf[0], b.anyOf[0]);
  if (a.type === "object" && b.type === "object") {
    const keys = Object.keys(a.properties);
    return keys.length === Object.keys(b.properties).length && sameValues(a.required, b.required) &&
      keys.every(key => Object.hasOwn(b.properties, key) && sameSchema(a.properties[key]!, b.properties[key]!));
  }
  if (a.type === "array" && b.type === "array")
    return a.minItems === b.minItems && a.maxItems === b.maxItems && sameSchema(a.items, b.items);
  if (a.type === "string" && b.type === "string" && a.enum && b.enum)
    return a.minLength === b.minLength && a.maxLength === b.maxLength && sameValues(a.enum, b.enum);
  return isDeepStrictEqual(a, b);
}

/** 选择整批解析。只在同一个提供方内按版本排序，绝不按插件加载顺序消除歧义。 */
export function resolveServices(nodes: ServiceNode[], policy: BindingPolicy, restore?: ReadonlySet<string>) {
  // 展示候选时每家只保留最高兼容版本，回退资格则在折叠版本前单独记录。
  const recoverable = new Set<string>();
  const routes = new Map<string, Map<string, Route>>();
  const links: ServiceLink[] = [];
  const offers = new Map<string, { node: ServiceNode; alias: string; offer: Offer }[]>();
  const owners = new Map<string, { node: ServiceNode; alias: string; offer: Offer }>();
  const replaceable = new Set(nodes.filter(n => n.id.startsWith("builtin:")).flatMap(n => n.replaceable ?? []));
  const blocked = new Set<string>();
  for (const node of nodes) {
    if (routes.has(node.id)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
    routes.set(node.id, new Map());
    for (const [alias, offer] of Object.entries(node.services?.provides ?? {})) {
      if (offer.contract.startsWith("mothership.") && !node.id.startsWith("builtin:") && !replaceable.has(offer.contract))
        throw loadError(409, "EXTENSION_SERVICE_RESERVED");
      const list = offers.get(offer.contract) ?? [];
      if (list.some(p => p.node.id === node.id && p.offer.version.split(".")[0] === offer.version.split(".")[0]))
        throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
      const target = { node, alias, offer };
      const family = `${offer.contract}@${offer.version.split(".")[0]}`;
      const builtin = node.id.startsWith("builtin:");
      if ((builtin && node.replaceable?.includes(offer.contract)) ||
        (!offer.contract.startsWith("mothership.") && offer.contract.startsWith(node.key + "."))) {
        if (owners.has(family)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
        owners.set(family, target);
      }
      list.push(target);
      offers.set(offer.contract, list);
    }
  }
  for (const node of nodes) {
    for (const [alias, request] of Object.entries(node.services?.consumes ?? {})) {
      const { contract, methods, version, optional } = request;
      const id = `${node.id}/${alias}/${contract}`;
      const choices = new Map<string, Route>();
      const all = offers.get(contract) ?? [];
      const applied = policy.applied[id];
      const preferred = policy.overrides[id] ?? policy.defaults[contract] ?? policy.pins[id];
      let rejected: LoadFailure | undefined;
      const floor = { access: request.access ?? (request.requires?.length ? "platform" : undefined), requires: request.requires,
        background: request.background ?? (request.requires?.length || request.access?.startsWith("organization") ? [] : undefined) };
      for (const target of all) {
        const provider = target.node.id;
        const major = target.offer.version.split(".")[0];
        const owner = owners.get(`${contract}@${major}`);
        const official = owner?.node.id.startsWith("builtin:");
        // 优先解释指定实现；没有指定时，匹配版本的具体拒绝原因比其他版本不匹配更有用。
        function reject(reason: string, method?: string) {
          if ((preferred && preferred !== provider) || (rejected && rejected.params?.reason !== "VERSION")) return;
          rejected = loadFailure("EXTENSION_SERVICE_REQUIRED", { reason, contract, declared: version, services: target.node.key,
            current: target.offer.version, method });
        }
        if (!satisfiesService(target.offer.version, version)) { reject("VERSION"); continue; }
        if ((contract.startsWith("mothership.") && !provider.startsWith("builtin:") && !official) ||
          !preserves(target.offer, floor, methods) || (applied && !preserves(target.offer, applied, methods)) ||
          (owner && owner !== target && !preserves(target.offer, { access: "platform", background: [], ...owner.offer }, methods))) {
          reject("PERMISSION");
          continue;
        }
        if (!methods.every(method => {
          const expected = node.signatures[alias]?.[method];
          const actual = target.node.signatures[target.alias]?.[method];
          const original = owner && owner !== target ? owner.node.signatures[owner.alias]?.[method] : expected;
          if (!target.offer.methods.includes(method) || !expected || !actual || !original) reject("METHOD", method);
          else if (!sameSchema(actual.input, expected.input) || (original !== expected && !sameSchema(actual.input, original.input))) reject("INPUT", method);
          else if (!sameSchema(actual.output, expected.output) || (original !== expected && !sameSchema(actual.output, original.output))) reject("OUTPUT", method);
          else return true;
          return false;
        })) continue;
        if (applied?.provider === provider) {
          if (applied.version === target.offer.version) recoverable.add(id);
          else if (restore?.has(id)) continue;
        }
        const previous = choices.get(provider);
        if (previous && compareServiceVersions(previous.offer.version, target.offer.version) <= 0) continue;
        const guard = official && owner && owner !== target ? { id: owner.node.id, alias: owner.alias } : undefined;
        choices.set(provider, { ...target, guard, methods, optional: !!optional, background: methods.filter(m => target.offer.background?.includes(m)) });
      }
      const selected = preferred ?? (choices.size === 1 ? choices.keys().next().value : undefined);
      const route = selected ? choices.get(selected) : undefined;
      if (route) routes.get(node.id)!.set(alias, route);
      else if (!optional) blocked.add(node.id);
      const grant = policy.grants[id];
      const allowed = route && grant?.provider === route.node.id && grant.version === route.offer.version
        ? route.background.filter(m => grant.methods.includes(m)) : [];
      links.push({ id, consumer: node.id, key: node.key, alias, contract, version, methods, optional: !!optional,
        provider: selected, background: allowed,
        diagnostic: route ? undefined : !preferred && choices.size > 1
          ? loadFailure("EXTENSION_SERVICE_REQUIRED", { reason: "AMBIGUOUS", contract, declared: version,
            services: [...choices.values()].map(c => c.node.key).slice(0, 60).join(", ") })
          : rejected ?? loadFailure("EXTENSION_SERVICE_REQUIRED", { reason: preferred ? "REMOVED" : "MISSING", contract, declared: version }),
        issue: route ? undefined : !preferred && choices.size > 1 ? "ambiguous" : rejected ? "incompatible" : "missing",
        choices: [...choices.values()].map(c => ({ id: c.node.id, key: c.node.key, version: c.offer.version, background: c.background })) });
      if (route) route.background = allowed;
    }
  }
  // 可选边一旦绑定也可能形成递归；保留完整环供管理端定位，不向调用方暴露其他安装。
  const path: string[] = [], visited = new Set<string>(), cycles: string[][] = [];
  function visit(id: string) {
    const index = path.indexOf(id);
    if (index !== -1) {
      const cycle = [...path.slice(index), id];
      cycles.push(cycle);
      for (const member of cycle) blocked.add(member);
      return;
    }
    if (visited.has(id)) return;
    visited.add(id);
    path.push(id);
    for (const edge of routes.get(id)!.values()) visit(edge.node.id);
    path.pop();
  }
  for (const id of routes.keys()) visit(id);
  propagate(links, blocked);
  const names = new Map(nodes.map(node => [node.id, node.key]));
  return { routes, links, blocked, cycles, names, recoverable };
}

/** 启动失败记录指向具体必选边，而不是把调用方自己写成缺失的服务。 */
export function requiredFailure(plan: Plan, id: string) {
  const link = plan.links.find(l => l.consumer === id && !l.optional && (l.issue || (l.provider && plan.blocked.has(l.provider))));
  const params = link ? link.diagnostic?.params ?? {
    reason: "PROVIDER", contract: link.contract, declared: link.version, services: plan.names.get(link.provider!),
  } : { services: plan.names.get(id) };
  return { link, failure: loadFailure("EXTENSION_SERVICE_REQUIRED", params) };
}

/** 只尝试上次生效的精确实现。重新走相同的签名、权限和环路检查，不改变管理员保存的目标。 */
export function recoverBindings(nodes: ServiceNode[], policy: BindingPolicy, staged: Plan, unavailable: Set<string>, failed: ReadonlyMap<string, unknown>) {
  const blocked = new Set([...staged.blocked, ...unavailable]);
  propagate(staged.links, blocked);
  const overrides = { ...policy.overrides };
  const restore = new Set<string>();
  for (const link of staged.links) {
    const previous = policy.applied[link.id];
    if (!previous || !link.provider || link.provider === previous.provider || unavailable.has(link.consumer) ||
      (!blocked.has(link.provider) && !failed.has(link.provider)) || unavailable.has(previous.provider)) continue;
    if (!staged.recoverable.has(link.id)) continue;
    overrides[link.id] = previous.provider;
    restore.add(link.id);
  }
  if (restore.size) {
    const recovered = resolveServices(nodes, { ...policy, overrides }, restore);
    for (const id of unavailable) recovered.blocked.add(id);
    propagate(recovered.links, recovered.blocked);
    if (!recovered.cycles.length && [...recovered.blocked].every(id => blocked.has(id))) return recovered;
  }
  staged.blocked = blocked;
  return staged;
}

/** 只有两端都已发布才更新成功快照。后台授权始终从当前策略重新计算。 */
export function publishedPolicy(policy: BindingPolicy, plan: Plan): BindingPolicy {
  const applied = { ...policy.applied };
  const pins = { ...policy.pins };
  for (const link of plan.links) {
    const route = plan.routes.get(link.consumer)?.get(link.alias);
    if (!route || plan.blocked.has(link.consumer) || plan.blocked.has(route.node.id)) continue;
    // 候选唯一不等于已生效。首次启动失败后新增第二家时，仍应要求管理员明确选择。
    pins[link.id] = route.node.id;
    const { offer } = route;
    applied[link.id] = { provider: route.node.id, version: offer.version, access: offer.access ?? "platform",
      requires: offer.requires ?? [], background: offer.background ?? [] };
  }
  return { ...policy, pins, applied };
}

/** 按传递依赖阻止激活，已有独立服务和可选依赖不随之失效。 */
export function propagate(links: ServiceLink[], blocked: Set<string>) {
  let count;
  do {
    count = blocked.size;
    for (const link of links) if (!link.optional && link.provider && blocked.has(link.provider)) blocked.add(link.consumer);
  } while (blocked.size !== count);
}

export function validateChange(before: Plan, after: Plan) {
  if (after.cycles.length) throw loadError(409, "EXTENSION_SERVICE_CYCLE", {
    services: after.cycles[0].map(id => after.names.get(id)).join(" → "),
  });
  const affected = [...after.blocked].filter(id => before.routes.has(id) && !before.blocked.has(id));
  if (affected.length) {
    const { failure } = requiredFailure(after, affected[0]!);
    if (failure.params?.reason && failure.params.reason !== "REMOVED")
      throw loadError(409, "EXTENSION_SERVICE_REQUIRED", failure.params);
    throw loadError(409, "EXTENSION_SERVICE_REQUIRED", { services: affected.map(id => after.names.get(id)).join(", ") });
  }
}
