import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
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
    const descriptor = (patch: object) => writeFile(join(dir, "v1/release.json"), JSON.stringify({ ...manifest, catalogDigest: "e".repeat(64), runtime: { ...runtime, ...patch } }));
    await Promise.all([descriptor({}), writeFile(join(dir, "v1/bootstrap.sh"), "sh"), writeFile(join(dir, "v1/bootstrap.ps1"), "ps"),
      writeFile(join(dir, "releases/current/runtime.json.gz"), "runtime")]);
    const previous = await build(dir, "old", "old runtime");
    const prior = { ...runtime, ...previous.artifact, url: base + "/releases/old/runtime.json.gz" };
    await writeFile(join(dir, "releases/old/runtime.json.gz"), "old runtime");
    await writeFile(join(dir, "releases/old/release.json"), JSON.stringify({ ...previous.manifest, runtime: prior }));
    const releases = await releaseRoutes(dir, origin);
    expect(releases.runtime).toEqual(runtime);
    expect(releases.catalogDigest).toBe("e".repeat(64));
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

const managerScripts = {
  "manage.cmd": "@echo off\r\necho 管理\r\n",
  "manage.sh": "#!/bin/sh\necho 连接\n",
  "manage.mjs": "export const menu = '工作台';\n",
};
function descriptor(content: string) {
  return { bytes: Buffer.byteLength(content), sha256: new Bun.CryptoHasher("sha256").update(content).digest("hex") };
}
const management = { format: 1, cmd: descriptor(managerScripts["manage.cmd"]), sh: descriptor(managerScripts["manage.sh"]),
  menu: descriptor(managerScripts["manage.mjs"]) };

async function prepareManager(dir: string) {
  const { manifest } = await build(dir, "current", "launcher");
  const v1 = join(dir, "v1");
  await mkdir(v1);
  await Promise.all(Object.entries({ ...managerScripts, "bootstrap.sh": "sh", "bootstrap.ps1": "ps", "manage.private": "private" })
    .map(([name, content]) => writeFile(join(v1, name), content)));
  return (info?: object) => writeFile(join(v1, "release.json"), JSON.stringify({ ...manifest, management: info }));
}

test("only a current management declaration publishes the three verified scripts and their ETags", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mothership-manager-test-"));
  try {
    const publish = await prepareManager(dir);
    const previous = await build(dir, "old", "old launcher");
    await writeFile(join(dir, "releases/old/release.json"), JSON.stringify({ ...previous.manifest,
      management: { ...management, menu: descriptor("old menu") } }));
    const get = (name: string, etag?: string) => new Request(origin + base + "/v1/" + name,
      { headers: etag ? { "If-None-Match": etag } : {} });
    await publish();
    const legacy = await releaseRoutes(dir, origin);
    expect(legacy.launcher.management).toBeUndefined();
    for (const name of Object.keys(managerScripts)) expect((await legacy.plugin.handle(get(name))).status).toBe(404);
    const oldETag = (await legacy.plugin.handle(get("release.json"))).headers.get("etag")!;

    await publish(management);
    const { plugin, launcher } = await releaseRoutes(dir, origin);
    const manifest = await plugin.handle(get("release.json", oldETag));
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toMatchObject({ management });
    expect((await plugin.handle(get("release.json", manifest.headers.get("etag")!))).status).toBe(304);
    expect((await plugin.handle(get("manage.private"))).status).toBe(404);
    for (const [name, content] of Object.entries(managerScripts)) {
      // A promotion on disk must not mix the new bytes with an already published manifest.
      await writeFile(join(dir, "v1", name), "replacement");
      const result = await plugin.handle(get(name, '"old"'));
      expect(result.status).toBe(200);
      expect(await result.text()).toBe(content);
      expect(result.headers.get("cache-control")).toBe("no-cache");
      expect(result.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(result.headers.get("x-content-type-options")).toBe("nosniff");
      const etag = '"' + descriptor(content).sha256 + '"';
      expect(result.headers.get("etag")).toBe(etag);
      const cached = await plugin.handle(get(name, etag));
      expect(cached.status).toBe(304);
      expect(cached.headers.get("etag")).toBe(etag);
      expect(await cached.text()).toBe("");
      expect((await plugin.handle(get(name, '"old", W/' + etag))).status).toBe(304);
    }
    expect(launcher.management).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("management rejects incomplete descriptors, arbitrary paths, oversized or mismatched bytes and symlinks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mothership-manager-test-"));
  try {
    const publish = await prepareManager(dir);
    for (const patch of [{ format: 2 }, { cmd: undefined }, { sh: { ...management.sh, url: "manage.private" } },
      { menu: { ...management.menu, bytes: management.menu.bytes - 1 } }, { cmd: { ...management.cmd, sha256: "a".repeat(64) } },
      { sh: { ...management.sh, sha256: management.sh.sha256.toUpperCase() } }]) {
      await publish({ ...management, ...patch });
      await expect(releaseRoutes(dir, origin)).rejects.toThrow();
    }
    const menu = join(dir, "v1/manage.mjs");
    const limit = "x".repeat(512 * 1024);
    await writeFile(menu, limit);
    await publish({ ...management, menu: descriptor(limit) });
    expect((await releaseRoutes(dir, origin)).launcher.management).toBe(true);
    const oversized = limit + "x";
    await writeFile(menu, oversized);
    await publish({ ...management, menu: descriptor(oversized) });
    await expect(releaseRoutes(dir, origin)).rejects.toThrow();
    await publish(management);
    await rm(menu);
    await expect(releaseRoutes(dir, origin)).rejects.toThrow();
    await writeFile(join(dir, "private"), managerScripts["manage.mjs"]);
    await symlink("../private", menu);
    await expect(releaseRoutes(dir, origin)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
