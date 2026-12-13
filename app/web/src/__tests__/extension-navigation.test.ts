import { expect, test } from "bun:test";
import { navigationGroups, resolveConsolePage } from "../console-navigation";

test("extension admin, third-party pages and enterprise resources have independent capabilities", () => {
  const view = { permissions: { "extension.read": "all" as const }, hasExtensions: false };
  expect(navigationGroups(view)).toEqual([]);
  expect(navigationGroups({ ...view, hasExtensions: true })[0].pages).toEqual(["/extensions"]);
  expect(resolveConsolePage("/console-extensions", view)).toBe("/workbench");
  expect(resolveConsolePage("/extension-resources", view)).toBe("/workbench");
  const admin = { permissions: { "extension.manage": "all" as const } };
  expect(navigationGroups(admin)[0].pages).toEqual(["/console-extensions"]);
  expect(resolveConsolePage("/extensions", admin)).toBe("/workbench");
});
