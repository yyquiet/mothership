import { expect, test } from "bun:test";
import { inspectPluginArchive } from "../services/archive";
import { defaults, dshVersion, name, options, pluginBundle } from "./bundle-fixture";

const inspect = async (input: Parameters<typeof pluginBundle>[0], target = options) =>
  inspectPluginArchive(await pluginBundle(input), target);
test("accepts a config-only bundle and leaves YAML JS expressions inert", async () => {
  const result = await inspect({
    manifest: { exports: undefined, dsh: { bundle: { patch: ["./cordis.patch.yml"] } } },
    omit: ["dist/host.mjs", "dist/client.js"],
    patch: "- id: example-setting\n  disabled: !!js 'ctx.get(\"example\")'",
  });
  expect(result.definition).toMatchObject({
    packageName: name,
    packageVersion: "1.2.0",
    dshRange: dshVersion,
    description: "Workspace notes",
  });
});
test("all packages require explicit compatibility metadata, including standalone packages", async () => {
  const bytes = await pluginBundle({
    manifest: { exports: { ".": "./dist/host.mjs" }, dsh: { bundle: defaults.dsh.bundle } },
    omit: ["dist/client.js"],
  });
  // @ts-expect-error Exercise an untyped runtime caller with missing compatibility metadata.
  await expect(inspectPluginArchive(bytes, { dshVersion })).rejects.toThrow();
  expect((await inspectPluginArchive(bytes, options)).definition.packageName).toBe(name);
});
test("allows a declared shared peer only for the exact proven host image", async () => {
  const bytes = await pluginBundle({
    manifest: { peerDependencies: { "@deepseek-ai/cordis": "~4.1.0" } },
    files: { "dist/host.mjs": "export { Context } from '@deepseek-ai/cordis'" },
  });
  expect((await inspectPluginArchive(bytes, options)).definition.bundledDependencies).toEqual([]);
  // @ts-expect-error Untrusted runtime call lacks the image metadata.
  await expect(inspectPluginArchive(bytes, { dshVersion })).rejects.toThrow();
  await expect(
    inspectPluginArchive(bytes, { ...options, compatibility: { ...options.compatibility, dshVersion: "0.2.0" } }),
  ).rejects.toThrow();
});
const dependency = { kind: "mcp" as const, resourceId: crypto.randomUUID(), versionId: crypto.randomUUID() };
test("records immutable enterprise pins and recursively fingerprints bundled packages", async () => {
  const input = {
    manifest: {
      dependencies: { notes: "^1.0.0" },
      bundledDependencies: ["notes"],
      mothership: { dependencies: [dependency] },
    },
    files: {
      "dist/host.mjs": "export * from 'notes';",
      "node_modules/notes/package.json": JSON.stringify({
        name: "notes",
        version: "1.1.0",
        type: "module",
        exports: "./index.js",
        license: "MIT",
        dependencies: { inner: "1.0.0" },
      }),
      "node_modules/notes/index.js": "export * from 'inner';",
      "node_modules/notes/node_modules/inner/package.json": JSON.stringify({
        name: "inner",
        version: "1.0.0",
        main: "index.js",
      }),
      "node_modules/notes/node_modules/inner/index.js": "exports.x = 2;",
    },
  };
  const { definition } = await inspect(input);
  expect(definition.dependencies).toEqual([dependency]);
  expect(definition.bundledDependencies).toEqual(
    expect.arrayContaining([
      { name: "notes", version: "1.1.0", license: "MIT", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
      { name: "inner", version: "1.0.0", license: null, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]),
  );
  const changed = await inspect({
    ...input,
    files: { ...input.files, "node_modules/notes/index.js": "export const changed = 4;" },
  });
  expect(changed.definition.bundledDependencies.find((p) => p.name === "notes")?.sha256).not.toBe(
    definition.bundledDependencies.find((p) => p.name === "notes")?.sha256,
  );
});
const cases: [string, Parameters<typeof pluginBundle>[0], string][] = [
  ["missing host", { omit: ["dist/host.mjs"] }, "missing-entry"],
  ["missing client", { omit: ["dist/client.js"] }, "missing-entry"],
  ["unbuilt TS", { manifest: { main: "src/index.ts" }, files: { "src/index.ts": "export {}" } }, "missing-entry"],
  ["missing patch", { omit: ["cordis.patch.yml"] }, "missing-entry"],
  ["missing icon", { manifest: { icon: "./absent.png" } }, "missing-entry"],
  ["missing relative import", { files: { "dist/host.mjs": "export * from './absent.mjs'" } }, "missing-entry"],
  [
    "computed dynamic import",
    { files: { "dist/host.mjs": "export const load = name => import(name)" } },
    "open-dependency",
  ],
  ["incompatible DSH", { manifest: { engines: { dsh: "1.x" } } }, "dsh-version"],
  ["invalid package version", { manifest: { version: "1.x" } }, "manifest"],
  ["unknown host peer", { manifest: { peerDependencies: { react: "^19" } } }, "open-dependency"],
  [
    "incompatible host peer",
    { manifest: { peerDependencies: { "@deepseek-ai/cordis": "^3.0.0" } } },
    "open-dependency",
  ],
  ["missing runtime dependency", { manifest: { dependencies: { notes: "1.0.0" } } }, "open-dependency"],
  ["external workspace dependency", { manifest: { dependencies: { notes: "workspace:*" } } }, "open-dependency"],
  ["undeclared static import", { files: { "dist/host.mjs": "import 'unknown-package'" } }, "open-dependency"],
  [
    "unknown client module",
    {
      files: {
        "dist/client.js":
          "window.__ModuleLoader__.load({ id: '@example/workbench-notes', factory(require) { return require('unknown-package') } });",
      },
    },
    "open-dependency",
  ],
  ["installation lifecycle", { manifest: { scripts: { postinstall: "echo forbidden" } } }, "install-script"],
  [
    "nested installation lifecycle",
    {
      files: {
        "node_modules/notes/package.json": JSON.stringify({
          name: "notes",
          version: "1.0.0",
          scripts: { install: "echo forbidden" },
        }),
      },
    },
    "install-script",
  ],
  ["implicit native build", { files: { "binding.gyp": "{}" } }, "install-script"],
  ["system package", { manifest: { name: "@mothership/dsh-resources" } }, "reserved"],
  ["reserved override", { patch: "- id: plugin-manager\n  disabled: true" }, "reserved"],
  [
    "reserved nested row",
    {
      patch:
        "- insert:\n  - name: cordis:group\n    group: true\n    id: notes\n    config:\n    - id: mothership-managed-resources\n      name: notes",
    },
    "reserved",
  ],
  ["external patch entry", { patch: "- insert:\n  - id: foreign\n    name: other-package" }, "open-dependency"],
  [
    "missing version pin",
    { manifest: { mothership: { dependencies: [{ ...dependency, versionId: "latest" }] } } },
    "manifest",
  ],
];
for (const [label, input, code] of cases)
  test("rejects " + label, async () => {
    await expect(inspect(input)).rejects.toMatchObject({ code });
  });

test("reads English metadata through the exported locale path", async () => {
  const result = await inspect({
    manifest: { exports: { ...defaults.exports, "./locale/*.json": "./languages/*.json" } },
    files: { "languages/en.json": JSON.stringify({ meta: { title: "Notes board", description: "Pinned items" } }) },
  });
  expect(result.name).toBe("Notes board");
  expect(result.definition.description).toBe("Pinned items");
});
for (const [label, input, code] of [
  [
    "incomplete unused bundled main",
    {
      files: {
        "node_modules/unused/package.json": JSON.stringify({ name: "unused", version: "1.0.0", main: "missing.js" }),
      },
    },
    "missing-entry",
  ],
  [
    "dependency not declared bundled",
    {
      manifest: { dependencies: { helper: "1.0.0" } },
      files: {
        "node_modules/helper/package.json": JSON.stringify({ name: "helper", version: "1.0.0", main: "index.js" }),
        "node_modules/helper/index.js": "exports.n=1;",
      },
    },
    "open-dependency",
  ],
  ["dangling bundled declaration", { manifest: { bundledDependencies: ["helper"] } }, "open-dependency"],
  [
    "reserved row in replaced group config",
    { patch: "- id: example-group\n  config:\n  - id: plugin-manager\n    name: other" },
    "reserved",
  ],
  ["explicit null enterprise pins", { manifest: { mothership: { dependencies: null } } }, "manifest"],
  ["duplicate enterprise pin", { manifest: { mothership: { dependencies: [dependency, dependency] } } }, "manifest"],
  [
    "self-reported grant",
    { manifest: { mothership: { dependencies: [{ ...dependency, allowed: true }] } } },
    "manifest",
  ],
  [
    "static import from a browser-only host module",
    { files: { "dist/host.mjs": "import 'react'" } },
    "open-dependency",
  ],
  [
    "unmatched exported asset",
    { manifest: { exports: { ...defaults.exports, "./readme": "./missing.md" } } },
    "missing-entry",
  ],
  [
    "packaged npm credentials configuration",
    { files: { ".npmrc": "registry=https://example.invalid" } },
    "sensitive-file",
  ],
] as const)
  test("rejects " + label, async () => {
    await expect(inspect(input)).rejects.toMatchObject({ code });
  });
test("resolves literal package imports and nested CommonJS relative files from the archive", async () => {
  const result = await inspect({
    manifest: { imports: { "#helper": "./dist/helper.cjs" } },
    files: {
      "dist/host.mjs": "import '#helper';",
      "dist/helper.cjs": "require('./constants');",
      "dist/constants.js": "module.exports = 1;",
    },
  });
  expect(result.definition.files.some((f) => f.path === "dist/constants.js")).toBe(true);
});
test("a bundled npm dependency is not an implicit browser ModuleLoader external", async () => {
  await expect(
    inspect({
      manifest: { dependencies: { notes: "1.0.0" }, bundledDependencies: ["notes"] },
      files: {
        "node_modules/notes/package.json": JSON.stringify({ name: "notes", version: "1.0.0", main: "index.js" }),
        "node_modules/notes/index.js": "exports.x=1;",
        "dist/client.js":
          "window.__ModuleLoader__.load({id:'@example/workbench-notes',factory(require){return require('notes')}});",
      },
    }),
  ).rejects.toMatchObject({ code: "open-dependency" });
});

test("missing safe entries identify the file while private or malformed declarations disclose no path", async () => {
  await expect(inspect({ omit: ["dist/client.js"] })).rejects.toMatchObject({
    code: "missing-entry",
    location: "dist/client.js",
  });
  for (const icon of ["../a.png", ".env", "/private/file"]) {
    const error = await inspect({ manifest: { icon } }).catch((error) => error);
    expect(error.code).toBe("missing-entry");
    expect(error.location).toBeUndefined();
  }
});

for (const prefix of ["", "node_modules/notes/"]) {
  test("automatic native build identifies its binding file at " + (prefix || "root"), async () => {
    const path = prefix + "binding.gyp";
    await expect(
      inspect({
        files: {
          ...(prefix && { [prefix + "package.json"]: JSON.stringify({ name: "notes", version: "1.0.0" }) }),
          [path]: "{}",
        },
      }),
    ).rejects.toMatchObject({ code: "install-script", location: path });
  });
}

test("keeps translated fields from exported dictionaries without changing the base inspection", async () => {
  const result = await inspect({
    manifest: { exports: { ...defaults.exports, "./locale/*.json": "./languages/*.json" } },
    files: {
      "languages/en.json": JSON.stringify({ meta: { title: "Notes board", description: "Pinned items" } }),
      "languages/zh.json": JSON.stringify({ meta: { title: "便签板", description: "置顶内容", detail: "docs/README.md" } }),
      "languages/ja.json": JSON.stringify({ meta: { title: "メモ" } }),
      "locale/zh.json": JSON.stringify({ meta: { title: "Not exported" } }),
    },
  });
  expect(result.name).toBe("Notes board");
  expect(result.definition.description).toBe("Pinned items");
  expect(result.definition.localized).toEqual({
    en: { title: "Notes board", description: "Pinned items" },
    zh: { title: "便签板", description: "置顶内容" },
    ja: { title: "メモ" },
  });
});

test("a wildcard export does not require every language file", async () => {
  const result = await inspect({
    manifest: { exports: { ...defaults.exports, "./locale/*.json": "./locale/*.json" } },
    files: { "locale/zh.json": JSON.stringify({ meta: { title: "中文标题" } }) },
  });
  expect(result.name).toBe(name);
  expect(result.definition.localized?.zh).toEqual({ title: "中文标题" });
});

test("does not use a hidden language file when the package limits exports", async () => {
  const result = await inspect({ files: { "locale/zh.json": JSON.stringify({ meta: { title: "Hidden" } }) } });
  expect(result.definition.localized).toBeUndefined();
});
