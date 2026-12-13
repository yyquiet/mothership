import type { CatalogItem } from "@mothership/console-extensions/contracts";
import type { ResourceType } from "@mothership/extension-resources/contracts";
import type { Permissions } from "@mothership/ui";
import { entries } from "./business-navigation";

/** Registered routes also serve as the renderers for their dynamic children. */
export type BasePage = keyof typeof entries;
type DynamicPage = `/extensions/${string}/${string}` | `/extension-resources/${string}`;
/** Includes account-filtered URLs that can be restored from browser preferences. */
export type Page = BasePage | DynamicPage;
/** Built-in routes installed by the browser router. */
export const paths = Object.keys(entries) as BasePage[];
/** The working area and administration have independent destinations. */
export type ConsoleMode = "work" | "manage";
const groups = {
  organization: { key: "organization", title: "组织与访问", icon: "ApartmentOutlined", order: 100 },
  resources: { key: "resources", title: "资源管理", icon: "FolderOutlined", order: 200 },
  extensions: { key: "extensions", title: "控制台扩展", icon: "AppstoreOutlined", order: 400 },
};
/** Prefixing external group keys keeps legacy preferences unambiguous. */
export type NavigationGroup = keyof typeof groups | `custom:${string}`;
type Group = { key: string; title: string; icon?: string; order?: number };
type Contribution = { key: string; label: string; icon: string; order?: number; group: NavigationGroup | null;
  resource?: ResourceType; view?: DynamicPage };
type WorkPage = "/workbench" | "/model-usage";
type ManagementPage = Exclude<Page, WorkPage>;
/** Capabilities and catalog snapshots must belong to the same account and organization. */
export type ConsoleAccess = { permissions: Permissions; knowledgeEnabled?: boolean; hasDirectory?: boolean;
  dynamic?: Map<Page, Contribution>; custom?: Map<NavigationGroup, Group>; aliases?: Map<Page, DynamicPage> };
/** Layout and navigation choices are scoped to the authenticated account. */
export type NavigationPreferences = {
  workPage: WorkPage;
  managementPage: ManagementPage;
  openGroups: NavigationGroup[];
  sidebarHidden: boolean;
  organizationId?: string;
  lastPage?: Page;
};

function groupKey(key: string | null): NavigationGroup | null {
  return key === null ? null : Object.hasOwn(groups, key) ? key as keyof typeof groups : `custom:${key}`;
}

/** Join only active, permission-filtered declarations. A replacement must match both catalogs. */
export function contributions(permissions: Permissions, items: CatalogItem[], types: ResourceType[]) {
  const dynamic = new Map<Page, Contribution>();
  const custom = new Map<NavigationGroup, Group>();
  const aliases = new Map<Page, DynamicPage>();
  const visible = permissions["extension.read"] ? items : [];
  const installations = new Map(visible.map(item => [item.id, item]));
  const replacements = new Set(types.filter(type => type.pageKey).map(type => `/extensions/${type.installationId}/${type.pageKey}`));
  function registerGroups(definitions: Group[] = []) {
    for (const definition of definitions) custom.set(`custom:${definition.key}`, definition);
  }
  for (const item of visible) {
    registerGroups(item.groups);
    for (const page of item.pages) {
      const view = `/extensions/${item.id}/${page.key}` as const;
      if (page.resourceType || replacements.has(view)) continue;
      dynamic.set(view, { view, key: item.key + "." + page.key, label: page.title, icon: page.icon ?? "ApiOutlined",
        group: groupKey(page.group === undefined ? "extensions" : page.group), order: page.order });
    }
  }
  for (const resource of permissions["extensionResource.read"] ? types : []) {
    const path = `/extension-resources/${resource.type}` as const;
    let view: DynamicPage | undefined;
    const item = installations.get(resource.installationId);
    // During a restart the two responses can arrive in either order. Never mix them.
    if (item && item.generation !== resource.generation) continue;
    const bound = item?.pages.find(page => page.resourceType === resource.type);
    if (bound?.key !== resource.pageKey) continue;
    if (bound) {
      view = `/extensions/${resource.installationId}/${bound.key}`;
      aliases.set(view, path);
    }
    registerGroups(resource.groups);
    dynamic.set(path, { view, resource, key: resource.type, label: resource.title, icon: resource.icon ?? "ReadOutlined",
      group: groupKey(resource.group === undefined ? "resources" : resource.group), order: resource.order });
  }
  return { dynamic, custom, aliases };
}

