import { test, expect } from "bun:test";
import { compareRestart, intent, navigationChanges, restartRequiredChange, restartTicket } from "../management";
import type { Installation, Summary } from "../../contracts";
import { pack, unpack } from "@mothership/console-sdk";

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
  sdkVersion: "1.1.0",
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
  expect(inspect([])).toEqual(["demo"]);
  expect(inspect([{ ...row, desired: "a" }])).toEqual(["demo"]);
  expect(inspect([{ ...row, running: null, failure: "failed" }])).toEqual(["demo"]);
  expect(intent({ ...row, desired: null })).toBe("待停用");
  expect(intent({ ...row, running: null })).toBe("待启用");
  expect(intent({ ...row, uninstalled: true })).toBe("已卸载");
});
test("只有涉及重启能力或运行版本的变更才提示重启", () => {
  const page = { format: 1, key: "hot", sdk: "^1.1.0", pages: [{ key: "home", title: "首页" }] };
  const [first, second] = ["1.0.0", "2.0.0"].map(version =>
    unpack(pack({ ...page, version }, undefined, "export function register(){}")).manifest);
  const brand = unpack(pack({ format: 1, key: "brand", version: "1.0.0", sdk: "^1.1.0", appearance: { name: "Brand" } })).manifest;
  const history = [
    { manifest: first, digest: "one", available: true },
    { manifest: second, digest: "two", available: true },
    { manifest: brand, digest: "brand", available: true },
  ];
  expect(restartRequiredChange({ ...row, running: "one", desired: "two", history })).toBe(false);
  expect(restartRequiredChange({ ...row, running: "one", desired: null, history })).toBe(false);
  expect(restartRequiredChange({ ...row, running: "brand", desired: null, history })).toBe(true);
  expect(restartRequiredChange({ ...row, running: "one", desired: "brand", history })).toBe(true);
});
test("show explicit group moves, removed entries, fallback and top-level placement", () => {
  const manifest = (group?: string | null) =>
    unpack(
      pack(
        { format: 1, key: "test", version: "1.0.0", sdk: "^1", pages: [{ key: "p", title: "成本", group }] },
        undefined,
        "export function register(){}",
      ),
    ).manifest;
  expect(navigationChanges(manifest(), manifest(null))).toEqual(["移动　控制台扩展 / 成本 → 成本"]);
  expect(navigationChanges(undefined, manifest("organization"))).toEqual(["新增　组织与访问 / 成本"]);
  expect(navigationChanges(manifest("resources"), undefined)).toEqual(["移除　资源管理 / 成本"]);
});

test("安装预览区分工作区和三个挂载点的同名入口", () => {
  const { manifest } = unpack(pack({ format: 1, key: "demo", sdk: "^1", version: "1.0.0",
    pages: [{ key: "help", title: "帮助", area: "work", access: "authenticated" }],
    slots: [{ key: "help", title: "帮助", at: "header.actions" }, { key: "profile", title: "帮助", at: "account.menu" },
      { key: "guide", title: "帮助", at: "knowledge.detail.tabs", access: "authenticated" }],
  }, undefined, "export function register(){}"));
  expect(navigationChanges(undefined, manifest)).toEqual([
    "新增　工作区 / 帮助", "新增　顶栏 / 帮助", "新增　账号菜单 / 帮助", "新增　知识库详情 / 帮助",
  ]);
});
