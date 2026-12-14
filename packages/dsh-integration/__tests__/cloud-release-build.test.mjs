import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

test("the cloud release carries complete modules and identical inputs give identical bytes", async () => {
  const cli = fileURLToPath(new URL("../image/build/cloud-release.mjs", import.meta.url));
  const scratch = await mkdtemp(join(tmpdir(), "cloud-dsh-build-test-"));
  try {
    for (const directory of ["first", "second"]) {
      const modules = join(scratch, directory, "node_modules");
      const adapter = join(modules, "@deepseek-ai/dsh-llm-pi-ai/src");
      await mkdir(adapter, { recursive: true });
      await writeFile(join(adapter, "config.ts"), "export const resolveProfiles = () => []\n");
      const process = Bun.spawnSync(["node", cli, join(scratch, directory, "release"), modules], {
        cwd: join(scratch, directory), stderr: "pipe",
      });
      expect(process.stderr.toString()).toBe("");
      expect(process.exitCode).toBe(0);
    }
    const first = join(scratch, "first/release");
    const second = join(scratch, "second/release");
    expect((await readdir(first)).sort()).toEqual(["managed.tar.gz", "release.json"]);
    const [bundle, same, descriptor] = await Promise.all([
      readFile(join(first, "managed.tar.gz")), readFile(join(second, "managed.tar.gz")),
      readFile(join(first, "release.json"), "utf8").then(JSON.parse),
    ]);
    expect(bundle.equals(same)).toBe(true);
    expect(descriptor).toEqual({
      format: 1, bootstrapApi: 1, dshVersion: "0.2.2-rc.5",
      bytes: bundle.length, sha256: createHash("sha256").update(bundle).digest("hex"),
    });

    const archive = gunzipSync(bundle);
    const files = new Map();
    let offset = 0;
    while (archive[offset] !== 0) {
      expect(archive.toString("ascii", offset + 257, offset + 262)).toBe("ustar");
      expect(archive[offset + 156]).toBe(48);
      const name = archive.toString("ascii", offset, offset + 100).split("\0")[0];
      const size = Number.parseInt(archive.toString("ascii", offset + 124, offset + 136), 8);
      files.set(name, archive.subarray(offset + 512, offset + 512 + size).toString());
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    expect(archive.subarray(offset).equals(Buffer.alloc(1024))).toBe(true);
    expect([...files.keys()]).toEqual([...files.keys()].sort());
    expect(JSON.parse(files.get("managed.json")).entries.map(entry => entry.path)).toEqual([
      "appearance/host.mjs", "runtime-sync.mjs", "resources/host.mjs", "plugins/host.mjs",
    ]);
    for (const path of ["appearance/host.mjs", "appearance/client.js", "resources/host.mjs",
      "resources/client.js", "plugins/host.mjs", "plugins/client.js", "runtime-sync.mjs",
      "resource-runtime.mjs", "pi-ai-config.mjs", "managed.mjs", "api.mjs", "relay.mjs", "web-session.mjs", "plugin-query.mjs", "managed-overlay.mjs"]) {
      expect(files.get(path)?.length).toBeGreaterThan(0);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
