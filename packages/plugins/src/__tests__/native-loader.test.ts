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

const registration = (body: string) => js(factory(body));
const client = (external: string[] = []) => ({ platform: "web", external });

for (const global of ["window", "globalThis"]) {
  test("registration must use the browser's global " + global, async () => {
    const declaration = "const " + global + " = { __ModuleLoader__: { load() {} } };";
    await expect(
      inspect(js(declaration + factory("return {}").replace("window.", global + "."))),
    ).rejects.toMatchObject({
      code: "missing-entry",
    });
  });
}
for (const file of ["client.node.js", "client.node.settings.js"]) {
  test("the web chunk route excludes " + file, async () => {
    await expect(
      inspect({
        files: {
          "dist/client.js": factory("return load.async('./" + file + "')"),
          ["dist/" + file]: factory("return {}", name, file),
        },
      }),
    ).rejects.toMatchObject({ code: "open-dependency" });
  });
}
test("the factory parameter has no require method", async () => {
  await expect(inspect(registration("return load.require('react')"))).rejects.toMatchObject({
    code: "open-dependency",
  });
});
test("external seeds keep their original name", async () => {
  const manifest = { dsh: { ...defaults.dsh, client: client(["react"]) } };
  await expect(inspect({ manifest, ...registration("return load('react/client')") })).rejects.toMatchObject({
    code: "open-dependency",
  });
  await expect(inspect({ manifest, ...registration("return load('react')") })).resolves.toBeDefined();
});

const childName = "notes-tools";
const rootRow = { id: "notes-root", name };
const childRow = { id: "notes-provider", name: childName };
function withChild(rows: unknown[], request: string, external: string[], childExternal: string[] = []) {
  return inspect({
    patch: JSON.stringify(rows),
    manifest: {
      dependencies: { [childName]: "1.0.0" },
      bundledDependencies: [childName],
      dsh: { ...defaults.dsh, client: client(external) },
    },
    files: {
      "dist/client.js": factory(request),
      ["node_modules/" + childName + "/package.json"]: JSON.stringify({
        name: childName,
        version: "1.0.0",
        exports: { ".": "./index.js", "./client": "./client.js" },
        dsh: { client: client(childExternal) },
      }),
      ["node_modules/" + childName + "/index.js"]: "exports.apply=()=>{};",
      ["node_modules/" + childName + "/client.js"]: factory("return {}", childName),
    },
  });
}
for (const [label, rows] of [
  ["disabled row", [{ insert: [rootRow, { ...childRow, disabled: true }] }]],
  [
    "disabled group",
    [{ insert: [rootRow, { name: "cordis:group", group: true, disabled: true, config: [childRow] }] }],
  ],
  ["later disabled row", [{ insert: [rootRow, childRow] }, { id: childRow.id, disabled: true }]],
  ["unknown target group", [{ insert: [rootRow] }, { id: "unused-group", insert: [childRow] }]],
  [
    "replaced group",
    [
      { insert: [rootRow, { id: "local-group", name: "cordis:group", group: true, config: [childRow] }] },
      { id: "local-group", config: [] },
    ],
  ],
] as const) {
  test("an unavailable provider cannot satisfy Client edges in a " + label, async () => {
    await expect(withChild([...rows], "return load.async('notes-tools')", [])).rejects.toMatchObject({
      code: "open-dependency",
    });
    await expect(withChild([...rows], "return load('notes-tools')", [childName])).rejects.toMatchObject({
      code: "open-dependency",
    });
  });
}
test("active local providers must form an acyclic external graph", async () => {
  const rows = [{ insert: [rootRow, childRow] }];
  await expect(withChild(rows, "return {}", [childName + "/client"], [name])).rejects.toMatchObject({
    code: "open-dependency",
  });
  await expect(withChild(rows, "return load('notes-tools')", [childName])).resolves.toBeDefined();
});
for (const [label, id, initial] of [
  ["profile", "example-group", []],
  ["inserted", "added-group", [{ insert: [{ name: "cordis:group", id: "added-group", group: true }] }]],
] as const) {
  test("the native name guard preserves the " + label + " group's children", async () => {
    const rows = [
      ...initial,
      { id, name: "unrelated-setting", group: false },
      { id, config: [childRow] },
      { insert: [rootRow] },
    ];
    await expect(withChild(rows, "return load('notes-tools')", [childName])).resolves.toBeDefined();
  });
}

