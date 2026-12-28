import { entryScopes } from "@mothership/console-sdk/web";
import { translate } from "@mothership/ui/i18n";
import { newRequestId } from "@mothership/api/client";
import type { Manifest } from "@mothership/console-sdk";
import { type slotDefinitions, type Installation, type Summary } from "../contracts";

export function slotTitle(at: keyof typeof slotDefinitions) {
  const titles = {
    "knowledge.detail.tabs": "knowledge.knowledgeBaseDetails",
    "header.actions": "extensions.headerSlot",
    "account.menu": "extensions.accountSlot",
  } as const;
  return translate(titles[at]);
}

/** Management endpoint shared with the recovery checker. */
export const path = "/api/console-extensions";

/** A digest refers to immutable bytes, including after archival. */
export function version(item: Installation, digest: string | null) {
  if (!digest) return translate("common.disable");
  const value = item.history.find((h) => h.digest === digest);
  return value ? "v" + (value.manifest ? value.manifest.version : value.version) : translate("extensions.unknownVersion");
}

/** 启用不隐式换版。没有运行记录且只有一个可用包时，选择该包。 */
export function enableCandidate(row: Installation) {
  const digest = row.running ?? row.resumeDigest;
  const available = row.history.flatMap(h => h.available ? [h] : []);
  return digest ? available.find(h => h.digest === digest) : available.length === 1 ? available[0] : undefined;
}

/** Prefer the active manifest when presenting the impact of a pending change. */
export function manifestOf(row: Installation) {
  return (
    row.history.find((h) => h.digest === row.running) ??
    row.history.find((h) => h.digest === row.desired) ??
    row.history.find((h) => h.digest === row.resumeDigest) ??
    row.history.at(-1)
  )?.manifest;
}

// 保留的静态页面摘要并不表示后台仍然运行；重选同版本也必须重新启动。
export function needsRestart(row: Installation) {
  return row.running !== row.desired || (!!row.running && row.generation === null);
}

/** A pending disable must not be confused with a confirmed stop. */
export function intent(row: Installation) {
  if (row.runtimeCleanup) return translate(row.runtimeCleanup.failure ? "extensions.runtimeCleanupFailed" : "extensions.runtimeCleaning");
  if (row.running && row.generation === null) return translate(row.desired ? "extensions.pendingEnable" : "extensions.backendStopped");
  if (row.cleanupPending) return translate("extensions.cleanupIncomplete");
  if (row.uninstalled) return translate("extensions.uninstalled");
  if (row.failure) return translate("extensions.inactive");
  if (row.desired === row.running) return row.running ? translate("common.running") : translate("common.disabled");
  return !row.desired ? translate("extensions.pendingDisable") : row.running ? translate("extensions.pendingVersionChange") : translate("extensions.pendingEnable");
}

type FilePermission = NonNullable<NonNullable<Manifest["capabilities"]>["storage"]>[string]["permissions"][number] | "transfers" | "readAll";

/** 与宿主一致：按入口绑定空间，GET 只能读。相同空间的不同入口可能获得不同的新增权限。 */
export function addedStoragePermissions(previous: Manifest | undefined, next: Manifest) {
  function bindings(m?: Manifest) {
    const result = new Map<string, { space: string; permissions: FilePermission[] }>();
    if (!m) return result;
    for (const area of ["operations", "schedules"] as const) for (const entry of m[area] ?? []) {
      const space = entry.storage?.space;
      if (!space) continue;
      const permissions = m.capabilities?.storage?.[space]?.permissions ?? [];
      const allowed: FilePermission[] = "method" in entry && entry.method === "GET" ? permissions.filter(p => p === "read") : [...permissions];
      if ("transfers" in entry && entry.transfers) allowed.push("transfers");
      result.set(area + "." + entry.key, { space, permissions: allowed });
    }
    for (const resource of m.resources) {
      if (resource.storage) result.set("resources." + resource.key, { space: resource.storage.space, permissions: ["read", "readAll"] });
    }
    return result;
  }
  const before = bindings(previous);
  const changes = new Map<string, { space: string; added: FilePermission[]; entries: string[] }>();
  for (const [entry, { space, permissions }] of bindings(next)) {
    const old = before.get(entry);
    const added = permissions.filter(p => old?.space !== space || !old.permissions.includes(p));
    if (!added.length) continue;
    const key = space + ":" + added.join(",");
    const group = changes.get(key);
    if (group) group.entries.push(entry);
    else changes.set(key, { space, added, entries: [entry] });
  }
  // 空间声明新增但尚无入口可用的权限也要提示，不能误列在只读入口下。
  const result = [...changes.values()];
  for (const [space, storage] of Object.entries(next.capabilities?.storage ?? {})) {
    const old = previous?.capabilities?.storage?.[space]?.permissions;
    const added = storage.permissions.filter(p => !old?.includes(p) && !result.some(row => row.space === space && row.added.includes(p)));
    if (added.length) result.push({ space, added, entries: [] });
  }
  return result;
}

