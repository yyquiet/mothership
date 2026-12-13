import type { Permissions } from "@mothership/ui";
import { entries } from "./business-navigation";

/** Only the built-in route and the dynamic landing route are persisted as preferences. */
export type Page = keyof typeof entries;
const paths = Object.keys(entries) as Page[];
export const pageLabels = Object.fromEntries(paths.map(p => [p, entries[p].label])) as Record<Page, string>;
export const pageDescriptions = Object.fromEntries(paths.map(p => [p, entries[p].description])) as Record<Page, string>;

export type ConsoleMode = "work" | "manage";
export type NavigationGroup = "organization" | "resources";
type WorkPage = "/workbench" | "/model-usage";
type ManagementPage = Exclude<Page, WorkPage>;
export type ConsoleAccess = { permissions: Permissions; knowledgeEnabled?: boolean; hasExtensions?: boolean };
export type NavigationPreferences = {
  workPage: WorkPage;
  managementPage: ManagementPage;
  openGroups: NavigationGroup[];
  sidebarHidden: boolean;
  organizationId?: string;
  lastPage?: Page;
};

const organizationPages = paths.filter(p => entries[p].group === "organization");
const resourcePages = paths.filter(p => entries[p].group === "resources");

/** Returns whether the current account can manage the selected organization's context. */
export function canManage(access: ConsoleAccess) {
  return navigationGroups(access).length > 0;
}

/** Keeps area selection derived from the actual route, including back/forward navigation. */
export function pageMode(page: Page): ConsoleMode {
  return page === "/workbench" || page === "/model-usage" ? "work" : "manage";
}

/** Distinguishes platform-wide organization management from an organization administrator's own view. */
export function pageScope(page: Page, access: ConsoleAccess): "platform" | "organization" | "personal" {
  if (page === "/model-usage") return "personal";
  if (page === "/users" || resourcePages.includes(page as ManagementPage) || page === "/organizations" && access.permissions["organization.read"] === "all") return "platform";
  return "organization";
}

/** Resolves denied management deep links without trusting a saved area or client preference. */
export function resolveConsolePage(page: Page, access: ConsoleAccess): Page {
  const { actions } = entries[page];
  if (page === "/" && access.permissions["workspace.read"] === "self") return "/workbench";
  return !actions.length || actions.some(key => !!access.permissions[key]) ? page : "/workbench";
}

/** Describes only permitted management navigation; single pages remain direct entries. */
export function navigationGroups(access: ConsoleAccess): { key: "users" | NavigationGroup; pages: Page[] }[] {
  const permitted = (page: Page) => resolveConsolePage(page, access) === page;
  const groups = [
    { key: "users" as const, pages: (["/users"] as const).filter(permitted) },
    { key: "organization" as const, pages: organizationPages.filter(permitted) },
    { key: "resources" as const, pages: resourcePages.filter(page => permitted(page) && (page !== "/knowledge" || access.knowledgeEnabled !== false) &&
      (page !== "/extensions" || access.hasExtensions !== false)) },
  ];
  return groups.filter(group => group.pages.length > 0);
}

function isPage(value: unknown): value is Page {
  return typeof value === "string" && Object.hasOwn(pageLabels, value);
}

/** Reads untrusted browser preferences with safe defaults and a strict whitelist of destinations. */
export function restoreNavigationPreferences(raw: string | null): NavigationPreferences {
  const defaults: NavigationPreferences = { workPage: "/workbench", managementPage: "/models",
    openGroups: ["organization", "resources"], sidebarHidden: false };
  try {
    const data: unknown = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== "object" || Array.isArray(data)) return defaults;
    const value = data as Record<string, unknown>;
    return {
      workPage: isPage(value.workPage) && pageMode(value.workPage) === "work" ? value.workPage as WorkPage : defaults.workPage,
      managementPage: isPage(value.managementPage) && pageMode(value.managementPage) === "manage" ? value.managementPage as ManagementPage : defaults.managementPage,
      openGroups: Array.isArray(value.openGroups) ? [...new Set(value.openGroups.filter((key): key is NavigationGroup => key === "organization" || key === "resources"))] : defaults.openGroups,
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
export function rememberConsolePage(preferences: NavigationPreferences, page: Page): NavigationPreferences {
  if (pageMode(page) === "work") return { ...preferences, workPage: page as WorkPage, lastPage: page };
  const group: NavigationGroup | undefined = organizationPages.includes(page as ManagementPage) ? "organization"
    : resourcePages.includes(page as ManagementPage) ? "resources" : undefined;
  return { ...preferences, managementPage: page as ManagementPage, lastPage: page,
    openGroups: group && preferences.managementPage !== page && !preferences.openGroups.includes(group)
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
