import type { Manifest } from "./manifest";

export function storageSpace(binding?: string | { space: string }) {
  return typeof binding === "string" ? binding : binding?.space;
}

/** 供管理端核对声明和筛选审计。实际分派直接使用已校验的入口，不接受客户端指定范围。 */
export function entryScopes(m: Manifest): Record<string, string[]> {
  const scopes: Record<string, string[]> = {};
  for (const kind of ["pages", "slots", "operations", "resources", "schedules"] as const) {
    for (const item of m[kind] ?? []) {
      const scope: string[] = [];
      if ("models" in item && item.models) scope.push("models." + item.models);
      if ("storage" in item && item.storage) scope.push("storage." + storageSpace(item.storage));
      if ("services" in item && item.services) scope.push(...item.services.map(alias => "services." + alias));
      scopes[kind + "." + item.key] = scope;
    }
  }
  for (const [alias, offer] of Object.entries(m.services?.provides ?? {}))
    scopes["services." + alias] = (offer.services ?? []).map(name => "services." + name);
  return scopes;
}
