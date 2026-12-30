import { expect, test } from "bun:test";
import { inspectPluginArchive } from "../services/archive";
import { defaults, options, pluginBundle } from "./bundle-fixture";
import { inspectCompositionSource } from "../services/composition";

const sdk = "@deepseek-ai/dsh-sdk-app";
const inspect = async (manifest: Record<string, unknown>, host = "export function apply() {}", files = {}) =>
  (await inspectPluginArchive(await pluginBundle({ manifest, files: { "dist/host.mjs": host, ...files } }), options)).definition;

test("01 missing DSH range uses peers for both sources and whole bundles without writing a range", async () => {
  const manifest = { engines: { node: ">=22" } };
  expect((await inspect(manifest)).dshRange).toBe(options.dshVersion);
  const bytes = await pluginBundle({ manifest });
  await expect(inspectCompositionSource({ bytes, projectId: "workspace" }, options)).resolves.toMatchObject({ packageName: defaults.name });
  await expect(inspect({ ...manifest, peerDependencies: { [sdk]: "1.x" } })).rejects.toMatchObject({ code: "dsh-version" });
});
test("02 explicit DSH range wins over DSH peer versions but cannot supply missing modules", async () => {
  await expect(inspect({ peerDependencies: { [sdk]: "1.x" } }, 'import "' + sdk + '"')).resolves.toBeDefined();
  await expect(inspect({ peerDependencies: { [sdk]: "*" } }, 'import "' + sdk + '/not-in-image"')).rejects.toMatchObject({ code: "open-dependency" });
});
const optional = { optionalDependencies: { accel: "^1" } };
const peer = { peerDependencies: { accel: "^1" }, peerDependenciesMeta: { accel: { optional: true } } };
for (const [id, declaration] of [["03", optional], ["04", peer]] as const) {
  test(id + " absent optional packages are allowed until required", async () => {
    expect((await inspect(declaration)).inspectionWarnings).toBeUndefined();
    await expect(inspect(declaration, "import 'accel'")).rejects.toMatchObject({ code: "open-dependency" });
    await expect(inspect(declaration, "require('accel')")).rejects.toMatchObject({ code: "open-dependency" });
  });
}
test("05 only pure types targets can be absent silently", async () => {
  const exports = { ...defaults.exports, ".": { types: "./gone.d.ts", default: "./dist/host.mjs" } };
  expect((await inspect({ exports })).inspectionWarnings).toBeUndefined();
  await expect(inspect({ exports: { ...exports, ".": { types: "../gone.d.ts", default: "./dist/host.mjs" } } })).rejects.toThrow();
});
test.each(["*", "^0.2.0", ">=0.2.0"])("06 DSH rc satisfies %s", async dsh => {
  expect((await inspect({ engines: { dsh } })).dshRange).toBe(dsh);
});
test.each(["workspace:*", "workspace:^", "workspace:~"])("07 DSH peer shorthand %s", async range => {
  await expect(inspect({ engines: undefined, peerDependencies: { [sdk]: range } })).resolves.toBeDefined();
  await expect(inspect({ peerDependencies: { react: range } })).rejects.toThrow();
});
test("09–10 computed loads warn without hiding subsequent missing modules", async () => {
  const host = "export function load(x) { require(x); return import(x) }";
  expect((await inspect({}, host)).inspectionWarnings?.map(w => w.rule)).toEqual(["dynamicRequire", "dynamicImport"]);
  await expect(inspect({}, host + ";require('./missing.cjs')")).rejects.toMatchObject({ code: "missing-entry" });
  await expect(inspect({}, "import(\u0060./missing.mjs\u0060)")).rejects.toThrow();
});
test("11 optional loading needs a real fallback and an optional declaration", async () => {
  const load = "export function load() { try { return require('accel') } catch (e) { return false } }";
  for (const manifest of [optional, peer]) {
    expect((await inspect(manifest, load)).inspectionWarnings?.[0]?.rule).toBe("optionalFallback");
    for (const fallback of ["throw e", "", "if (e) throw e; return false"]) {
      await expect(inspect(manifest, load.replace("return false", fallback))).rejects.toThrow();
    }
  }
  await expect(inspect({}, load)).rejects.toThrow();
});
test("12 secondary export warns unless referenced at runtime", async () => {
  const manifest = { exports: { ...defaults.exports, "./other": "./missing.mjs" } };
  expect((await inspect(manifest)).inspectionWarnings?.[0]?.rule).toBe("missingExport");
  await expect(inspect(manifest, "import './missing.mjs'")).rejects.toThrow();
});
test("13 invalid icon is advisory, unsafe paths remain fatal", async () => {
  for (const [icon, files] of [["./gone.png", {}], ["./file.txt", {"file.txt":"x"}], ["./big.png", {"big.png":"x".repeat(262145)}]] as const) {
    expect((await inspect({ icon }, undefined, files)).inspectionWarnings?.[0]?.rule).toBe("invalidIcon");
  }
  await expect(inspect({ icon: "../secret.png" })).rejects.toThrow();
});
test("14 bad optional metadata preserves usable translations", async () => {
  const manifest = { exports: { ...defaults.exports, "./locale/*.json": "./locale/*.json" } };
  const result = await inspect(manifest, undefined, { "locale/en.json": '{"meta":{"title":3,"description":"valid"}}' });
  expect(result.inspectionWarnings?.[0]?.rule).toBe("invalidLocale");
  expect(result.localized?.en).toEqual({description: "valid"});
});
test("11 an assignment unrelated to the guarded load cannot mask a missing runtime module", async () => {
  await expect(inspect(peer, "let mod; try{mod=require('accel')}catch(e){log.status='missing'}; mod.run()")).rejects.toThrow();
  expect((await inspect(peer, "let mod; try{mod=require('accel')}catch(e){mod=backup}")).inspectionWarnings?.[0]?.rule).toBe("optionalFallback");
});
test("a computed request must not disable static checks for literal module targets", async () => {
  await expect(inspect({}, "require(0)")).rejects.toThrow();
  await expect(inspect({}, "require()")).rejects.toThrow();
  await expect(inspect({}, "import('node:fs');import('./absent.js')")).rejects.toThrow();
});
test("11 a caught optional subpath needs a valid path and an awaited import", async () => {
  const code = "export async function load(){let mod;try{mod=await import('accel/fast')}catch{mod=backup}return mod}";
  expect((await inspect(optional, code)).inspectionWarnings?.[0]?.rule).toBe("optionalFallback");
  await expect(inspect(optional, code.replace("await ", ""))).rejects.toThrow();
  await expect(inspect(optional, code.replace("/fast", "/../fast"))).rejects.toThrow();
});
