import { test, expect } from "bun:test";
import { addedStoragePermissions, compareRestart, expandedOperations, enableCandidate, intent, navigationChanges, restartTicket } from "../management";
import { extensionText, type Installation, type Summary } from "../../contracts";
import { pack, unpack, z } from "@mothership/console-sdk";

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
test("启用开关找回上次运行的包，不能替用户换到其他可用版本", () => {
  const candidate = (version: string) => ({ digest: crypto.randomUUID(), ...unpack(pack({ key: "demo", name: "示例", version,
    contributes: { pages: [{ key: "home", title: "首页", area: "work", access: "authenticated" }] },
  }, undefined, "export function register(){}")), available: true });
  const a = candidate("1.0.0"), b = candidate("2.0.0");
  const off = { ...row, running: null, desired: null, history: [a, b] };
  expect(enableCandidate({ ...off, resumeDigest: a.digest })?.digest).toBe(a.digest);
  expect(enableCandidate({ ...off, running: b.digest, generation: null })?.digest).toBe(b.digest);
  expect(enableCandidate({ ...off, history: [b] })?.digest).toBe(b.digest);
  expect(enableCandidate({ ...off, resumeDigest: a.digest, history: [{ ...a, available: false }, b] })).toBeUndefined();
  expect(enableCandidate(off)).toBeUndefined();
});
const data: Summary = {
  items: [row],
  storage: true,
  safe: false,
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
  expect(intent({ ...row, failure: { code: "EXTENSION_ACTIVATION_FAILED" }, generation: null, running: null })).toBe("未生效");
  expect(intent({ ...row, desired: null })).toBe("待停用");
  expect(intent({ ...row, running: null })).toBe("待启用");
  const reselected = { ...row, generation: null, running: "b" };
  expect(intent(reselected)).toBe("待启用");
  expect(inspect([reselected])).toEqual(["demo"]);
  expect(intent({ ...row, runtimeCleanup: { retries: 0 } })).toBe("正在清理运行资源");
  expect(intent({ ...row, uninstalled: true })).toBe("已卸载");
});
test("show explicit group moves, removed entries, fallback and top-level placement", () => {
  const manifest = (group?: string | null) =>
    unpack(
      pack(
        { name: "测试", key: "test", version: "1.0.0", contributes: { pages: [{ key: "p", title: "成本", group }] } },
        undefined,
        "export function register(){}",
      ),
    ).manifest;
  expect(navigationChanges(manifest(), manifest(null))).toEqual(["移动　控制台扩展 / 成本 → 成本"]);
  expect(navigationChanges(undefined, manifest("organization"))).toEqual(["新增　组织与访问 / 成本"]);
  expect(navigationChanges(manifest("resources"), undefined)).toEqual(["移除　资源管理 / 成本"]);
});

test("同一文件空间升级提示新增写入和删除权限，不误报顺序变化、收窄或只读入口", () => {
  const manifest = (permissions: ("read" | "write" | "delete")[]) => unpack(pack({
    key: "docs", name: "文档", version: "1.0.0",
    capabilities: { storage: { docs: { permissions } } },
    contributes: {
      operations: [{ key: "list", method: "GET", storage: { space: "docs" }, output: z.strictObject({}) }],
      schedules: [{ key: "index", title: "更新", cron: "0 2 * * *", storage: { space: "docs" } }],
    },
  }, "export function activate(){}")).manifest;
  const old = manifest(["read"]), next = manifest(["read", "write", "delete"]);
  expect(addedStoragePermissions(old, next)).toEqual([{ space: "docs", added: ["write", "delete"], entries: ["schedules.index"] }]);
  expect(addedStoragePermissions(next, manifest(["delete", "read", "write"]))).toEqual([]);
  expect(addedStoragePermissions(next, old)).toEqual([]);
});

test("按操作比较 GET 转写入、换空间和流式转普通操作，不把同名任务算作扩权", () => {
  const output = z.strictObject({});
  const space = { permissions: ["read", "write", "delete"] as ("read" | "write" | "delete")[] };
  const manifest = (after: boolean) => unpack(pack({
    key: "reports", name: "报告", version: "1.0.0",
    capabilities: { storage: { docs: space, logs: space } },
    services: { consumes: { search: { contract: "docs.search", methods: { find: { output } } } } },
    contributes: {
      operations: [
        { key: "report", method: after ? "POST" : "GET", models: after ? true : undefined, services: ["search"], storage: { space: "docs" }, output },
        { key: "query", method: "POST", ...(!after && { stream: true as const }), models: true as const, services: after ? ["search"] : undefined, storage: { space: after ? "logs" : "docs" }, output },
        { key: "read", method: "GET", storage: { space: "docs" }, services: ["search"], output },
      ],
      schedules: [{ key: "report", cron: "0 6 * * *", models: true as const, services: ["search"], storage: { space: "docs" }, title: "日报" }],
    },
  }, "export function activate(){}")).manifest;
  const old = manifest(false), next = manifest(true);
  expect(addedStoragePermissions(old, next)).toEqual([
    { space: "docs", added: ["write", "delete"], entries: ["operations.report"] },
    { space: "logs", added: ["read", "write", "delete"], entries: ["operations.query"] },
  ]);
  expect(expandedOperations(old, next)).toEqual([
    { entry: "operations.report", added: ["models"] }, { entry: "operations.query", added: ["services.search"] },
  ]);
  expect(expandedOperations(next, old)).toEqual([]);
  expect(addedStoragePermissions(next, old).flatMap(row => row.entries)).toEqual(["operations.query"]);
});

test("安装预览区分工作区和三个挂载点的同名入口", () => {
  const { manifest } = unpack(pack({ name: "导航", key: "demo", version: "1.0.0", contributes: {
    pages: [{ key: "help", title: "帮助", area: "work", access: "authenticated" }],
    slots: [{ key: "help", title: "帮助", at: "header.actions" }, { key: "profile", title: "帮助", at: "account.menu" },
      { key: "guide", title: "帮助", at: "knowledge.detail.tabs", access: "authenticated" }],
  } }, undefined, "export function register(){}"));
  expect(navigationChanges(undefined, manifest)).toEqual([
    "新增　工作区 / 帮助", "新增　顶栏 / 帮助", "新增　账号菜单 / 帮助", "新增　知识库详情 / 帮助",
  ]);
});

test("空间权限不变时仍提示新增传输和资源整空间读取", () => {
  const manifest = (expanded: boolean) => unpack(pack({
    key: "files", name: "文件", version: "1.0.0",
    capabilities: { storage: { docs: { permissions: ["read"] } } },
    contributes: {
      operations: [{ key: "list", method: "GET", storage: { space: "docs", optional: true },
        transfers: expanded ? true : undefined, output: z.strictObject({}) }],
      resources: [{ key: "list", title: "文件", description: "读取", tool: "list", protocol: 1,
        fields: {}, inputs: {}, storage: expanded ? { space: "docs", readAll: true } : undefined }],
    },
  }, "export function activate(){}")).manifest;
  expect(addedStoragePermissions(manifest(false), manifest(true))).toEqual([
    { space: "docs", added: ["transfers"], entries: ["operations.list"] },
    { space: "docs", added: ["read", "readAll"], entries: ["resources.list"] },
  ]);
  expect(addedStoragePermissions(manifest(true), manifest(false))).toEqual([]);
});
