import { expect, test } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { pack, unpack } from "../index";

const page = { key: "demo", name: "Demo", version: "1.0.0", contributes: { pages: [{ key: "demo", title: "Demo" }] } };
const code = 'throw Error("never run"); export function register(){return "require(example)"}';
const original = pack(page, undefined, code);
const files = unzipSync(original);

test("允许不同 ZIP 时间和条目顺序，保留合法的 require 文案，不执行入口", () => {
  const other = zipSync(Object.fromEntries(Object.entries(files).reverse()), { level: 0, mtime: new Date(2024, 0, 1) });
  expect(other).not.toEqual(original);
  expect(unpack(other)).toEqual(unpack(original));
  expect(unpack(other).web).toBe(code);
});

test("构建与上传都检查入口导出、残留模块引用与语法", () => {
  for (const [source, error] of [
    ["export function mount(){}", "SDK_ENTRY_EXPORT"],
    ["export function register(;", "SDK_ENTRY_INVALID"],
    ...['import("x")', "import(name)", 'require("x")', "require(name)", "import.meta.require(name)"]
      .map(call => [`export function register(name){return ${call}}`, "SDK_ENTRY_IMPORT"]),
    ['export function register(name){const {"require":load}=import.meta;return load(name)}', "SDK_ENTRY_IMPORT"],
    ['export function register(name){let load;({require: load}=module);return load(name)}', "SDK_ENTRY_IMPORT"],
    ['import x from "x"; export function register(){return x}', "SDK_ENTRY_IMPORT"],
    ['export { register } from "./dep.js"', "SDK_ENTRY_IMPORT"],
  ]) {
    const archive = zipSync({ ...files, "web.mjs": strToU8(source) }, { level: 0 });
    expect(() => pack(page, undefined, source)).toThrow(expect.objectContaining({ code: error }));
    expect(() => unpack(archive)).toThrow(expect.objectContaining({ code: error }));
  }
});

test("拒绝路径、重复条目、压缩、缺失文件、额外入口、旧包和错误契约", () => {
  const m = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  const cases: Record<string, Uint8Array>[] = [
    { "../x": strToU8("") },
    { "server.mjs": strToU8("") },
    { "manifest.json": strToU8(JSON.stringify({ ...m, format: 1 })) },
    { "manifest.json": strToU8(JSON.stringify({ ...m, host: "*" })) },
    { "contracts.json": strToU8('{"operations":{"extra":{}},"services":{}}') },
  ];
  for (const overrides of cases) expect(() => unpack(zipSync({ ...files, ...overrides }, { level: 0 }))).toThrow();
  for (const name of Object.keys(files)) {
    const partial = { ...files };
    delete partial[name];
    expect(() => unpack(zipSync(partial, { level: 0 }))).toThrow(name);
  }
  expect(() => unpack(zipSync(files, { level: 6 }))).toThrow();
  const duplicate = Buffer.from(zipSync({ ...files, "dup.mjs": files["web.mjs"] }, { level: 0 }));
  duplicate.write("web.mjs", duplicate.indexOf("dup.mjs"));
  duplicate.write("web.mjs", duplicate.lastIndexOf("dup.mjs"));
  expect(() => unpack(duplicate)).toThrow(expect.objectContaining({ code: "SDK_ARCHIVE_ENTRY" }));
});

test("拒绝截断、头部冲突、无效偏移、内容损坏和多余字节", () => {
  const bytes = Buffer.from(original);
  const end = bytes.length - 22;
  const central = bytes.readUInt32LE(end + 16);
  for (const offset of [0, 6, 8, 10, 14, 18, 22, 26, 30, bytes.indexOf("example"), central, central + 42, end + 8, end + 12]) {
    const invalid = Buffer.from(bytes);
    invalid[offset] ^= 1;
    expect(() => unpack(invalid)).toThrow();
  }
  expect(() => unpack(bytes.subarray(0, -1))).toThrow();
  expect(() => unpack(Buffer.concat([bytes, Buffer.of(0)]))).toThrow();
});
