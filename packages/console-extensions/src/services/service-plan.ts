import type { Contracts, Manifest, WireSchema } from "@mothership/console-sdk";
import { isDeepStrictEqual } from "node:util";
import type { ServiceLink } from "../../contracts";
import { loadError, loadFailure } from "../errors";

export type ServiceNode = {
  id: string;
  key: string;
  digest?: string;
  services: Manifest["services"];
  signatures: Contracts["services"];
};
type Offer = NonNullable<NonNullable<Manifest["services"]>["provides"]>[string];
export type Route = { node: ServiceNode; alias: string; offer: Offer; request: NonNullable<NonNullable<Manifest["services"]>["consumes"]>[string]; methods: string[]; background: string[]; optional: boolean };
export type Plan = ReturnType<typeof resolveServices>;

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

/** 服务只按唯一契约定位。安装顺序、历史绑定和版本均不参与路由。 */
export function resolveServices(nodes: ServiceNode[]) {
  const routes = new Map<string, Map<string, Route>>();
  const links: ServiceLink[] = [];
  const offers = new Map<string, Pick<Route, "node" | "alias" | "offer">>();
  const blocked = new Set<string>();
  for (const node of nodes) {
    if (routes.has(node.id)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
    routes.set(node.id, new Map());
    for (const [alias, offer] of Object.entries(node.services?.provides ?? {})) {
      if (offer.contract.startsWith("mothership.") && !node.id.startsWith("builtin:"))
        throw loadError(409, "EXTENSION_SERVICE_RESERVED");
      if (offers.has(offer.contract)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
      offers.set(offer.contract, { node, alias, offer });
    }
  }
  for (const node of nodes) {
    for (const [alias, request] of Object.entries(node.services?.consumes ?? {})) {
      const { contract, methods } = request;
      const optional = !!request.optional;
      const target = offers.get(contract);
      const link: ServiceLink = { consumer: node.id, key: node.key, alias, contract, optional };
      links.push(link);
      if (!target) {
        link.diagnostic = loadFailure("EXTENSION_SERVICE_REQUIRED", { reason: "MISSING", contract });
      } else {
        if (target.node.id === node.id) throw loadError(409, "EXTENSION_SERVICE_CYCLE");
        for (const method of methods) {
          const expected = node.signatures[alias]?.[method];
          const actual = target.node.signatures[target.alias]?.[method];
          const reason = !target.offer.methods.includes(method) || !expected || !actual ? "METHOD"
            : !sameSchema(actual.input, expected.input) ? "INPUT"
            : !sameSchema(actual.output, expected.output) ? "OUTPUT" : undefined;
          if (reason) {
            link.diagnostic = loadFailure("EXTENSION_SERVICE_REQUIRED", { reason, contract, services: target.node.key, method });
            break;
          }
        }
        if (!link.diagnostic) {
          link.provider = target.node.id;
          const userOnly = request.requires?.length || request.access?.startsWith("organization");
          const background = userOnly ? [] : methods.filter(m => target.offer.background?.includes(m) && (!request.background || request.background.includes(m)));
          routes.get(node.id)!.set(alias, { ...target, methods, optional, background, request });
        }
      }
      if (link.diagnostic && !optional) blocked.add(node.id);
    }
  }
  // 仅必选边参与启动顺序；可选回边由每次 RPC 的调用链检查拦截。
  const order: string[] = [];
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
    for (const edge of routes.get(id)!.values()) if (!edge.optional) visit(edge.node.id);
    path.pop();
    order.push(id);
  }
  for (const id of routes.keys()) visit(id);
  propagate(links, blocked);
  const names = new Map(nodes.map(node => [node.id, node.key]));
  return { routes, links, blocked, cycles, names, order };
}

/** 启动失败记录指向具体必选边，而不是把调用方自己写成缺失的服务。 */
export function requiredFailure(plan: Plan, id: string) {
  const link = plan.links.find(l => l.consumer === id && !l.optional && (l.diagnostic || (l.provider && plan.blocked.has(l.provider))));
  const params = link ? link.diagnostic?.params ?? {
    reason: "PROVIDER", contract: link.contract, services: plan.names.get(link.provider!),
  } : { services: plan.names.get(id) };
  return { link, failure: loadFailure("EXTENSION_SERVICE_REQUIRED", params) };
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
