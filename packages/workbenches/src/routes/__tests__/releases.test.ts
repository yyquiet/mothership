import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseRoutes } from "../releases";

const origin = "https://workbench-release.test";
const base = "/downloads/local-workbench";

/** Writes one immutable release manifest exactly as the release builder does. */
async function build(dir: string, releaseId: string, content: string) {
  const assets = join(dir, "releases", releaseId);
  await mkdir(assets, { recursive: true });
  const filename = "launcher.tar.gz";
  const artifact = { url: `${base}/releases/${releaseId}/${filename}`, bytes: content.length,
    sha256: new Bun.CryptoHasher("sha256").update(content).digest("hex") };
  const manifest = { format: 1, releaseId, launcherVersion: "1.0.0", dshVersion: "0.2.2", nodeVersion: "24.24.0",
    pnpmVersion: "11.0.0", npmRegistry: "https://registry.npmmirror.com",
    targets: [{ os: "macos", arch: "arm64", node: artifact, launcher: artifact, lockfile: artifact }],
  };
  await Promise.all([
    writeFile(join(assets, filename), content),
    writeFile(join(assets, "release.json"), JSON.stringify(manifest)),
    writeFile(join(assets, "private.txt"), "not a published asset"),
  ]);
  return { manifest, artifact };
}

test("installers with an older manifest can finish after the next release is promoted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mothership-release-test-"));
  try {
    const previous = await build(dir, "version-1", "old launcher");
    const current = await build(dir, "version-2", "new launcher");
    await mkdir(join(dir, "v1"));
    await Promise.all([
      writeFile(join(dir, "v1/bootstrap.sh"), "#!/bin/sh"),
      writeFile(join(dir, "v1/bootstrap.ps1"), "# Windows"),
      writeFile(join(dir, "v1/release.json"), JSON.stringify(current.manifest)),
    ]);
    const { plugin: app, runtime } = await releaseRoutes(dir, origin);
    expect(runtime).toBeUndefined();
    const get = (path: string, headers?: HeadersInit) => app.handle(new Request(origin + path, { headers }));
    expect(await (await get(base + "/v1/release.json")).json()).toMatchObject({ releaseId: "version-2" });
    expect(await (await get(current.artifact.url)).text()).toBe("new launcher");
    expect(await (await get(previous.artifact.url)).text()).toBe("old launcher");
    const range = await get(previous.artifact.url, { Range: "bytes=4-11" });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("launcher");
    expect((await get(base + "/releases/version-1/private.txt")).status).toBe(404);
    expect((await get(base + "/releases/version-1/release.json")).status).toBe(404);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("only a bounded runtime pinned to the current release is recommended and served", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mothership-runtime-test-"));
  try {
    const { manifest, artifact } = await build(dir, "current", "runtime");
    const runtime = { ...artifact, url: base + "/releases/current/runtime.json.gz", format: 1, bootstrapApi: 1,
      dshVersion: manifest.dshVersion, baseSha256: "a".repeat(64), keyId: "b".repeat(64), sequence: 1,
      signature: Buffer.alloc(64).toString("base64url") } as const;
    await mkdir(join(dir, "v1"));
    const descriptor = (patch: object) => writeFile(join(dir, "v1/release.json"), JSON.stringify({ ...manifest, runtime: { ...runtime, ...patch } }));
    await Promise.all([descriptor({}), writeFile(join(dir, "v1/bootstrap.sh"), "sh"), writeFile(join(dir, "v1/bootstrap.ps1"), "ps"),
      writeFile(join(dir, "releases/current/runtime.json.gz"), "runtime")]);
    const previous = await build(dir, "old", "old runtime");
    const prior = { ...runtime, ...previous.artifact, url: base + "/releases/old/runtime.json.gz" };
    await writeFile(join(dir, "releases/old/runtime.json.gz"), "old runtime");
    await writeFile(join(dir, "releases/old/release.json"), JSON.stringify({ ...previous.manifest, runtime: prior }));
    const releases = await releaseRoutes(dir, origin);
    expect(releases.runtime).toEqual(runtime);
    expect(await (await releases.plugin.handle(new Request(origin + prior.url))).text()).toBe("old runtime");
    const result = await releases.plugin.handle(new Request(origin + runtime.url));
    expect(result.headers.get("etag")).toBe('"' + runtime.sha256 + '"');
    expect(await result.text()).toBe("runtime");
    for (const patch of [{ bytes: 8 }, { sha256: "c".repeat(64) }, { keyId: null }, { signature: "bad" }, { sequence: 0 },
      { sequence: Number.MAX_SAFE_INTEGER + 1 }, { dshVersion: "2.0" }, { url: origin + runtime.url }, { url: artifact.url },
      { extra: true }]) {
      await descriptor(patch);
      await expect(releaseRoutes(dir, origin)).rejects.toThrow();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
