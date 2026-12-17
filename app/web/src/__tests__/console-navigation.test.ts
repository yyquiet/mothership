import { describe, expect, test } from "bun:test";
import { canManage, modeDestination, navigationGroups, pageMode, pageScope, readNavigationPreferences,
  rememberConsolePage, resolveConsolePage, restoreNavigationPreferences, saveNavigationPreferences } from "../console-navigation";

const system = { permissions: { "user.read": "all", "organization.read": "all", "member.read": "all", "pool.read": "all",
  "knowledge.read": "all", "model.read": "all", "mcp.read": "all", "plugin.read": "all" } } as const;
const administrator = { permissions: { "organization.read": "organization", "member.read": "organization", "workspace.read": "organization" } } as const;
const member = { permissions: { "workspace.read": "self" } } as const;

test("a read-only organization role sees only the allowed lists, even after switching accounts", () => {
  const reader = { permissions: { "member.read": "organization" } } as const;
  const saved = rememberConsolePage(restoreNavigationPreferences(null), "/models");
  expect(navigationGroups(reader)).toEqual([{ key: "organization", pages: ["/members"] }]);
  expect(modeDestination("manage", saved, reader)).toBe("/members");
  expect(resolveConsolePage("/members", member)).toBe("/workbench");
  expect(resolveConsolePage("/members", reader)).toBe("/members");
  expect(resolveConsolePage("/", member)).toBe("/workbench");
  expect(navigationGroups({ permissions: {} })).toEqual([]);
});

test("platform resource read does not grant unrelated lists or honor a stale admin flag", () => {
  const reader = { platformAdmin: true, permissions: { "skill.read": "all" } } as const;
  expect(navigationGroups(reader)).toEqual([{ key: "resources", pages: ["/skills"] }]);
  expect(resolveConsolePage("/users", reader)).toBe("/workbench");
  expect(modeDestination("manage", restoreNavigationPreferences(null), reader)).toBe("/skills");
});

test("optional knowledge is platform scoped and absent from navigation when not deployed", () => {
  expect(pageScope("/knowledge", system)).toBe("platform");
  expect(resolveConsolePage("/knowledge", member)).toBe("/workbench");
  expect(resolveConsolePage("/knowledge", administrator)).toBe("/workbench");
  expect(navigationGroups({ ...system, knowledgeEnabled: true }).flatMap(g => g.pages)).toContain("/knowledge");
  expect(navigationGroups({ ...system, knowledgeEnabled: false }).flatMap(g => g.pages)).not.toContain("/knowledge");
});

test("account switching restores the last reached page and ignores untrusted destinations", () => {
  const reached = rememberConsolePage(restoreNavigationPreferences(null), "/skills");
  expect(restoreNavigationPreferences(JSON.stringify(reached)).lastPage).toBe("/skills");
  expect(restoreNavigationPreferences('{"lastPage":"https://untrusted.example"}').lastPage).toBeUndefined();
});

describe("console navigation permissions", () => {
  test("a member cannot reopen a remembered or deep-linked management page", () => {
    const preferences = restoreNavigationPreferences(JSON.stringify({ managementPage: "/models" }));
    expect(canManage(member)).toBe(false);
    expect(resolveConsolePage("/models", member)).toBe("/workbench");
    expect(resolveConsolePage("/members", member)).toBe("/workbench");
    expect(modeDestination("manage", preferences, member)).toBe("/workbench");
    expect(navigationGroups(member)).toEqual([]);
  });

  test("an organization admin recovers an allowed management page after losing platform access", () => {
    const preferences = restoreNavigationPreferences(JSON.stringify({ managementPage: "/models" }));
    expect(modeDestination("manage", preferences, administrator)).toBe("/members");
    expect(resolveConsolePage("/models", administrator)).toBe("/workbench");
    expect(navigationGroups(administrator).flatMap(group => group.pages)).toEqual(["/organizations", "/members", "/"]);
  });

  test("system administration remains available without an organization", () => {
    expect(canManage(system)).toBe(true);
    expect(resolveConsolePage("/models", system)).toBe("/models");
    expect(navigationGroups(system).flatMap(group => group.pages)).toContain("/runtime");
    expect(navigationGroups(system).flatMap(group => group.pages)).toContain("/sandbox-resources");
  });

  test("organization and personal contexts remain separate from global resources", () => {
    expect(pageMode("/workbench")).toBe("work");
    expect(pageMode("/")).toBe("manage");
    expect(pageScope("/organizations", system)).toBe("platform");
    expect(pageScope("/organizations", administrator)).toBe("organization");
    expect(pageScope("/workbench", member)).toBe("organization");
    expect(pageScope("/model-usage", member)).toBe("personal");
    expect(pageScope("/skills", system)).toBe("platform");
  });
});