/** Resolve router families independently of the current permission-filtered menu. */
export function basePage(page: Page): BasePage {
  if (page.startsWith("/extensions/")) return "/extensions";
  if (page.startsWith("/extension-resources/")) return "/extension-resources";
  return page as BasePage;
}

/** Return display metadata only from the built-ins or the current catalog. */
export function pageInfo(page: Page, access: ConsoleAccess) {
  return access.dynamic?.get(page) ?? entries[basePage(page)];
}

/** A custom group uses a separate key namespace for stored preferences. */
export function groupInfo(key: NavigationGroup, access: ConsoleAccess) {
  return access.custom?.get(key) ?? groups[key as keyof typeof groups];
}

/** Returns whether the current account can manage the selected organization's context. */
export function canManage(access: ConsoleAccess) {
  return navigationGroups(access).length > 0;
}

/** Keeps area selection derived from the actual route, including back/forward navigation. */
export function pageMode(page: Page): ConsoleMode {
  return page === "/workbench" || page === "/model-usage" ? "work" : "manage";
}

/** Group placement cannot change the permission scope of a page. */
export function pageScope(page: Page, access: ConsoleAccess): "platform" | "organization" | "personal" {
  if (page === "/model-usage") return "personal";
  if (page === "/workbench" || page === "/" || page === "/members" ||
    page === "/organizations" && access.permissions["organization.read"] !== "all") return "organization";
  return "platform";
}

/** Resolve deep links and old collection URLs only after the relevant catalogs have settled. */
export function resolveConsolePage(page: Page, access: ConsoleAccess): Page {
  const base = basePage(page);
  const { actions } = entries[base];
  if (actions.length && !actions.some(key => !!access.permissions[key])) return "/workbench";
  if (page === "/" && access.permissions["workspace.read"] === "self") return "/workbench";
  if (page === "/enterprise-directories" && !access.hasDirectory) return "/workbench";
  if (page === "/extension-resources") {
    const types = [...access.dynamic ?? []].filter(([, entry]) => entry.resource);
    return types.length === 1 ? types[0][0] : page;
  }
  if (page === base) return page;
  const target = access.aliases?.get(page) ?? page;
  return access.dynamic?.has(target) ? target : "/workbench";
}

type Sortable = { key: string; order?: number; builtIn: boolean };

function compare(a: Sortable, b: Sortable) {
  if (a.order !== b.order) return (a.order ?? Infinity) - (b.order ?? Infinity);
  if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
  // Compare package keys first: the dot in "acme.z" would otherwise sort after "acme-tools.a".
  const [ownerA, keyA = ""] = a.key.split(".");
  const [ownerB, keyB = ""] = b.key.split(".");
  if (ownerA !== ownerB) return ownerA < ownerB ? -1 : 1;
  return keyA === keyB ? 0 : keyA < keyB ? -1 : 1;
}

/** Empty groups are never created. The fixed runtime section always follows business resources. */
export function navigationGroups(access: ConsoleAccess) {
  type Row = Sortable & { page: Page };
  const top: (Sortable & { id: NavigationGroup | Page; rows: Row[] })[] = [];
  const grouped = new Map<NavigationGroup, Row[]>();
  function add(row: Row, group: NavigationGroup | null) {
    if (group === null) {
      top.push({ ...row, id: row.page, rows: [row] });
      return;
    }
    const definition = groupInfo(group, access);
    if (!definition) return;
    if (!grouped.has(group)) {
      const rows: Row[] = [];
      grouped.set(group, rows);
      top.push({ ...definition, builtIn: Object.hasOwn(groups, group), id: group, rows });
    }
    grouped.get(group)!.push(row);
  }
  for (const page of paths) {
    const entry = entries[page];
    if (!("order" in entry) || resolveConsolePage(page, access) !== page) continue;
    if (page === "/knowledge" && access.knowledgeEnabled === false) continue;
    add({ page, key: page, order: entry.order, builtIn: true }, entry.group);
  }
  for (const [page, entry] of access.dynamic ?? []) {
    add({ page, key: entry.key, order: entry.order, builtIn: false }, entry.group);
  }
  const runtime = (row: Row) => Number(row.page === "/runtime" || row.page === "/sandbox-resources");
  return top.sort(compare).map(({ id, rows }) => ({
    key: id, pages: rows.sort((a, b) => runtime(a) - runtime(b) || compare(a, b)).map(row => row.page),
  }));
}

