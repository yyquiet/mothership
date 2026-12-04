import { describe, expect, test } from "bun:test";
import { canManage, modeDestination, navigationGroups, pageMode, pageScope, readNavigationPreferences,
  rememberConsolePage, resolveConsolePage, restoreNavigationPreferences, saveNavigationPreferences } from "../console-navigation";

const system = { platformAdmin: true };
const administrator = { platformAdmin: false, organizationRole: "admin" as const };
const member = { platformAdmin: false, organizationRole: "member" as const };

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
