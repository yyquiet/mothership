import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { maxBytes, pack, unpack } from "../index";

const manifest = { format: 1, key: "brand", version: "1.0.0", sdk: "^1", appearance: { name: "ACME" } };
test("canonical, data-only archives reject other files and incompatible contracts", () => {
  const bytes = pack(manifest);
  expect(unpack(bytes).manifest.key).toBe("brand");
  expect(() => pack({ ...manifest, sdk: "^2" })).toThrow("SDK");
  expect(() => pack({ ...manifest, requires: ["missing"] })).toThrow("missing");
  expect(() => unpack(zipSync({ "../server.mjs": bytes }))).toThrow();
  bytes[50] ^= 1;
  expect(() => unpack(bytes)).toThrow();
});

test("旧知识库页签 ZIP 可直接加载，新增的可选字段不改变原始摘要", () => {
  // 固定旧版打包器的字段顺序和缺省值，不让当前 pack 同时生成输入和预期结果。
  const slot = { key: "status", title: "观测", requires: [], at: "knowledge.detail.tabs" as const };
  const web = 'export function register(){return {slots:{status:({knowledgeId})=>knowledgeId}}}';
  for (const sdk of ["1.0.0", "1.1.0"]) {
    const legacy = { format: 1, key: "observer", version: "1.0.0", sdk, requires: [slot.at],
      config: {}, operations: [], pages: [], slots: [slot], resources: [] };
    const bytes = zipSync({ "manifest.json": strToU8(JSON.stringify(legacy)), "web.mjs": strToU8(web) },
      { level: 0, mtime: new Date(2000, 0, 1) });
    expect(unpack(bytes).manifest.slots).toEqual([slot]);
  }
});

test("console packages allow 64 MiB including ZIP headers and retain large inline web assets", () => {
  expect(maxBytes).toBe(64 * 1024 * 1024);
  const page = { ...manifest, pages: [{ key: "settings", title: "Sample" }] };
  const web = 'export function register(){return "' + "a".repeat(4 * 1024 * 1024) + '"}';
  expect(unpack(pack(page, undefined, web)).web).toBe(web);
  expect(() => unpack(new Uint8Array(maxBytes + 1))).toThrow("64 MiB");
});

test("single-file bundles must export the correct entrypoints without external runtimes", () => {
  const page = { ...manifest, pages: [{ key: "settings", title: "Sample" }] };
  expect(() => pack(page, undefined, "export function mount(){}")).toThrow("register");
  expect(() => pack(page, undefined, 'import React from "react"; export function register(){return React}')).toThrow("独立模块");
  expect(() => pack(page, undefined, 'export function register(){ return import("https://example.invalid/x") }')).toThrow("独立模块");
  expect(() => pack({ ...page, pages: [...page.pages, ...page.pages] }, undefined, "export function register(){}")).toThrow("重复");
});

test("模型能力只能通过新版的服务端 POST 操作声明", () => {
  const input = { ...manifest, requires: ["models"], operations: [{ key: "ask", method: "POST", output: { content: "string" } }] };
  const server = "export function activate() { return {handlers:{ask: ({models, input}) => models.chat(input)}} }";
  expect(() => pack({ ...input, sdk: "1.0.0" }, server)).toThrow("SDK");
  expect(() => pack({ ...manifest, requires: ["models"] })).toThrow("POST");
  expect(() => pack({ ...input, operations: [{ ...input.operations[0], method: "GET" }] }, server)).toThrow("POST");
});

test("流式进度不依赖模型，且不能用于读取或写配置", () => {
  const op = { key: "progress", stream: true, method: "POST", output: { step: "number" } };
  const server = "export function activate(){return {handlers:{async *progress(){yield {step:1}}}}}";
  const build = (method: string) => pack({ ...manifest, operations: [{ ...op, method }] }, server);
  expect(unpack(build("POST")).manifest.operations[0].stream).toBe(true);
  for (const method of ["GET", "PUT"]) expect(() => build(method)).toThrow("POST");
});

test("文件存储要求兼容的 SDK 和服务端操作", () => {
  const input = { ...manifest, requires: ["storage"] };
  expect(() => pack(input)).toThrow("服务端操作");
  const operation = { key: "read", method: "GET", output: { value: "string" } };
  expect(() => pack({ ...input, sdk: "1.0.0", operations: [operation] }, "export function activate(){}")).toThrow("SDK");
});

test("定时任务可独立使用受控能力，拒绝多余入口、秒级计划、重名及越界声明", () => {
  const task = { key: "daily", title: "日报", cron: "0 8 * * 1-5" };
  const data = { ...manifest, requires: ["schedules", "models", "storage"], schedules: [task] };
  const server = "export function activate(){return {schedules:{daily(){}}}}";
  expect(unpack(pack(data, server)).manifest.schedules).toEqual([task]);
  expect(() => pack({ ...data, sdk: "1.0.0" }, server)).toThrow("SDK");
  expect(() => pack(data)).toThrow("入口");
  expect(() => pack({ ...data, requires: [] }, server)).toThrow("schedules");
  expect(() => pack({ ...manifest, requires: ["schedules"] }, server)).toThrow("schedules");
  const missingCapability = zipSync({ "manifest.json": strToU8(JSON.stringify({ ...data, requires: [] })),
    "server.mjs": strToU8(server) }, { level: 0 });
  expect(() => unpack(missingCapability)).toThrow("schedules");
  for (const schedules of [[task, task], [{ ...task, cron: "* * * * * *" }], [{ ...task, cron: "70 2 * * *" }],
    [{ ...task, timeoutSeconds: 3601 }], Array.from({ length: 11 }, (_, i) => ({ ...task, key: "task" + i }))]) {
    expect(() => pack({ ...data, schedules }, server)).toThrow();
  }
});

test("pack CLI localizes stable errors without printing rejected manifest values", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cwd = await mkdtemp(join(tmpdir(), "sdk-diagnostic-"));
  try {
    await writeFile(join(cwd, "manifest.json"), JSON.stringify({ ...manifest, requires: ["secret-marker"] }));
    for (const [lang, hint] of [["en_US.UTF-8", "extension point"], ["zh-CN", "扩展点"]]) {
      const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../pack.ts")], { cwd, env: { LC_ALL: lang } });
      expect(result.exitCode).toBe(1);
      const message = result.stderr.toString();
      expect(message).toContain("SDK_POINT_MISSING");
      expect(message).toContain(hint);
      expect(message).not.toContain("secret-marker");
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