describe("navigation preferences", () => {
  test("switching areas restores their separate recent pages", () => {
    let preferences = restoreNavigationPreferences(null);
    preferences = rememberConsolePage(preferences, "/mcp");
    preferences = rememberConsolePage(preferences, "/model-usage");
    expect(modeDestination("manage", preferences, system)).toBe("/mcp");
    expect(modeDestination("work", preferences, system)).toBe("/model-usage");
  });

  test("a manually collapsed current group stays collapsed on refresh or area return", () => {
    const preferences = restoreNavigationPreferences(JSON.stringify({ managementPage: "/models", openGroups: [] }));
    expect(rememberConsolePage(preferences, "/models").openGroups).toEqual([]);
  });

  test("entering a different deep-linked page reveals its containing group", () => {
    const preferences = restoreNavigationPreferences(JSON.stringify({ managementPage: "/models", openGroups: [] }));
    const updated = rememberConsolePage(preferences, "/members");
    expect(updated.openGroups).toEqual(["organization"]);
    expect(updated.managementPage).toBe("/members");
  });

  test("corrupt or wrong-area stored pages cannot become destinations", () => {
    const preferences = restoreNavigationPreferences(JSON.stringify({ workPage: "/users", managementPage: "https://example.com", openGroups: ["resources", "unknown"], sidebarHidden: "false", organizationId: 7 }));
    expect(modeDestination("work", preferences, system)).toBe("/workbench");
    expect(modeDestination("manage", preferences, system)).toBe("/models");
    expect(preferences.openGroups).toEqual(["resources"]);
    expect(preferences.sidebarHidden).toBe(false);
    expect(preferences.organizationId).toBeUndefined();
    expect(restoreNavigationPreferences("{broken")).toEqual(restoreNavigationPreferences(null));
    expect(restoreNavigationPreferences("null")).toEqual(restoreNavigationPreferences(null));
  });

  test("preferences are isolated by account", () => {
    const storage = new Map<string, string>();
    const port = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } };
    const preferences = rememberConsolePage(restoreNavigationPreferences(null), "/agents");
    saveNavigationPreferences(port, "alice", { ...preferences, sidebarHidden: true });
    expect(readNavigationPreferences(port, "alice").managementPage).toBe("/agents");
    expect(readNavigationPreferences(port, "alice").sidebarHidden).toBe(true);
    expect(readNavigationPreferences(port, "bob").sidebarHidden).toBe(false);
    expect(readNavigationPreferences(port, "bob").managementPage).toBe("/models");
  });

  test("blocked browser storage does not break navigation", () => {
    const port = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("quota"); } };
    const preferences = readNavigationPreferences(port, "alice");
    expect(modeDestination("work", preferences, member)).toBe("/workbench");
    expect(() => saveNavigationPreferences(port, "alice", preferences)).not.toThrow();
  });
});

test("the plugin center is a platform resource available without a selected organization", () => {
  expect(pageScope("/plugins", system)).toBe("platform");
  expect(resolveConsolePage("/plugins", system)).toBe("/plugins");
  expect(navigationGroups(system).find(group => group.key === "resources")?.pages).toContain("/plugins");
});

test("members and organization administrators cannot enter or remember the plugin center", () => {
  const preferences = restoreNavigationPreferences('{"managementPage":"/plugins","lastPage":"/plugins"}');
  expect(preferences.lastPage).toBe("/plugins");
  for (const access of [member, administrator]) {
    expect(resolveConsolePage("/plugins", access)).toBe("/workbench");
    expect(navigationGroups(access).flatMap(group => group.pages)).not.toContain("/plugins");
  }
  expect(modeDestination("manage", preferences, member)).toBe("/workbench");
  expect(modeDestination("manage", preferences, administrator)).toBe("/members");
});

test("调度中心要求单独的读取权限和部署开关，不能通过旧书签绕过", () => {
  const reader = { permissions: { "scheduler.read": "all" } } as const;
  expect(navigationGroups({ ...reader, schedulerEnabled: true })).toEqual([{ key: "system", pages: ["/scheduler"] }]);
  expect(resolveConsolePage("/scheduler", { ...reader, schedulerEnabled: false })).toBe("/workbench");
  expect(resolveConsolePage("/scheduler", { ...administrator, schedulerEnabled: true })).toBe("/workbench");
});
