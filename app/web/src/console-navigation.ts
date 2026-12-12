import type { Permissions } from "@mothership/ui";

export const pageLabels = {
  "/users": "用户管理", "/runtime": "工作台资源", "/sandbox-resources": "沙盒资源",
  "/": "成员工作台", "/organizations": "组织管理", "/members": "成员管理",
  "/models": "模型网关", "/knowledge": "知识库", "/skills": "Skill", "/mcp": "MCP", "/agents": "定制 Agent", "/plugins": "插件中心",
  "/workbench": "我的工作台", "/model-usage": "我的用量",
} as const;

export type Page = keyof typeof pageLabels;
export type ConsoleMode = "work" | "manage";
export type NavigationGroup = "organization" | "resources";
type WorkPage = "/workbench" | "/model-usage";
type ManagementPage = Exclude<Page, WorkPage>;
export type ConsoleAccess = { permissions: Permissions; knowledgeEnabled?: boolean };
export type NavigationPreferences = {
  workPage: WorkPage;
  managementPage: ManagementPage;
  openGroups: NavigationGroup[];
  sidebarHidden: boolean;
  organizationId?: string;
  lastPage?: Page;
};

export const pageDescriptions: Record<Page, string> = {
  "/runtime": "管理成员工作台的资源池、节点与实例。",
  "/sandbox-resources": "管理 Agent 执行工具所用的独立沙盒资源。",
  "/users": "了解每个账号，以及他们所属的组织。",
  "/": "为每位成员准备独立的 Agent 工作空间。", "/organizations": "管理团队组织与访问权限。",
  "/members": "查看当前组织的成员和访问权限。",
  "/models": "统一接入企业模型、配置个人额度与查看平台用量。",
  "/knowledge": "管理企业知识库、资料和组织访问；高级配置由独立知识服务提供。",
  "/skills": "沉淀团队知识，让经验成为可复用的能力。", "/mcp": "连接企业工具与服务。",
  "/agents": "组合指令、Skill 与 MCP，使用工作台当前模型运行专属助手。",
  "/plugins": "审核原生 DSH 插件，管理发布版本和使用授权。",
  "/workbench": "连接你的专属 Agent 工作空间。", "/model-usage": "查看你的企业模型额度与跨组织用量。",
};

const organizationPages: ManagementPage[] = ["/organizations", "/members", "/"];
const resourcePages: ManagementPage[] = ["/models", "/knowledge", "/skills", "/mcp", "/agents", "/plugins", "/runtime", "/sandbox-resources"];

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
  const p = access.permissions;
  switch (page) {
    case "/workbench": case "/model-usage": return page;
    case "/": return p["workspace.read"] && p["workspace.read"] !== "self" ? page : "/workbench";
    case "/members": return p["member.read"] || p["invitation.read"] || p["invitation.create"] ? page : "/workbench";
    case "/organizations": return p["organization.read"] ? page : "/workbench";
    case "/users": return p["user.read"] ? page : "/workbench";
    case "/runtime": case "/sandbox-resources": return p["pool.read"] ? page : "/workbench";
    case "/models": return p["model.read"] || p["budget.read"] || p["usage.read"] ? page : "/workbench";
    case "/knowledge": return p["knowledge.read"] ? page : "/workbench";
    case "/skills": return p["skill.read"] ? page : "/workbench";
    case "/agents": return p["agent.read"] ? page : "/workbench";
    case "/plugins": return p["plugin.read"] ? page : "/workbench";
    case "/mcp": return p["mcp.read"] ? page : "/workbench";
  }
}

/** Describes only permitted management navigation; single pages remain direct entries. */
export function navigationGroups(access: ConsoleAccess): { key: "users" | NavigationGroup; pages: Page[] }[] {
  const permitted = (page: Page) => resolveConsolePage(page, access) === page;
  const groups = [
    { key: "users" as const, pages: (["/users"] as const).filter(permitted) },
    { key: "organization" as const, pages: organizationPages.filter(permitted) },
    { key: "resources" as const, pages: resourcePages.filter(page => permitted(page) && (page !== "/knowledge" || access.knowledgeEnabled !== false)) },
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
