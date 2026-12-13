import { test, expect } from "bun:test";
import { compareRestart, intent, navigationChanges, restartTicket } from "../management";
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
