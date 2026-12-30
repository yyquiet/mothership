import { expect, test } from "bun:test";
import { inspectPluginArchive, readPluginArchive } from "../services/archive";
import { defaults, options, pluginBundle } from "./bundle-fixture";

const target = { packageName: "@team/contract-review", packageVersion: "1.0.0", description: "Contract review" };
async function source(pkg: string, id: string, extra: Parameters<typeof pluginBundle>[0] = {}) {
  return { projectId: "workspace/" + id, bytes: await pluginBundle({
    ...extra, manifest: { name: pkg, version: "1.0.0", exports: { ".": "./dist/host.mjs" }, dsh: { bundle: defaults.dsh.bundle }, ...extra.manifest },
    omit: ["dist/client.js", ...(extra.omit ?? [])], patch: extra.patch ?? JSON.stringify([{ insert: [{ id, name: pkg }] }]),
  }) };
}
async function api() {
  const module = await import("../../composition").catch(() => null);
  expect(typeof module?.composePluginBundle).toBe("function");
  return module!;
}

test("combines real built sources into one deterministic native bundle with exact component metadata", async () => {
  const sources = [await source("@local/reader", "reader"), await source("@local/risk", "risk")];
  const { composePluginBundle } = await api();
  const first = await composePluginBundle({ sources, target }, options);
  const second = await composePluginBundle({ sources, target }, options);
  expect(first.preview.sha256).toBe(second.preview.sha256);
  expect(first.preview.packageName).toBe(target.packageName);
  expect(first.preview.components?.items.map(row => row.id)).toEqual(["reader", "risk"]);
  expect(first.preview.composition?.map(row => row.projectId)).toEqual(["workspace/reader", "workspace/risk"]);
  const checked = await inspectPluginArchive(first.bytes, options);
  expect(checked.definition.bundledDependencies.map(row => row.name).sort()).toEqual(["@local/reader", "@local/risk"]);
  expect(checked.definition.composition).toEqual(first.preview.composition);
  const { files } = await readPluginArchive(first.bytes, {});
  expect(files.has("node_modules/@local/reader/dist/host.mjs")).toBe(true);
  expect(files.get("cordis.patch.yml")?.bytes.toString()).toContain("@local/risk");
});

test("selects multiple or individual entries and preserves their parent groups and disabled defaults", async () => {
  const pkg = "@local/reader", built = await source(pkg, "reader", { patch: JSON.stringify([{ insert: [{ id: "group", name: "cordis:group", group: true, disabled: true,
    config: [{ id: "first", name: pkg }, { id: "second", name: pkg }] }] }]) });
  const { inspectCompositionSource, composePluginBundle } = await api();
  const inspected = await inspectCompositionSource(built, options);
  expect(inspected.components.items.map(row => row.id)).toEqual(["first", "second"]);
  expect(inspected.selectionMode).toBe("entries");
  const result = await composePluginBundle({ sources: [{ ...built, entryIds: ["second"] }], target }, options);
  expect(result.preview.components?.items.map(row => [row.id, row.defaultEnabled])).toEqual([["second", false]]);
});

test("does not reject missing source-local runtime files if another selected source provides that dependency", async () => {
  const shared = await source("@local/shared", "shared"), consumer = await source("@local/consumer", "consumer", {
    manifest: { dependencies: { "@local/shared": "1.0.0" }, bundledDependencies: ["@local/shared"] },
    files: { "dist/host.mjs": "export * from '@local/shared';" },
  });
  const { composePluginBundle } = await api();
  const result = await composePluginBundle({ sources: [consumer, shared], target }, options);
  expect(result.preview.components?.items).toHaveLength(2);
  await expect(composePluginBundle({ sources: [consumer], target }, options)).rejects.toMatchObject({ issues: expect.arrayContaining([
    expect.objectContaining({ diagnostic: expect.objectContaining({ rule: "missing-dependency" }) }),
  ]) });
});

test("same-name packages with conflicting bytes never overwrite each other", async () => {
  const one = await source("@local/reader", "one"), two = await source("@local/reader", "two", { files: { "dist/host.mjs": "export function apply(){return 2;}" } });
  const { composePluginBundle } = await api();
  await expect(composePluginBundle({ sources: [one, two], target }, options)).rejects.toMatchObject({
    issues: expect.arrayContaining([expect.objectContaining({ scope: "bundle", diagnostic: expect.objectContaining({ rule: "composition-package-conflict" }) })]),
  });
});

test("conflicting entry IDs and enterprise pins are blocked with actionable bundle diagnoses", async () => {
  const { composePluginBundle } = await api();
  await expect(composePluginBundle({ sources: [await source("@local/reader", "same"), { ...await source("@local/risk", "same"), projectId: "workspace/other" }], target }, options))
    .rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ diagnostic: expect.objectContaining({ rule: "bundle-duplicate-entry" }) })]) });
  const resourceId = crypto.randomUUID();
  const sources = await Promise.all(["reader", "risk"].map(id => source("@local/" + id, id, { manifest: { mothership: { dependencies: [{ kind: "mcp", resourceId, versionId: crypto.randomUUID() }] } } })));
  await expect(composePluginBundle({ sources, target }, options)).rejects.toMatchObject({ issues: expect.arrayContaining([
    expect.objectContaining({ diagnostic: expect.objectContaining({ rule: "composition-resource-conflict" }) }),
  ]) });
});

