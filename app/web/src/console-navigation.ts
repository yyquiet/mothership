import { currentLanguage, translate } from "@mothership/ui/i18n";
import { extensionText, type CatalogItem } from "@mothership/console-extensions/contracts";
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
  organization: { key: "organization", get title() { return translate("common.organizationAndAccess"); }, icon: "ApartmentOutlined", order: 100 },
  resources: { key: "resources", get title() { return translate("common.resources"); }, icon: "FolderOutlined", order: 200 },
  system: { key: "system", get title() { return translate("console.system"); }, icon: "SettingOutlined", order: 300 },
  extensions: { key: "extensions", get title() { return translate("common.consoleExtensions"); }, icon: "AppstoreOutlined", order: 400 },
};
/** Prefixing external group keys keeps legacy preferences unambiguous. */
export type NavigationGroup = keyof typeof groups | `custom:${string}` | `work:${string}`;
type Group = { key: string; title: string; icon?: string; order?: number };
type Contribution = { key: string; label: string; icon: string; order?: number; group: NavigationGroup | null;
  area: ConsoleMode; scope: "platform" | "organization" | "personal"; resource?: ResourceType; view?: DynamicPage };
/** Capabilities and catalog snapshots must belong to the same account and organization. */
export type ConsoleAccess = { permissions: Permissions; knowledgeEnabled?: boolean; schedulerEnabled?: boolean; hasDirectory?: boolean;
  dynamic?: Map<Page, Contribution>; custom?: Map<NavigationGroup, Group>; aliases?: Map<Page, DynamicPage> };
/** Layout and navigation choices are scoped to the authenticated account. */
export type NavigationPreferences = {
  workPage: Page;
  managementPage: Page;
  openGroups: NavigationGroup[];
  sidebarHidden: boolean;
  organizationId?: string;
  lastPage?: Page;
};

function groupKey(key: string | null, area: ConsoleMode = "manage"): NavigationGroup | null {
  if (key === null) return null;
  if (area === "work") return `work:${key}`;
  // system 不是公开挂载点；同名历史扩展分组仍按自定义组处理。
  return key !== "system" && Object.hasOwn(groups, key) ? key as keyof typeof groups : `custom:${key}`;
}

