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
    const app = await releaseRoutes(dir, origin);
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
