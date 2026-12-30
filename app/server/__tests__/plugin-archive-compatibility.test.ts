import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { inspectPluginArchive } from "@mothership/plugins";

test("the checked distribution is the one exercised by the pinned native Plugin Manager probe", async () => {
  // The same plain-JS fixture also runs in the pinned Node-only image.
  const fixture = new URL("../../../packages/dsh-integration/__tests__/plugin-bundle-fixture.mjs", import.meta.url);
  const { packBundle }: { packBundle: (directory: string) => Promise<string> } = await import(fixture.href);
  const directory = await mkdtemp(join(tmpdir(), "mothership-plugin-archive-"));
  try {
    const file = Bun.file(await packBundle(directory));
    const result = await inspectPluginArchive(file.stream(), {
      dshVersion: pluginCompatibility.dshVersion,
      compatibility: pluginCompatibility,
    });
    expect(result.definition.packageName).toBe("@mothership/dsh-plugin-manager-probe");
    expect(result.definition.bundledDependencies).toEqual([
      {
        name: "mothership-bundled-probe-marker",
        version: "1.0.0",
        license: null,
        sha256: "fa1fba0709c6f4512117fc036a5e50fe03f85065e678eab855156dfd2711d52b",
      },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the native browser fixture ships the actual automatic-JSX build", async () => {
  const { transform } = await import("esbuild");
  const root = new URL("../../../packages/dsh-integration/__tests__/", import.meta.url);
  const source = await Bun.file(new URL("plugin-probe-panel.jsx", root)).text();
  const built = await transform(source, {
    loader: "jsx",
    jsx: "automatic",
    format: "cjs",
    target: "es2022",
    legalComments: "none",
  });
  expect(await Bun.file(new URL("plugin-probe-panel.cjs", root)).text()).toBe(built.code);
});

test("submission accepts native sharp entries only for the server architecture", async () => {
  const name = "@example/resize";
  const inspect = async (peer: string, spec: string) => {
    const archive = new Bun.Archive({
      "package/package.json": JSON.stringify({
        name, version: "1.0.0", type: "module", main: "host.mjs",
        peerDependencies: { [peer]: "^0.35.5" }, dsh: { bundle: { patch: "patch.yml" } },
      }),
      "package/host.mjs": "import " + JSON.stringify(spec) + "; export function apply() {}",
      "package/patch.yml": JSON.stringify([{ insert: [{ id: "resize", name }] }]),
    }, { compress: "gzip" });
    return inspectPluginArchive((await archive.blob()).stream(), {
      dshVersion: pluginCompatibility.dshVersion, compatibility: pluginCompatibility,
    });
  };
  await expect(inspect("sharp", "sharp")).resolves.toBeDefined();
  const native = pluginCompatibility.hostPeers["@img/sharp-linux-x64"] ? "@img/sharp-linux-x64" : "@img/sharp-linux-arm64";
  await expect(inspect(native, native + "/sharp.node")).resolves.toBeDefined();
  await expect(inspect(native, native + "/absent")).rejects.toMatchObject({ code: "open-dependency" });
  for (const peer of ["@img/sharp-linux-arm64", "@img/sharp-linux-x64", "@img/sharp-darwin-arm64"].filter(name => name !== native))
    await expect(inspect(peer, peer + "/sharp.node")).rejects.toMatchObject({
      code: "open-dependency", diagnostic: { rule: "host-module-unavailable" },
    });
});
