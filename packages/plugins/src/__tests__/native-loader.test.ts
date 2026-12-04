import { expect, test } from "bun:test";
import { inspectPluginArchive } from "../services/archive";
import { defaults, name, options, pluginBundle } from "./bundle-fixture";

const factory = (body: string, id = name, chunk?: string) =>
  "window.__ModuleLoader__.load({" +
  (chunk ? "chunk:" + JSON.stringify(chunk) + "," : "") +
  "id:" +
  JSON.stringify(id) +
  ",factory:load=>{" +
  body +
  "}});";
const js = (source: string) => ({ files: { "dist/client.js": source } });
const inspect = async (input: Parameters<typeof pluginBundle>[0]) =>
  inspectPluginArchive(await pluginBundle(input), options);
test("replaced group config inspects anonymous children and preserves ordinary arrays", async () => {
  await expect(
    inspect({ patch: "- id: example-group\n  config:\n    - name: unavailable-notes" }),
  ).rejects.toMatchObject({ code: "open-dependency" });
  await expect(
    inspect({ patch: "- id: example-setting\n  config:\n    - name: golden\n      shade: warm" }),
  ).resolves.toBeDefined();
});
test("uses Node image builtins", async () => {
  await expect(inspect({ files: { "dist/host.mjs": "import 'bun:sqlite';" } })).rejects.toMatchObject({
    code: "open-dependency",
  });
  await expect(inspect({ files: { "dist/host.mjs": "import 'node:fs';" } })).resolves.toBeDefined();
});
test("selects native default Client export even when Node has another condition", async () => {
  await expect(
    inspect({
      manifest: {
        exports: { ...defaults.exports, "./client": { import: "./dist/alternate.js", default: "./dist/client.js" } },
      },
      files: {
        "dist/alternate.js": "export const alternate = true;",
        "dist/client.js": "export const unsupported = true;",
      },
    }),
  ).rejects.toThrow();
});
for (const [label, input] of [
  [
    "no explicit Client export",
    { manifest: { exports: undefined }, files: { client: "unused", "index.js": "exports.apply=()=>{}" } },
  ],
  ["ESM script", js("export const example = true;")],
  ["missing registration", js("window.example = 1;")],
  ["another package's registration", js(factory("return {}", "@example/other"))],
  ["invalid immediately", { manifest: { dsh: { ...defaults.dsh, client: { platform: "web", immediately: 1 } } } }],
  ["missing lazy chunk", js(factory("return load.async('./client.notes.js');"))],
  [
    "missing nested lazy chunk",
    {
      files: {
        "dist/client.js": factory("return load.async('./client.notes.js')"),
        "dist/client.notes.js": factory("return load.async('./client.details.js')", name, "client.notes.js"),
      },
    },
  ],
  ["unknown async external", js(factory("return load.async('unknown-module');"))],
  ["unknown aliased synchronous external", js(factory("return load('unknown-module');"))],
  ["computed lazy request", js(factory("return title=>load.async(title);"))],
] as const)
  test("rejects " + label, async () => {
    await expect(inspect(input)).rejects.toThrow();
  });
test("follows registered literal chunks and accepts JSX runtime, graph injection and SDK peer", async () => {
  await expect(
    inspect({
      manifest: {
        peerDependencies: { "@deepseek-ai/dsh-sdk-app": "0.2.2-rc.5" },
        dsh: { ...defaults.dsh, client: { platform: "web", inject: ["@deepseek-ai/dsh-client-ui-conversation"] } },
      },
      files: {
        "dist/host.mjs": "import '@deepseek-ai/dsh-sdk-app';",
        "dist/client.js": factory("return load.async('./client.notes.js')"),
        "dist/client.notes.js": factory("return load('react/jsx-runtime').jsx('p',{});", name, "client.notes.js"),
      },
    }),
  ).resolves.toBeDefined();
});
test("patch can mount an image-supplied plugin without an npm dependency", async () => {
  await expect(
    inspect({ patch: "- insert:\n    - id: demo-mcp\n      name: '@deepseek-ai/dsh-mcp-client'" }),
  ).resolves.toBeDefined();
});
test("only mounted bundled Clients contribute factories with their own package identity", async () => {
  const child = {
    name: "notes",
    version: "1.0.0",
    exports: { ".": "./index.js", "./client": "./client.js" },
    dsh: { client: { platform: "web" } },
  };
  const files = {
    "node_modules/notes/package.json": JSON.stringify(child),
    "node_modules/notes/index.js": "exports.apply=()=>{};",
    "node_modules/notes/client.js": "export const unsupported = 1;",
  };
  const manifest = { dependencies: { notes: "1.0.0" }, bundledDependencies: ["notes"] },
    patch = "- insert:\n    - name: notes";
  await expect(inspect({ manifest, files })).resolves.toBeDefined();
  await expect(inspect({ manifest, files, patch })).rejects.toThrow();
  await expect(
    inspect({ manifest, files: { ...files, "node_modules/notes/client.js": factory("return {}", "notes") }, patch }),
  ).resolves.toBeDefined();
});

