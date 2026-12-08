import { expect, test } from "bun:test";
import { inspectPluginArchive } from "../services/archive";
import { PluginInspectionError } from "../services/inspection-types";
import { name, options, pluginBundle } from "./bundle-fixture";

const failure = async (input: Parameters<typeof pluginBundle>[0]) => {
  try { await inspectPluginArchive(await pluginBundle(input), options); }
  catch (error) { if (error instanceof PluginInspectionError) return error; throw error; }
  throw Error("Invalid distribution unexpectedly passed inspection");
};

test("a native browser import is still rejected with its exact call site and an unsupported-loading rule", async () => {
  const error = await failure({ files: { "dist/client.js": `window.__ModuleLoader__.load({
id:'${name}',
factory(require) {
return import(new URL('/viewer.js', document.baseURI).href);
}
});` } });
  expect(error).toMatchObject({ code: "open-dependency", diagnostic: {
    rule: "client-native-import", file: "dist/client.js", line: 4, column: 8,
  } });
  expect(JSON.stringify(error.diagnostic)).not.toContain("/viewer.js");
});

test("computed Host loading is distinguished from a confirmed missing dependency", async () => {
  const error = await failure({ files: { "dist/host.mjs": "export const load = name =>\nimport(name);" } });
  expect(error).toMatchObject({ code: "open-dependency", diagnostic: {
    rule: "dynamic-module-request", file: "dist/host.mjs", line: 2, column: 1,
  } });
});

test("a missing relative module identifies the importing file and the absent target", async () => {
  const error = await failure({ files: { "dist/host.mjs": "import './absent.mjs';" } });
  expect(error).toMatchObject({ code: "missing-entry", location: "dist/absent.mjs", diagnostic: {
    rule: "missing-file", file: "dist/host.mjs", line: 1, column: 8, reference: "./absent.mjs",
  } });
});

test("an undeclared bare module identifies the actual module reference", async () => {
  const error = await failure({ files: { "dist/host.mjs": "import 'notes';" } });
  expect(error).toMatchObject({ code: "open-dependency", diagnostic: {
    rule: "undeclared-dependency", file: "dist/host.mjs", line: 1, column: 8, reference: "notes",
  } });
});

test("a parent-relative missing module keeps the safe normalized target in its diagnosis", async () => {
  const error = await failure({ files: { "dist/host.mjs": "import '../absent.mjs';" } });
  expect(error).toMatchObject({ code: "missing-entry", diagnostic: {
    rule: "missing-file", file: "dist/host.mjs", line: 1, column: 8, reference: "absent.mjs",
  } });
});

test("a declared but absent bundled package is reported as genuinely missing", async () => {
  const error = await failure({ manifest: { dependencies: { notes: "1.0.0" }, bundledDependencies: ["notes"] } });
  expect(error).toMatchObject({ code: "open-dependency", diagnostic: {
    rule: "missing-dependency", file: "package.json", reference: "notes",
  } });
});

test("extra bundled entries are diagnosed as invalid declarations rather than missing dependencies", async () => {
  const error = await failure({ manifest: { bundledDependencies: ["unused"] } });
  expect(error).toMatchObject({code:"open-dependency",diagnostic:{rule:"invalid-bundled-declaration",file:"package.json",reference:"unused"}});
});

test("an unavailable browser ModuleLoader external is distinguished from a missing archive file", async () => {
  const error = await failure({ files: { "dist/client.js": `window.__ModuleLoader__.load({id:'${name}',factory(require){return require('notes')}});` } });
  expect(error).toMatchObject({ code: "open-dependency", diagnostic: {
    rule: "client-module-unavailable", file: "dist/client.js", reference: "notes",
  } });
});

test("a relative native patch entry identifies its exact patch location and remediation rule", async () => {
  const error = await failure({
    manifest: { exports: { ".": "./dist/host.mjs", "./host-driver": "./src/host-driver.js" }, dsh: { bundle: { patch: "./patch.json" } } },
    files: { "src/host-driver.js": "export function apply(){}", "patch.json": '[{ "insert": [\n  { "id": "driver", "name": "./src/host-driver.js" }\n] }]' },
    omit: ["dist/client.js"],
  });
  expect(error).toMatchObject({ code: "open-dependency", location: "patch.json", diagnostic: {
    rule: "invalid-patch-module", file: "patch.json", line: 2, column: 29, reference: "./src/host-driver.js",
  } });
});
