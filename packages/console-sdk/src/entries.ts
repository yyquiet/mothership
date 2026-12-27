import type { Manifest } from "./manifest";

export type EntryStatus = "available" | "degraded" | "blocked" | "unconfirmed";
export type EntryState = { status: EntryStatus; reason?: "dependency" };
export type EntryDependency = { key: string; optional: boolean };
type Entry = Pick<Manifest["operations"][number], "dependencies">;

export function storageSpace(binding?: string | { space: string }) {
  return typeof binding === "string" ? binding : binding?.space;
}

export function modelMode({ dependencies }: Entry) {
  for (const keys of [dependencies?.required, dependencies?.optional]) {
    if (keys?.includes("models.stream")) return "stream";
    if (keys?.includes("models.chat")) return "chat";
  }
  return false;
}

/** 入口由类别和原始键定位。空间和调度依赖仅从实际绑定推导，不写回清单。 */
export function entryDependencies(m: Manifest): Record<string, EntryDependency[]> {
  const graph: Record<string, EntryDependency[]> = {};
  function add(key: string, { dependencies, storage }: Entry & { storage?: string | { space: string; optional?: true } }, task = false) {
    const list = [
      ...(dependencies?.required ?? []).map(key => ({ key, optional: false })),
      ...(dependencies?.optional ?? []).map(key => ({ key, optional: true })),
    ];
    if (storage) list.push({ key: "storage." + storageSpace(storage), optional: typeof storage === "object" && !!storage.optional });
    if (task) list.push({ key: "scheduler", optional: false });
    graph[key] = list;
  }
  for (const kind of ["pages", "slots", "operations", "resources", "schedules"] as const)
    for (const item of m[kind] ?? []) add(kind + "." + item.key, item, kind === "schedules");
  for (const [alias, service] of Object.entries(m.services?.provides ?? {})) add("services." + alias, service);
  return graph;
}