test("identical fixed enterprise dependencies are collected once into the root publication", async () => {
  const dependency = { kind: "mcp" as const, resourceId: crypto.randomUUID(), versionId: crypto.randomUUID() };
  const sources = await Promise.all(["reader", "risk"].map(id => source("@local/" + id, id, { manifest: { mothership: { dependencies: [dependency] } } })));
  const { composePluginBundle } = await api();
  expect((await composePluginBundle({ sources, target }, options)).preview.dependencies).toEqual([dependency]);
});

test("source errors retain the correct local project and do not expose arbitrary thrown fields", async () => {
  const broken = await source("@local/broken", "broken", { omit: ["cordis.patch.yml"] });
  const { composePluginBundle } = await api();
  const error = await composePluginBundle({ sources: [await source("@local/good", "good"), broken], target }, options).catch(error => error);
  expect(error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ projectId: "workspace/broken", scope: "source" })]));
  expect(JSON.stringify(error.issues)).not.toContain("stack");
});

test("rejects unknown selections, unsafe project hints and aggregate archive limits", async () => {
  const { composePluginBundle, inspectCompositionSource } = await api(), built = await source("@local/reader", "reader");
  await expect(composePluginBundle({ sources: [{ ...built, entryIds: ["not-there"] }], target }, options)).rejects.toThrow();
  await expect(inspectCompositionSource({ ...built, projectId: "workspace/../secret" }, options)).rejects.toThrow();
  await expect(composePluginBundle({ sources: [built], target }, { ...options, limits: { compressedBytes: 20, unpackedBytes: 1024, fileBytes: 1024, files: 20 } })).rejects.toThrow();
  await expect(composePluginBundle({ sources: [built], target }, { ...options, signal: AbortSignal.abort() })).rejects.toThrow();
});

test("Client providers supplied by a second source are validated only in the final active graph", async () => {
  const make = async (pkg: string, needs: string[], disabled = false) => ({ projectId: "workspace/" + pkg,
    bytes: await pluginBundle({ manifest: { name: pkg, version: "1.0.0", exports: defaults.exports,
      dsh: { bundle: defaults.dsh.bundle, client: { platform: "web", inject: needs } },
      dependencies: Object.fromEntries(needs.map(name => [name, "1.0.0"])), bundledDependencies: needs },
      patch: JSON.stringify([{ insert: [{ id: pkg, name: pkg, disabled }] }]),
      files: { "dist/client.js": `window.__ModuleLoader__.load({id:${JSON.stringify(pkg)},factory:load=>{${needs.map(name => `load(${JSON.stringify(name)});`).join("")}return {apply(){}}}});` },
    }) });
  const { composePluginBundle, inspectCompositionSource } = await api();
  const consumer = await make("consumer", ["provider"]), provider = await make("provider", []);
  expect((await inspectCompositionSource(consumer, options)).components.items[0]?.id).toBe("consumer");
  expect((await composePluginBundle({ sources: [consumer, provider], target }, options)).preview.components?.items).toHaveLength(2);
  await expect(composePluginBundle({ sources: [consumer, await make("provider", [], true)], target }, options)).rejects.toMatchObject({ code: "open-dependency" });
});

test("a final graph failure points to the original source-relative file for Agent remediation", async () => {
  const built = await source("@local/reader", "reader", { files: { "dist/host.mjs": "import './missing.mjs';\nexport function apply(){}" } });
  const { composePluginBundle } = await api();
  const failure = await composePluginBundle({ sources: [built], target }, options).catch(error => error);
  expect(failure.issues).toEqual(expect.arrayContaining([expect.objectContaining({ scope: "source", projectId: "workspace/reader",
    diagnostic: expect.objectContaining({ file: "dist/host.mjs", rule: "missing-file" }) })]));
});

test("a composed patch entry refusal retains its exact rule and position through the public issue projection", async () => {
  const built = await source("@local/reader", "reader", {
    manifest: { dsh: { bundle: { patch: "./patch.json" } } },
    files: { "patch.json": '[{ "insert": [\n  { "id": "driver", "name": "./dist/host.mjs" }\n] }]' },
  });
  const { composePluginBundle } = await api();
  const failure = await composePluginBundle({ sources: [built], target }, options).catch(error => error);
  expect(failure.issues).toEqual(expect.arrayContaining([expect.objectContaining({
    scope: "source", projectId: "workspace/reader",
    diagnostic: expect.objectContaining({ rule: "invalid-patch-module", file: "patch.json", reference: "./dist/host.mjs", line: 2, column: 29 }),
  })]));
});

