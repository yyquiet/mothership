import type { Contracts, Manifest, WireSchema } from "@mothership/console-sdk";
import { isDeepStrictEqual } from "node:util";
import type { ServiceLink } from "../../contracts";
import { loadError, loadFailure } from "../errors";

export type ServiceNode = {
  id: string;
  key: string;
  services: Manifest["services"];
  signatures: Contracts["services"];
};
type Offer = NonNullable<NonNullable<Manifest["services"]>["provides"]>[string];
export type Route = { node: ServiceNode; alias: string; offer: Offer; methods: string[]; background: string[] };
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

/** 预检和确认只核对唯一提供方，不要求消费方或下游同时安装。 */
export function serviceOffers<T extends Pick<ServiceNode, "id" | "services">>(nodes: T[]) {
  const offers = new Map<string, { node: T; alias: string; offer: Offer }>();
  for (const node of nodes) {
    for (const [alias, offer] of Object.entries(node.services?.provides ?? {})) {
      if (offer.contract.startsWith("mothership.") && !node.id.startsWith("builtin:"))
        throw loadError(409, "EXTENSION_SERVICE_RESERVED");
      if (offers.has(offer.contract)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
      offers.set(offer.contract, { node, alias, offer });
    }
  }
  return offers;
}

/** 启动仅使用校验过的归档和内置声明，签名不匹配时保留诊断，不产生代理。 */
export function resolveServices(nodes: ServiceNode[]) {
  const routes = new Map<string, Map<string, Route>>();
  const links: ServiceLink[] = [];
  const offers = serviceOffers(nodes);
  for (const node of nodes) {
    if (routes.has(node.id)) throw loadError(409, "EXTENSION_SERVICE_CONFLICT");
    routes.set(node.id, new Map());
    for (const [alias, request] of Object.entries(node.services?.consumes ?? {})) {
      const { contract, methods } = request;
      const target = offers.get(contract);
      const link: ServiceLink = { consumer: node.id, alias, contract };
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
          const background = methods.filter(m => target.offer.background?.includes(m));
          routes.get(node.id)!.set(alias, { ...target, methods, background });
        }
      }
    }
  }
  const names = new Map(nodes.map(node => [node.id, node.key]));
  return { routes, links, names };
}