/** Join only active, permission-filtered declarations. A replacement must match both catalogs. */
export function contributions(permissions: Permissions, items: CatalogItem[], types: ResourceType[]) {
  const dynamic = new Map<Page, Contribution>();
  const custom = new Map<NavigationGroup, Group>();
  const aliases = new Map<Page, DynamicPage>();
  const installations = new Map(items.map(item => [item.id, item]));
  const replacements = new Set(types.filter(type => type.pageKey).map(type => `/extensions/${type.installationId}/${type.pageKey}`));
  for (const item of items) {
    for (const group of item.groups ?? []) {
      const localized = { ...group, title: extensionText(item.locales, currentLanguage(), "groups." + group.key, group.title) };
      custom.set(`custom:${group.key}`, localized);
      custom.set(`work:${group.key}`, localized);
    }
    for (const page of item.pages) {
      const view = `/extensions/${item.id}/${page.key}` as const;
      if (page.resourceType || replacements.has(view)) continue;
      const access = page.access ?? "platform";
      if (access === "platform" && !permissions["extension.read"]) continue;
      const area = page.area ?? "manage";
      const group = page.group === undefined && area === "manage" ? "extensions" : page.group ?? null;
      dynamic.set(view, { view, key: item.key + "." + page.key, label: extensionText(item.locales, currentLanguage(), "pages." + page.key, page.title), icon: page.icon ?? "ApiOutlined",
        area, group: groupKey(group, area), order: page.order,
        scope: access === "authenticated" ? "personal" : access === "platform" ? "platform" : "organization" });
    }
  }
  for (const resource of permissions["extensionResource.read"] ? types : []) {
    const path = `/extension-resources/${resource.type}` as const;
    let view: DynamicPage | undefined;
    const item = installations.get(resource.installationId);
    // During a restart the two responses can arrive in either order. Never mix them.
    if (item && item.generation !== resource.generation) continue;
    const bound = item?.pages.find(page => page.resourceType === resource.type);
    if (bound?.key !== resource.pageKey || (bound && !permissions["extension.read"])) continue;
    if (bound) {
      view = `/extensions/${resource.installationId}/${bound.key}`;
      aliases.set(view, path);
    }
    for (const group of resource.groups ?? []) {
      const key = `custom:${group.key}` as const;
      if (!custom.has(key)) custom.set(key, { ...group,
        title: extensionText(item?.locales ?? group.locales, currentLanguage(), "groups." + group.key, group.title),
      });
    }
    dynamic.set(path, { view, resource, key: resource.type, label: resource.title, icon: resource.icon ?? "ReadOutlined",
      area: "manage", scope: "platform", group: groupKey(resource.group === undefined ? "resources" : resource.group), order: resource.order });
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
export function pageMode(page: Page, access?: ConsoleAccess): ConsoleMode {
  return access?.dynamic?.get(page)?.area ?? (page === "/workbench" || page === "/model-usage" ? "work" : "manage");
}

/** Group placement cannot change the permission scope of a page. */
export function pageScope(page: Page, access: ConsoleAccess): "platform" | "organization" | "personal" {
  if (page === "/model-usage") return "personal";
  if (page === "/workbench" || page === "/" || page === "/members" ||
    page === "/organizations" && access.permissions["organization.read"] !== "all") return "organization";
  return access.dynamic?.get(page)?.scope ?? "platform";
}

/** Resolve deep links and old collection URLs only after the relevant catalogs have settled. */
export function resolveConsolePage(page: Page, access: ConsoleAccess): Page {
  const base = basePage(page);
  // 集合入口仍受平台权限保护，独立页面以当前服务端目录为准。
  if (base === "/extensions" && page !== base && access.dynamic?.has(page)) return page;
  const { actions } = entries[base];
  if (actions.length && !actions.some(key => !!access.permissions[key])) return "/workbench";
  if (page === "/" && access.permissions["workspace.read"] === "self") return "/workbench";
  if (page === "/scheduler" && !access.schedulerEnabled) return "/workbench";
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
export function navigationGroups(access: ConsoleAccess, area: ConsoleMode = "manage") {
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
    if (pageMode(page) !== area) continue;
    if (entry.group === "work") {
      add({ page, key: page, order: entry.order, builtIn: true }, null);
      continue;
    }
    if (!("order" in entry) || resolveConsolePage(page, access) !== page) continue;
    if (page === "/knowledge" && access.knowledgeEnabled === false) continue;
    add({ page, key: page, order: entry.order, builtIn: true }, entry.group);
  }
  for (const [page, entry] of access.dynamic ?? []) {
    if (entry.area !== area) continue;
    add({ page, key: entry.key, order: entry.order, builtIn: false }, entry.group);
  }
  const runtime = (row: Row) => Number(row.page === "/runtime" || row.page === "/sandbox-resources");
  return top.sort(compare).map(({ id, rows }) => ({
    key: id, pages: rows.sort((a, b) => runtime(a) - runtime(b) || compare(a, b)).map(row => row.page),
  }));
}

export type NavigationSection = { key: string; title?: string; pages: Page[] };

/** Flat, titled sections shared by the sidebar and breadcrumb of the active area. */
export function groupedNavigationSections(access: ConsoleAccess, area: ConsoleMode = "manage") {
  const isStandalone = (group: { key: string }) => group.key.startsWith("/");
  const section = (group: { key: string; pages: Page[] }): NavigationSection => ({
    ...group, title: isStandalone(group) ? undefined : groupInfo(group.key as NavigationGroup, access)?.title,
  });

  if (area === "work") {
    const work = navigationGroups(access, "work");
    const isPersonal = (group: { key: string }) => group.key === "/workbench" || group.key === "/model-usage";
    const sections: NavigationSection[] = [
      { key: "personal", title: translate("console.personalSpace"), pages: work.filter(isPersonal).flatMap(group => group.pages) },
      ...work.filter(group => !isPersonal(group)).map(section),
    ];
    return sections.filter(group => group.pages.length > 0);
  }

  const management = navigationGroups(access);
  const organization = management.find(group => group.key === "organization");
  const users = management.find(group => group.key === "/users");
  const organizationPages = [...organization?.pages ?? []];
  if (users) organizationPages.splice(organizationPages[0] === "/organizations" ? 1 : 0, 0, ...users.pages);
  const resources = management.find(group => group.key === "resources");
  const isRuntime = (page: Page) => page === "/runtime" || page === "/sandbox-resources";
  const sections: NavigationSection[] = [
    { key: "resources", title: groupInfo("resources", access).title, pages: resources?.pages.filter(page => !isRuntime(page)) ?? [] },
    { key: "organization", title: groupInfo("organization", access).title, pages: organizationPages },
    { key: "runtime-resources", title: translate("console.runtimeResources"), pages: resources?.pages.filter(isRuntime) ?? [] },
    ...management.filter(group => group.key !== "organization" && group.key !== "/users" && group.key !== "resources").map(section),
  ];
  return sections.filter(group => group.pages.length > 0);
}

/** Keep storage and router recognition limited to host-defined internal URLs. */
export function isPage(value: unknown): value is Page {
  return typeof value === "string" && (Object.hasOwn(entries, value) ||
    /^\/extensions\/[a-zA-Z0-9_-]+\/[a-z][a-z0-9-]{0,63}$/.test(value) ||
    /^\/extension-resources\/[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(value));
}

function isGroup(value: unknown): value is NavigationGroup {
  return typeof value === "string" && (Object.hasOwn(groups, value) || /^(custom|work):[a-z][a-z0-9-]{0,63}$/.test(value));
}

/** Reads untrusted browser preferences with safe defaults and a strict whitelist of destinations. */
export function restoreNavigationPreferences(raw: string | null): NavigationPreferences {
  const defaults: NavigationPreferences = { workPage: "/workbench", managementPage: "/models",
    openGroups: ["organization", "resources", "system", "extensions"], sidebarHidden: false };
  try {
    const data: unknown = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== "object" || Array.isArray(data)) return defaults;
    const value = data as Record<string, unknown>;
    return {
      workPage: isPage(value.workPage) && (pageMode(value.workPage) === "work" || value.workPage.startsWith("/extensions/")) ? value.workPage : defaults.workPage,
      managementPage: isPage(value.managementPage) && pageMode(value.managementPage) === "manage" ? value.managementPage : defaults.managementPage,
      openGroups: Array.isArray(value.openGroups) ? [...new Set(value.openGroups.filter(isGroup))] : defaults.openGroups,
      sidebarHidden: value.sidebarHidden === true,
      organizationId: typeof value.organizationId === "string" && value.organizationId.trim() ? value.organizationId : undefined,
      lastPage: isPage(value.lastPage) ? value.lastPage : undefined,
    };
  } catch { return defaults; }
}

/** Restores the other area's last allowed page after permission changes. */
export function modeDestination(mode: ConsoleMode, preferences: NavigationPreferences, access: ConsoleAccess): Page {
  const destination = resolveConsolePage(mode === "work" ? preferences.workPage : preferences.managementPage, access);
  if (pageMode(destination, access) === mode) return destination;
  if (mode === "work") return "/workbench";
  return resolveConsolePage("/members", access) === "/members" ? "/members" : navigationGroups(access)[0]?.pages[0] ?? "/workbench";
}

/** Records only a reached page; a cancelled navigation must never update its destination. */
export function rememberConsolePage(preferences: NavigationPreferences, page: Page, access: ConsoleAccess = { permissions: {} }): NavigationPreferences {
  const field = pageMode(page, access) === "work" ? "workPage" : "managementPage";
  const group = pageInfo(page, access).group;
  return { ...preferences, [field]: page, lastPage: page,
    openGroups: group && group !== "work" && (preferences[field] !== page || page !== basePage(page)) && !preferences.openGroups.includes(group)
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
