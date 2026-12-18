import { expect, test } from "bun:test";
import type { CatalogItem } from "@mothership/console-extensions/contracts";
import type { ResourceType } from "@mothership/extension-resources/contracts";
import { canManage, contributions, modeDestination, navigationGroups, pageMode, pageScope, rememberConsolePage,
  resolveConsolePage, restoreNavigationPreferences, type ConsoleAccess } from "../console-navigation";

const read = { "extension.read": "all" } as const;
const resources = { "extensionResource.read": "all" } as const;
const manage = { "extension.manage": "all" } as const;
const group = { key: "metrics", title: "观测", order: 300 };
const item: CatalogItem = { id: "install", key: "acme", digest: "sha", generation: "one", operations: [], slots: [],
  pages: [{ key: "settings", title: "配置", requires: [] }] };
const type: ResourceType = { installationId: item.id, generation: item.generation, type: "acme.report", key: "report",
  title: "报表", protocol: 1, fields: {}, inputs: {}, tool: "read", description: "查询" };
const standard = "/extensions/install/settings";
const report = "/extension-resources/acme.report";
const pages = (access: ConsoleAccess) => navigationGroups(access).flatMap(g => g.pages);

test("extension admin, third-party pages and enterprise resources have independent capabilities", () => {
  const view = { permissions: read, ...contributions(read, [item], [type]) };
  expect(pages(view)).toEqual([standard]);
  expect(resolveConsolePage("/console-extensions", view)).toBe("/workbench");
  expect(resolveConsolePage("/extension-resources", view)).toBe("/workbench");
  expect(resolveConsolePage(report, view)).toBe("/workbench");
  const admin = { permissions: manage };
  expect(navigationGroups(admin)).toEqual([{ key: "extensions", pages: ["/console-extensions"] }]);
  expect(resolveConsolePage("/extensions", admin)).toBe("/workbench");
  expect(resolveConsolePage("/enterprise-directories", admin)).toBe("/workbench");
  expect(pages({ ...admin, hasDirectory: true })).toEqual(["/enterprise-directories", "/console-extensions"]);
  expect(pageScope("/enterprise-directories", admin)).toBe("platform");
  expect(pages({ ...view, hasDirectory: true })).not.toContain("/enterprise-directories");
  const reader = { permissions: resources, ...contributions(resources, [item], [type]) };
  expect(pages(reader)).toEqual([report]);
  expect(resolveConsolePage("/extension-resources", reader)).toBe(report);
  expect(resolveConsolePage(standard, reader)).toBe("/workbench");
  expect(resolveConsolePage("/extension-resources", { permissions: resources })).toBe("/extension-resources");
  const multiple = { permissions: resources, ...contributions(resources, [], [type, { ...type, key: "other", type: "acme.other" }]) };
  expect(resolveConsolePage("/extension-resources", multiple)).toBe("/extension-resources");
  expect(pages(multiple)).not.toContain("/extension-resources");
});

test("replacement pages require both grants and the same active registration, with no default-page bypass", () => {
  const permissions = { ...read, ...resources };
  const custom = { ...type, pageKey: "settings" };
  const bound = { ...item, pages: [{ ...item.pages[0], resourceType: type.type }] };
  const access = { permissions, ...contributions(permissions, [bound], [custom]) };
  expect(pages(access)).toEqual([report]);
  expect(resolveConsolePage(standard, access)).toBe(report);
  expect(access.dynamic.get(report)?.label).toBe("报表");
  for (const denied of [
    contributions(read, [bound], []), contributions(resources, [bound], [custom]),
    contributions(permissions, [], [custom]), contributions(permissions, [bound], [{ ...custom, generation: "two" }]),
    contributions(permissions, [bound], [{ ...custom, installationId: "other" }]),
  ]) {
    expect(pages({ permissions, ...denied })).toEqual([]);
    expect(resolveConsolePage(report, { permissions, ...denied })).toBe("/workbench");
    expect(resolveConsolePage(standard, { permissions, ...denied })).toBe("/workbench");
  }
});

test("top-level entries and custom groups sort independently of installation order and collapse when empty", () => {
  const permissions = { ...read, ...resources, ...manage, "user.read": "all", "pool.read": "all", "model.read": "all" } as const;
  const first = { ...item, groups: [group], pages: [
    { ...item.pages[0], group: "metrics" },
    { key: "audit", title: "日志", requires: [], group: null, order: 300 },
    { key: "late", title: "日志", requires: [], group: "resources", order: 10 },
  ] };
  const second = { ...item, groups: [group], key: "beta", id: "a", pages: [{ ...item.pages[0], group: "metrics" }] };
  const custom = { ...type, group: "metrics", groups: [group] };
  const access = { permissions, ...contributions(permissions, [second, first], [custom]) };
  expect(pages(access)).toEqual(["/users", "/models", "/extensions/install/late", "/runtime", "/sandbox-resources",
    "/extensions/install/audit", report, standard, "/extensions/a/settings", "/console-extensions"]);
  expect(navigationGroups({ permissions, ...contributions(permissions, [first, second], [custom]) })).toEqual(navigationGroups(access));
  expect(navigationGroups({ permissions, ...contributions(permissions, [second], []) }).some(g => g.pages.includes("/extensions/a/settings"))).toBe(true);
  expect(navigationGroups({ permissions: read, ...contributions(read, [{ ...second, pages: [] }], []) })).toEqual([]);
  expect(pageScope(standard, access)).toBe("platform");
  expect(pages({ permissions: resources, ...contributions(resources, [], [{ ...type, group: null }]) })).toEqual([report]);
});

