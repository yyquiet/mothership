import { newRequestId } from "@mothership/api/client";
import type { Manifest } from "@mothership/console-sdk";
import { requiresRestart, slotDefinitions, type Installation, type Summary } from "../contracts";

/** Management endpoint shared with the recovery checker. */
export const path = "/api/console-extensions";

/** A digest refers to immutable bytes, including after archival. */
export function version(item: Installation, digest: string | null) {
  if (!digest) return "停用";
  const value = item.history.find((h) => h.digest === digest);
  return value ? "v" + value.manifest.version : "未知版本";
}

/** Prefer the active manifest when presenting the impact of a pending change. */
export function manifestOf(row: Installation) {
  return (
    row.history.find((h) => h.digest === row.running)?.manifest ??
    row.history.find((h) => h.digest === row.desired)?.manifest ??
    row.history.at(-1)?.manifest
  );
}

/** Whether the pending intent touches an ability that only activates on restart. */
export function restartRequiredChange(item: Installation) {
  const running = item.history.find(h => h.digest === item.running)?.manifest;
  const desired = item.history.find(h => h.digest === item.desired)?.manifest;
  return (!!running && requiresRestart(running)) || (!!desired && requiresRestart(desired));
}

/** Notify open console tabs that the permitted catalog changed without carrying any session data. */
export function publishCatalogChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("mothership:extension-catalog-change"));
  try { localStorage.setItem("mothership.extension-catalog-change", crypto.randomUUID()); } catch { /* Focus and interval refresh remain. */ }
}

/** A pending disable must not be confused with a confirmed stop. */
export function intent(row: Installation) {
  if (row.cleanupPending) return "清理未完成";
  if (row.uninstalled) return "已卸载";
  if (row.failure) return "未生效";
  if (row.desired === row.running) return row.running ? "运行中" : "已停用";
  return !row.desired ? "待停用" : row.running ? "待切换版本" : "待启用";
}

/** Compare by stable declaration key. A move preserves the URL and the installation identity. */
export function destinations(manifest?: Manifest) {
  const items = new Map<string, string>();
  if (!manifest) return items;
  const groups = new Map([
    ["extensions", "控制台扩展"],
    ["resources", "资源管理"],
    ["organization", "组织与访问"],
  ]);
  for (const g of manifest.groups ?? []) groups.set(g.key, g.title);
  function location(group: string | null, title: string) {
    return group === null ? title : groups.get(group) + " / " + title;
  }
  if (manifest.directory) items.set("directory", "组织与访问 / 企业目录");
  for (const item of manifest.resources)
    items.set("resource." + item.key, location(item.group === undefined ? "resources" : item.group, item.title));
  for (const item of manifest.pages) {
    if (!manifest.resources.some((r) => r.pageKey === item.key))
      items.set("page." + item.key, item.area === "work" ? "工作区 / " + location(item.group ?? null, item.title)
        : location(item.group === undefined ? "extensions" : item.group, item.title));
  }
  for (const item of manifest.slots) items.set("slot." + item.key, slotDefinitions[item.at].title + " / " + item.title);
  return items;
}

/** Render the menu changes before trusting an install, rollback or deactivation. */
export function navigationChanges(from?: Manifest, to?: Manifest) {
  const before = destinations(from),
    after = destinations(to);
  const changes: string[] = [];
  for (const [key, location] of before) {
    const next = after.get(key);
    if (!next) changes.push("移除　" + location);
    else if (location !== next) changes.push("移动　" + location + " → " + next);
  }
  for (const [key, location] of after) if (!before.has(key)) changes.push("新增　" + location);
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
  return ticket.targets
    .filter((target) => {
      const item = data.items.find((row) => row.key === target.key);
      return !item || item.uninstalled || item.failure || item.running !== target.desired || item.desired !== target.desired;
    })
    .map((t) => t.key);
}