test("an unselected invalid entry does not prevent composing another valid component from the same source", async () => {
  const built = await source("@local/reader", "mixed", { patch: JSON.stringify([{ insert: [
    { id: "good", name: "@local/reader" }, { id: "bad", name: "./dist/host.mjs" },
  ] }]) });
  const { composePluginBundle, inspectCompositionSource } = await api();
  expect((await inspectCompositionSource(built, options)).components.items.map(row => row.id)).toEqual(["good", "bad"]);
  const valid = await composePluginBundle({ sources: [{ ...built, entryIds: ["good"] }], target }, options);
  expect(valid.preview.components?.items.map(row => row.id)).toEqual(["good"]);
  await expect(composePluginBundle({ sources: [{ ...built, entryIds: ["bad"] }], target }, options)).rejects.toMatchObject({
    issues: [expect.objectContaining({ scope: "source", projectId: "workspace/mixed", packageName: "@local/reader",
      diagnostic: expect.objectContaining({ rule: "invalid-patch-module", file: "cordis.patch.yml" }) })],
  });
});

test("a consumer need not predeclare bundling when its dependency is supplied by another chosen source", async () => {
  const { inspectCompositionSource, composePluginBundle } = await api();
  const consumer = await source("@local/consumer", "consumer", { manifest: { dependencies: { "@local/provider": "1.0.0" } }, files: { "dist/host.mjs": "export * from '@local/provider';" } });
  expect((await inspectCompositionSource(consumer, options)).selectionMode).toBe("entries");
  expect((await composePluginBundle({ sources: [consumer, await source("@local/provider", "provider")], target }, options)).preview.components?.items).toHaveLength(2);
  await expect(composePluginBundle({ sources: [consumer], target }, options)).rejects.toMatchObject({ code: "open-dependency" });
});

test("same-source insert operations targeting an earlier group remain an indivisible native sequence", async () => {
  const { inspectCompositionSource, composePluginBundle } = await api();
  const built = await source("@local/reader", "reader", { patch: JSON.stringify([{ insert: [{ id: "group", name: "cordis:group", group: true, config: [] }] }, { id: "group", insert: [{ id: "reader", name: "@local/reader" }] }]) });
  expect((await inspectCompositionSource(built, options)).selectionMode).toBe("whole");
  expect((await composePluginBundle({ sources: [{ ...built, entryIds: ["reader"] }], target }, options)).preview.components?.items[0]?.id).toBe("reader");
});

test("an edited existing Bundle cannot reuse a recipe that omits its newly declared entries", async () => {
  const { composePluginBundle } = await api();
  const result = await composePluginBundle({ sources: [await source("@local/reader", "reader")], target }, options);
  const archive = await readPluginArchive(result.bytes, {});
  const entries = Object.fromEntries([...archive.files].map(([path, file]) => ["package/" + path, file.bytes]));
  entries["package/cordis.patch.yml"] = Buffer.from(archive.files.get("cordis.patch.yml")!.bytes.toString() + "\n- insert:\n    - id: added\n      name: '@local/reader'\n");
  const edited = new Uint8Array(await (await new Bun.Archive(entries, {compress:"gzip"}).blob()).arrayBuffer());
  const checked = await inspectPluginArchive(edited, options);
  expect(checked.definition.components?.items.map(row=>row.id)).toEqual(["reader","added"]);
  expect(checked.definition.composition).toBeUndefined();
});

test("a recipe is not reusable when manual dynamic group additions make its member inventory incomplete", async () => {
  const { composePluginBundle } = await api();
  const result = await composePluginBundle({ sources: [await source("@local/reader", "reader")], target }, options);
  const archive = await readPluginArchive(result.bytes, {});
  const entries = Object.fromEntries([...archive.files].map(([path, file]) => ["package/" + path, file.bytes]));
  entries["package/cordis.patch.yml"] = Buffer.from(archive.files.get("cordis.patch.yml")!.bytes.toString() + "\n- insert:\n    - id: dynamic\n      name: cordis:group\n      group: true\n      config: !!js '[]'\n");
  const edited = new Uint8Array(await (await new Bun.Archive(entries, {compress:"gzip"}).blob()).arrayBuffer());
  const checked = await inspectPluginArchive(edited, options);
  expect(checked.definition.components?.complete).toBe(false);
  expect(checked.definition.composition).toBeUndefined();
});

test("composition preserves missing engines and reports nested source display warnings", async () => {
  const built = await source("from-workspace", "from-workspace", { manifest: { engines: undefined, icon: "./missing.svg" } });
  const { composePluginBundle } = await api();
  const { bytes, preview } = await composePluginBundle({ sources: [built], target }, options);
  const { files } = await readPluginArchive(bytes, {});
  expect(JSON.parse(files.get("node_modules/from-workspace/package.json")!.bytes.toString())).not.toHaveProperty("engines");
  expect(preview.inspectionWarnings).toEqual([{ rule: "invalidIcon", file: "node_modules/from-workspace/missing.svg" }]);
});