test("uses the bundled package when it is declared locally and the image also knows that name", async () => {
  const child = {
    name: "notes",
    version: "1.0.0",
    main: "index.js",
    exports: { ".": "./index.js", "./client": "./client.js" },
    dsh: { client: { platform: "web" } },
  };
  const bytes = await pluginBundle({
    manifest: { dependencies: { notes: "1.0.0" }, bundledDependencies: ["notes"] },
    patch: "- insert:\n  - name: notes",
    files: {
      "node_modules/notes/package.json": JSON.stringify(child),
      "node_modules/notes/index.js": "exports.apply=()=>{};",
      "node_modules/notes/client.js": "export const invalid = true;",
    },
  });
  await expect(
    inspectPluginArchive(bytes, {
      ...options,
      compatibility: { ...options.compatibility, patchModules: [...options.compatibility.patchModules, "notes"] },
    }),
  ).rejects.toThrow();
});
test("conditional host subpaths must resolve in the selected image import mode", async () => {
  const manifest = { peerDependencies: { "@deepseek-ai/cordis": "~4.1.0" } };
  const withSubpath = {
    ...options,
    compatibility: {
      ...options.compatibility,
      hostImports: [...options.compatibility.hostImports, "@deepseek-ai/cordis/esm-only"],
    },
  };
  const esm = await pluginBundle({ manifest, files: { "dist/host.mjs": "import '@deepseek-ai/cordis/esm-only'" } });
  const cjs = await pluginBundle({ manifest, files: { "dist/host.mjs": "require('@deepseek-ai/cordis/esm-only')" } });
  await expect(inspectPluginArchive(esm, withSubpath)).resolves.toBeDefined();
  await expect(inspectPluginArchive(cjs, withSubpath)).rejects.toMatchObject({ code: "open-dependency" });
});
test("checks the actual factory binding while an inner lexical function uses a different binding", async () => {
  const input = js(factory("const convert=(load)=>load(123); return [convert(()=>1),load('react')];"));
  await expect(inspect(input)).resolves.toBeDefined();
});

test("a factory cannot consume an unavailable global CommonJS loader", async () => {
  const input = js('window.__ModuleLoader__.load({id:"' + name + '",factory(){return require("notes")}});');
  await expect(inspect(input)).rejects.toMatchObject({ code: "open-dependency" });
});

test("sync graph imports require arrival while async graph imports can fetch their own row", async () => {
  const graphId = "@deepseek-ai/dsh-client-ui-conversation";
  const script = (expr: string) => js(factory("return " + expr));
  await expect(inspect(script('load("' + graphId + '")'))).rejects.toMatchObject({ code: "open-dependency" });
  await expect(inspect(script('load.async("' + graphId + '")'))).resolves.toBeDefined();
  await expect(
    inspect({
      ...script('load("' + graphId + '/client")'),
      manifest: { dsh: { ...defaults.dsh, client: { platform: "web", external: [graphId] } } },
    }),
  ).resolves.toBeDefined();
  await expect(
    inspect({
      ...script('load.async("' + graphId + '")'),
      manifest: { dsh: { ...defaults.dsh, client: { platform: "web", external: [graphId] } } },
    }),
  ).resolves.toBeDefined();
  await expect(
    inspect({
      ...script('load("' + graphId + '")'),
      manifest: { dsh: { ...defaults.dsh, client: { platform: "web", inject: [graphId] } } },
    }),
  ).resolves.toBeDefined();
  await expect(inspect(script('load("@deepseek-ai/dsh-client-modules/client")'))).resolves.toBeDefined();
});
