import { test, expect } from "bun:test";
import { compareRestart, intent, navigationChanges, restartTicket } from "../management";
import { extensionText, type Installation, type Summary } from "../../contracts";
import { pack, unpack } from "@mothership/console-sdk";

test("同名词条按扩展版本隔离，当前语言缺译时回退中文和声明", () => {
  const a = { "en-US": { title: "A" }, "zh-CN": { title: "甲" } };
  const b = { "zh-CN": { title: "乙" } };
  expect(extensionText(a, "en-US", "title", "菜单")).toBe("A");
  expect(extensionText(b, "en-US", "title", "菜单")).toBe("乙");
  expect(extensionText(a, "zh-CN", "title", "菜单")).toBe("甲");
  expect(extensionText(b, "zh-CN", "missing", "菜单")).toBe("菜单");
});
const row: Installation = {
  id: "id",
  key: "demo",
  running: "a",
  desired: "b",
  revision: 2,
  configRevision: 1,
  bindings: 0,
  failure: null,
  cleanupPending: false,
  uninstalled: false,
  history: [],
};
const data: Summary = {
  items: [row],
  storage: true,
  safe: false,
  contractVersion: "2.0.0",
  builtins: [],
  hasDirectory: false,
  restart: { pending: false, mode: "automatic", snapshot: "1", bootId: "old" },
};
test("check startup identity and actual activation, including failed loads, rollbacks and lost changes", () => {
  const ticket = restartTicket(data);
  expect(compareRestart(ticket, data)).toBeUndefined();
  const inspect = (items: Installation[]) =>
    compareRestart(ticket, { ...data, restart: { ...data.restart, bootId: "new" }, items });
  expect(inspect([{ ...row, running: "b" }])).toEqual([]);
  expect(inspect([{ ...row, running: "b", worker: "tripped" }])).toEqual(["demo"]);
  expect(inspect([{ ...row, running: "b", worker: "recovering" }])).toBe("recovering");
  expect(inspect([{ ...row, running: "b", worker: "running" }])).toEqual([]);
  expect(inspect([{ ...row, worker: "recovering" }])).toEqual(["demo"]);
  expect(inspect([])).toEqual(["demo"]);
  expect(inspect([{ ...row, desired: "a" }])).toEqual(["demo"]);
  expect(inspect([{ ...row, running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } }])).toEqual(["demo"]);
  const restored = { ...row, generation: "restored", failure: { code: "EXTENSION_ACTIVATION_FAILED" } };
  expect(intent(restored)).toBe("已回退，旧版运行中");
  expect(inspect([restored])).toEqual(["demo"]);
  expect(intent({ ...restored, generation: null, running: null })).toBe("未生效");
  expect(intent({ ...row, desired: null })).toBe("待停用");
  expect(intent({ ...row, running: null })).toBe("待启用");
  const reselected = { ...row, generation: null, running: "b" };
  expect(intent(reselected)).toBe("待启用");
  expect(inspect([reselected])).toEqual(["demo"]);
  expect(intent({ ...row, runtimeCleanup: { retries: 0 } })).toBe("正在清理运行资源");
  expect(intent({ ...row, uninstalled: true })).toBe("已卸载");
});
test("仅服务绑定变化也要核对重启修订、实际路由和失败项", () => {
  const requested = { ...data, items: [], serviceChanges: true, serviceRevision: 4 };
  const ticket = restartTicket(requested);
  const next = { ...requested, restart: { ...data.restart, bootId: "new" }, serviceChanges: false };
  expect(compareRestart(ticket, requested)).toBeUndefined();
  expect(compareRestart(ticket, next)).toEqual([]);
  expect(compareRestart(ticket, { ...next, serviceRevision: 5 })).toBe("bindings");
  expect(compareRestart(ticket, { ...next, serviceChanges: true })).toBe("bindings");
  expect(compareRestart(ticket, { ...next, serviceFailures: ["reports/search"] })).toEqual(["reports/search"]);
});
test("show explicit group moves, removed entries, fallback and top-level placement", () => {
  const manifest = (group?: string | null) =>
    unpack(
      pack(
        { name: "测试", key: "test", version: "1.0.0", host: "^2", contributes: { pages: [{ key: "p", title: "成本", group }] } },
        undefined,
        "export function register(){}",
      ),
    ).manifest;
  expect(navigationChanges(manifest(), manifest(null))).toEqual(["移动　控制台扩展 / 成本 → 成本"]);
  expect(navigationChanges(undefined, manifest("organization"))).toEqual(["新增　组织与访问 / 成本"]);
  expect(navigationChanges(manifest("resources"), undefined)).toEqual(["移除　资源管理 / 成本"]);
});

test("安装预览区分工作区和三个挂载点的同名入口", () => {
  const { manifest } = unpack(pack({ name: "导航", key: "demo", host: "^2", version: "1.0.0", contributes: {
    pages: [{ key: "help", title: "帮助", area: "work", access: "authenticated" }],
    slots: [{ key: "help", title: "帮助", at: "header.actions" }, { key: "profile", title: "帮助", at: "account.menu" },
      { key: "guide", title: "帮助", at: "knowledge.detail.tabs", access: "authenticated" }],
  } }, undefined, "export function register(){}"));
  expect(navigationChanges(undefined, manifest)).toEqual([
    "新增　工作区 / 帮助", "新增　顶栏 / 帮助", "新增　账号菜单 / 帮助", "新增　知识库详情 / 帮助",
  ]);
});