test("only a matching explicit enable makes a local provider available again", async () => {
  const insert = { insert: [rootRow, { ...childRow, disabled: true }] };
  await expect(
    withChild([insert, { id: childRow.id, name, disabled: false }], "return load.async('notes-tools')", []),
  ).rejects.toMatchObject({ code: "open-dependency" });
  await expect(
    withChild([insert, { id: childRow.id, name: childName, disabled: false }], "return load.async('notes-tools')", []),
  ).resolves.toBeDefined();
});
test("disabling an image row removes its Client from the target boot graph", async () => {
  const moduleName = options.compatibility.clientGraph[0]!;
  const bytes = await pluginBundle({
    manifest: { dsh: { ...defaults.dsh, client: client() } },
    patch: JSON.stringify([{ insert: [rootRow] }, { id: "renderer", disabled: true }]),
    ...registration("return load.async(" + JSON.stringify(moduleName) + ")"),
  });
  await expect(
    inspectPluginArchive(bytes, {
      ...options,
      compatibility: {
        ...options.compatibility,
        profileRows: [...options.compatibility.profileRows, { id: "renderer", name: moduleName, enabled: true }],
      },
    }),
  ).rejects.toMatchObject({ code: "open-dependency" });
});

test("a dynamic image Client follows its fixed Host provider when the profile disables it", async () => {
  const module = "@deepseek-ai/dsh-client-ui-directory-picker-browse";
  const host = "@deepseek-ai/dsh-host-directory-picker-auto";
  const compatibility = { ...options.compatibility, clientGraph: [...options.compatibility.clientGraph, module],
    profileRows:[...options.compatibility.profileRows,{id:"directory-picker",name:host,enabled:true}],
    clientProviders:{[module]:host} };
  const bytes = await pluginBundle({ manifest:{dsh:{...defaults.dsh,client:client()}},
    patch:JSON.stringify([{insert:[rootRow]},{id:"directory-picker",disabled:true}]),...registration("return load.async("+JSON.stringify(module)+")") });
  await expect(inspectPluginArchive(bytes, {...options,compatibility})).rejects.toMatchObject({code:"open-dependency"});
});

test("a computed lazy request warns without waiving other Client checks", async () => {
  const { definition } = await inspect(js(factory("return title=>load.async(title);")));
  expect(definition.inspectionWarnings).toEqual([{ rule: "dynamicRequire", file: "dist/client.js" }]);
  await expect(inspect(js(factory("load(name); load('not-present')")))).rejects.toThrow();
});

test("invalid literal Client targets are not unknown dynamic module names", async () => {
  for (const call of ["load(42)", "load.async(null)", "import(42)"])
    await expect(inspect(js(factory(call)))).rejects.toThrow();
});

test("observed native host peers remain reserved at the root without blocking bundled libraries", async () => {
  const library = "@img/sharp-linux-x64";
  const compatibility = { ...options.compatibility, hostPeers: { ...options.compatibility.hostPeers, [library]: "0.35.5" } };
  const claim = await pluginBundle({ manifest: { name: library } });
  await expect(inspectPluginArchive(claim, { ...options, compatibility })).rejects.toMatchObject({ code: "reserved" });
  const bundled = await pluginBundle({
    manifest: { dependencies: { [library]: "1.0.0" }, bundleDependencies: [library] },
    files: {
      ["node_modules/" + library + "/package.json"]: JSON.stringify({ name: library, version: "1.0.0", main: "index.js" }),
      ["node_modules/" + library + "/index.js"]: "module.exports = {};",
    },
  });
  await expect(inspectPluginArchive(bundled, { ...options, compatibility })).resolves.toBeDefined();
});