test("资源与页面共享分组时保留译名，仅能访问资源时也使用所属安装的译文", () => {
  const locales = { "zh-CN": { "groups.metrics": "监控指标" }, "en-US": { "groups.metrics": "监控指标" } };
  const resource = { ...type, group: group.key, groups: [group] };
  for (const groups of [[group], []]) {
    const view = contributions({ ...read, ...resources }, [{ ...item, locales, groups }], [resource]);
    expect(view.custom.get("custom:metrics")?.title).toBe("监控指标");
  }
  const only = contributions(resources, [], [{ ...resource, groups: [{ ...group, locales }] }]);
  expect(only.custom.get("custom:metrics")?.title).toBe("监控指标");
});

test("custom group preferences and last page round trip only as allowed internal destinations", () => {
  const custom = { ...type, group: "metrics", groups: [group] };
  const access = { permissions: resources, ...contributions(resources, [], [custom]) };
  const reached = rememberConsolePage(restoreNavigationPreferences('{"openGroups":[]}'), report, access);
  const restored = restoreNavigationPreferences(JSON.stringify(reached));
  expect(restored.openGroups).toEqual(["custom:metrics"]);
  expect(restored.lastPage).toBe(report);
  expect(modeDestination("manage", restored, access)).toBe(report);
  expect(modeDestination("manage", restored, { permissions: resources })).toBe("/workbench");
  for (const lastPage of ["/extensions/../x", "/extensions/test/x?url=external", "/extension-resources/../users", "//untrusted"]) {
    expect(restoreNavigationPreferences(JSON.stringify({ lastPage })).lastPage).toBeUndefined();
  }
});

test("ties use the package key before the entry key, including package prefixes and the runtime tail", () => {
  const permissions = { ...read, ...resources, "model.read": "all", "pool.read": "all" } as const;
  const shared = { ...item.pages[0], group: "resources", order: 10 };
  const prefix = { ...item, pages: [{ ...shared, key: "z" }] };
  const sibling = { ...item, id: "second", key: "acme-tools", pages: [{ ...shared, key: "a" }] };
  const access = { permissions, ...contributions(permissions, [sibling, prefix], [type]) };
  expect(pages(access)).toEqual(["/models", "/extensions/install/z", "/extensions/second/a", report, "/runtime", "/sandbox-resources"]);
});

test("a stale catalog must not reintroduce a generic page or expose replacement code", () => {
  const permissions = { ...read, ...resources };
  const marked = { ...item, pages: [{ ...item.pages[0], resourceType: type.type }] };
  const missingBinding = { permissions, ...contributions(permissions, [marked], [type]) };
  expect(pages(missingBinding)).toEqual([]);
  const oldResource = { ...type, generation: "older" };
  const differentBoot = { permissions, ...contributions(permissions, [marked], [oldResource]) };
  expect(pages(differentBoot)).toEqual([]);
  expect(resolveConsolePage(report, differentBoot)).toBe("/workbench");
  expect(resolveConsolePage(standard, differentBoot)).toBe("/workbench");
});

test("登录工作页按序与内置项混排，恢复书签时重新核对区域和权限", () => {
  const work: CatalogItem = { ...item, groups: [group], pages: [
    { ...item.pages[0], area: "work", access: "authenticated", order: 15 },
    { key: "team", title: "报表", area: "work", access: "organization", requires: [], group: "metrics" },
  ] };
  const team = "/extensions/install/team";
  const access = { permissions: {}, ...contributions({}, [work], []) };
  expect(navigationGroups(access, "work").flatMap(g => g.pages)).toEqual(["/workbench", standard, "/model-usage", team]);
  expect(canManage(access)).toBe(false);
  expect(pageScope(standard, access)).toBe("personal");
  expect(pageScope(team, access)).toBe("organization");
  expect(pageMode(team, access)).toBe("work");
  const saved = rememberConsolePage(restoreNavigationPreferences(null), team, access);
  expect(saved.openGroups).toContain("work:metrics");
  expect(modeDestination("work", restoreNavigationPreferences(JSON.stringify(saved)), access)).toBe(team);
  expect(modeDestination("work", saved, { permissions: {} })).toBe("/workbench");
  const moved = { permissions: read, ...contributions(read, [item], []) };
  expect(modeDestination("work", { ...saved, workPage: standard }, moved)).toBe("/workbench");
  expect(modeDestination("manage", { ...saved, managementPage: standard }, access)).toBe("/workbench");
});