/** Keep storage and router recognition limited to host-defined internal URLs. */
export function isPage(value: unknown): value is Page {
  return typeof value === "string" && (Object.hasOwn(entries, value) ||
    /^\/extensions\/[a-zA-Z0-9_-]+\/[a-z][a-z0-9-]{0,63}$/.test(value) ||
    /^\/extension-resources\/[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(value));
}

function isGroup(value: unknown): value is NavigationGroup {
  return typeof value === "string" && (Object.hasOwn(groups, value) || /^custom:[a-z][a-z0-9-]{0,63}$/.test(value));
}

/** Reads untrusted browser preferences with safe defaults and a strict whitelist of destinations. */
export function restoreNavigationPreferences(raw: string | null): NavigationPreferences {
  const defaults: NavigationPreferences = { workPage: "/workbench", managementPage: "/models",
    openGroups: ["organization", "resources", "extensions"], sidebarHidden: false };
  try {
    const data: unknown = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== "object" || Array.isArray(data)) return defaults;
    const value = data as Record<string, unknown>;
    return {
      workPage: isPage(value.workPage) && pageMode(value.workPage) === "work" ? value.workPage as WorkPage : defaults.workPage,
      managementPage: isPage(value.managementPage) && pageMode(value.managementPage) === "manage" ? value.managementPage as ManagementPage : defaults.managementPage,
      openGroups: Array.isArray(value.openGroups) ? [...new Set(value.openGroups.filter(isGroup))] : defaults.openGroups,
      sidebarHidden: value.sidebarHidden === true,
      organizationId: typeof value.organizationId === "string" && value.organizationId.trim() ? value.organizationId : undefined,
      lastPage: isPage(value.lastPage) ? value.lastPage : undefined,
    };
  } catch { return defaults; }
}

/** Restores the other area's last allowed page after permission changes. */
export function modeDestination(mode: ConsoleMode, preferences: NavigationPreferences, access: ConsoleAccess): Page {
  if (mode === "work") return preferences.workPage;
  const destination = resolveConsolePage(preferences.managementPage, access);
  return destination !== "/workbench" ? destination : resolveConsolePage("/members", access) === "/members" ? "/members" : navigationGroups(access)[0]?.pages[0] ?? "/workbench";
}

/** Records only a reached page; a cancelled navigation must never update its destination. */
export function rememberConsolePage(preferences: NavigationPreferences, page: Page, access: ConsoleAccess = { permissions: {} }): NavigationPreferences {
  if (pageMode(page) === "work") return { ...preferences, workPage: page as WorkPage, lastPage: page };
  const group = pageInfo(page, access).group;
  return { ...preferences, managementPage: page as ManagementPage, lastPage: page,
    openGroups: group && group !== "work" && (preferences.managementPage !== page || page !== basePage(page)) && !preferences.openGroups.includes(group)
      ? [...preferences.openGroups, group] : preferences.openGroups };
}

/** Loads preferences under an account-specific key, tolerating disabled browser storage. */
export function readNavigationPreferences(storage: Pick<Storage, "getItem">, userId: string): NavigationPreferences {
  try { return restoreNavigationPreferences(storage.getItem(`mothership-navigation:${userId}`)); }
  catch { return restoreNavigationPreferences(null); }
}

/** Persists UI preferences only; their stored routes never grant access. */
export function saveNavigationPreferences(storage: Pick<Storage, "setItem">, userId: string, preferences: NavigationPreferences) {
  try { storage.setItem(`mothership-navigation:${userId}`, JSON.stringify(preferences)); }
  catch { /* Navigation remains usable when storage is blocked or full. */ }
}
