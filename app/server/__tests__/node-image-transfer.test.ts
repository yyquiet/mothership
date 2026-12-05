import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const id = (bytes: string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const blob = (digest: string) => "blobs/sha256/" + digest.slice(7);

for (const scenario of [
  "index",
  "classic",
  "same",
  "drift",
  "wrong-archive",
  "wrong-node",
  "wrong-layers",
  "missing",
]) {
  test("node image transfer handles " + scenario, async () => {
    const state = await mkdtemp(join(tmpdir(), "ms-transfer-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(state, { recursive: true, force: true }));
    await symlink(join(import.meta.dir, "node-image-docker-fixture.sh"), join(state, "docker"));
    const layers = [id("first layer"), id("second layer")];
    const config = (command: string) =>
      JSON.stringify({
        os: "linux",
        architecture: "arm64",
        rootfs: { type: "layers", diff_ids: layers },
        config: { Cmd: [command] },
      });
    const expected = id(config("approved")),
      other = id(config("different"));
    const actual = scenario === "wrong-archive" ? other : expected;
    const configPath = scenario === "classic" ? actual.slice(7) + ".json" : blob(actual);
    const manifest = JSON.stringify({
      config: { digest: expected },
      layers: layers.map((digest) => ({ digest })),
    });
    const selected = id(manifest);
    const entries = {
      "manifest.json": JSON.stringify([
        { Config: configPath, RepoTags: ["example:trial"], Layers: layers.map(blob) },
      ]),
      "index.json": JSON.stringify({ manifests: [{ digest: selected }] }),
      [blob(selected)]: manifest,
      [configPath]: config(scenario === "wrong-archive" ? "different" : "approved"),
    };
    await Bun.write(join(state, "input.tar"), await new Bun.Archive(entries).blob());
    const source = scenario === "classic" ? expected : id("verified index");
    const run = Bun.spawn(
      [
        "sh",
        join(root, "scripts/transfer-node-image"),
        "test.yaml",
        "node",
        "example:trial",
        source,
        source,
      ],
      {
        env: {
          PATH: state + ":" + process.env.PATH,
          STATE: state,
          SCENARIO: scenario,
          TMPDIR: state,
          SOURCE: source,
          CONFIG: expected,
          SELECTED: selected,
          OTHER: other,
          SHAPE: "linux/arm64 " + JSON.stringify(layers),
          OTHER_SHAPE: "linux/arm64 " + JSON.stringify([...layers].reverse()),
          BUN_BIN: process.execPath,
          CHECKER: join(root, "deploy/image-archive-id.mjs"),
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    const code = await run.exited;
    expect((await readdir(state)).filter((name) => name.startsWith("mothership-image."))).toEqual(
      [],
    );
    expect(code === 0).toBe(["index", "classic", "same"].includes(scenario));
    expect(await Bun.file(join(state, "saved")).exists()).toBe(scenario !== "same");
    expect(await Bun.file(join(state, "loaded")).exists()).toBe(
      !["same", "drift", "wrong-archive"].includes(scenario),
    );
  });
}