/** 逐入口比较实际代理范围。服务别名不变时仍检查契约和新增方法。 */
export function expandedOperations(previous: Manifest | undefined, next: Manifest) {
  const before = previous ? entryScopes(previous) : {};
  const scopes = entryScopes(next);
  return Object.entries(scopes).flatMap(([entry, scope]) => {
    const old = before[entry] ?? [];
    const added = scope.filter(key => {
      if (key.startsWith("storage.")) return false; // 由 addedStoragePermissions 按动作比较。
      if (!old.includes(key)) return true;
      if (!key.startsWith("services.")) return false;
      const alias = key.slice(9);
      const prior = previous?.services?.consumes?.[alias];
      const current = next.services!.consumes![alias];
      return prior?.contract !== current.contract || current.methods.some(method => !prior.methods.includes(method));
    });
    return added.length ? [{ entry, added }] : [];
  });
}

/** Compare by stable declaration key. A move preserves the URL and the installation identity. */
export function destinations(manifest?: Manifest) {
  const items = new Map<string, string>();
  if (!manifest) return items;
  const groups = new Map([
    ["extensions", translate("common.consoleExtensions")],
    ["resources", translate("common.resources")],
    ["organization", translate("common.organizationAndAccess")],
  ]);
  for (const g of manifest.groups ?? []) groups.set(g.key, g.title);
  function location(group: string | null, title: string) {
    return group === null ? title : groups.get(group) + " / " + title;
  }
  if (manifest.directory) items.set("directory", translate("extensions.organizationAndAccessEnterpriseDirectories"));
  for (const item of manifest.resources)
    items.set("resource." + item.key, location(item.group === undefined ? "resources" : item.group, item.title));
  for (const item of manifest.pages) {
    if (!manifest.resources.some((r) => r.pageKey === item.key))
      items.set("page." + item.key, item.area === "work" ? translate("extensions.workspace") + location(item.group ?? null, item.title)
        : location(item.group === undefined ? "extensions" : item.group, item.title));
  }
  for (const item of manifest.slots) items.set("slot." + item.key, slotTitle(item.at) + " / " + item.title);
  return items;
}

/** Render the menu changes before trusting an install, rollback or deactivation. */
export function navigationChanges(from?: Manifest, to?: Manifest) {
  const before = destinations(from),
    after = destinations(to);
  const changes: string[] = [];
  for (const [key, location] of before) {
    const next = after.get(key);
    if (!next) changes.push(translate("extensions.remove") + location);
    else if (location !== next) changes.push(translate("extensions.move") + location + " → " + next);
  }
  for (const [key, location] of after) if (!before.has(key)) changes.push(translate("extensions.add") + location);
  return changes;
}

/** Remember only the activation target, never package configuration or files. */
export function restartTicket(data: Summary) {
  return {
    bootId: data.restart.bootId,
    requestId: newRequestId(),
    at: Date.now(),
    targets: data.items.filter((i) => !i.uninstalled).map(({ key, desired }) => ({ key, desired })),
  };
}

/** An unchanged boot identifier is not proof of success, even if health checks pass. */
export function compareRestart(ticket: ReturnType<typeof restartTicket>, data: Summary) {
  if (ticket.bootId === data.restart.bootId) return undefined;
  const failures: string[] = [];
  for (const target of ticket.targets) {
    const item = data.items.find(row => row.key === target.key);
    if (!item || item.uninstalled || item.failure || item.worker === "tripped" || item.runtimeCleanup?.failure ||
      needsRestart(item) || item.desired !== target.desired) failures.push(target.key);
    else if (item.worker === "recovering" || item.runtimeCleanup) return "recovering" as const;
  }
  return failures;
}
