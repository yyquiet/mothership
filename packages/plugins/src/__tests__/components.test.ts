import { expect, test } from "bun:test";
import { inspectPluginArchive } from "../services/archive";
import { defaults, name, options, pluginBundle } from "./bundle-fixture";

const inspect = async (input: Parameters<typeof pluginBundle>[0] = {}) =>
  (await inspectPluginArchive(await pluginBundle(input), options)).definition;

test("projects only bundle-owned plugin entries, with their exact package, origin and config fingerprint", async () => {
  const definition = await inspect({ patch: JSON.stringify([{ insert: [{ id: "notes", name, config: { language: "zh" } }] }]) });
  expect(definition.components).toMatchObject({ complete: true, items: [{
    id: "notes", name, moduleName: name, packageName: name, packageVersion: "1.2.0", defaultEnabled: true,
    patch: "cordis.patch.yml", entryFile: "dist/host.mjs", configSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  }] });
  expect(definition.components?.items).toHaveLength(1);
});

test("groups do not count, disabled children do count, and a disabled parent controls their default state", async () => {
  const definition = await inspect({ patch: JSON.stringify([{ insert: [{
    id: "notes-group", name: "cordis:group", group: true, disabled: true,
    config: [{ id: "first", name }, { id: "second", name, disabled: true }],
  }] }]) });
  expect(definition.components?.items.map(row => [row.id, row.defaultEnabled])).toEqual([["first", false], ["second", false]]);
  expect(definition.components?.complete).toBe(true);
});

test("conditional defaults remain unknown without executing YAML JavaScript", async () => {
  const definition = await inspect({ patch: `- insert:\n    - id: notes\n      name: ${JSON.stringify(name)}\n      disabled: !!js 'process.platform !== "linux"'\n` });
  expect(definition.components?.items[0]?.defaultEnabled).toBeNull();
});

test("ordered patches update the same stable entry and do not include image profile rows", async () => {
  const definition = await inspect({
    manifest: { dsh: { ...defaults.dsh, bundle: { patch: ["./cordis.patch.yml", "./second.yml"] } } },
    files: { "second.yml": JSON.stringify([{ id: "notes", disabled: true, config: { language: "en" } }, { id: "example-setting", disabled: true }]) },
  });
  expect(definition.components?.items).toHaveLength(1);
  expect(definition.components?.items[0]).toMatchObject({ id: "notes", defaultEnabled: false });
});

test("one npm module can have multiple separately identified component entries", async () => {
  const definition = await inspect({ patch: JSON.stringify([{ insert: [{ id: "one", name }, { id: "two", name }] }]) });
  expect(definition.components?.items.map(row => row.id)).toEqual(["one", "two"]);
});

test("duplicate inserted IDs are refused instead of overwriting the inspector index", async () => {
  await expect(inspect({ patch: JSON.stringify([{ insert: [{ id: "same", name }, { id: "same", name }] }]) }))
    .rejects.toMatchObject({ code: "manifest", diagnostic: { rule: "bundle-duplicate-entry" } });
});

test("missing IDs remain readable but the inventory is explicitly incomplete", async () => {
  const definition = await inspect({ patch: JSON.stringify([{ insert: [{ name }] }]) });
  expect(definition.components).toMatchObject({ complete: false, items: [{ id: null, moduleName: name }] });
});

test("known config-only bundles have an empty complete inventory; only config changes alter the fingerprint", async () => {
  const configOnly = await inspect({ manifest: { exports: undefined, dsh: { bundle: defaults.dsh.bundle } }, omit: ["dist/host.mjs", "dist/client.js"], patch: JSON.stringify([{ id: "example-setting", disabled: true }]) });
  expect(configOnly.components).toEqual({ complete: true, items: [] });
  const one = await inspect({ patch: JSON.stringify([{ insert: [{ id: "notes", name, config: { a: 1 } }] }]) });
  const two = await inspect({ patch: JSON.stringify([{ insert: [{ id: "notes", name, config: { a: 2 } }] }]) });
  expect(one.components?.items[0]?.configSha256).not.toBe(two.components?.items[0]?.configSha256);
});

test("dynamic group membership remains unknown for existing native Bundles", async () => {
  for (const patch of [
    "- insert:\n    - id: dynamic-group\n      name: cordis:group\n      group: true\n      config: !!js '[]'\n",
    "- id: example-group\n  config: !!js '[]'\n",
  ]) expect((await inspect({ patch })).components?.complete).toBe(false);
});
