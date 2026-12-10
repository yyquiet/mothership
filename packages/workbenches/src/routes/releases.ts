import { isAbsolute, join } from "node:path";
import { readdir, realpath } from "node:fs/promises";
import { Elysia } from "elysia";
import { z } from "zod";
import { targetOS } from "../../contracts";

const rootPath = "/downloads/local-workbench";
const fileName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const asset = z.object({ url: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive() });
const release = z.object({
  format: z.literal(1), releaseId: z.string().regex(fileName), launcherVersion: z.string(), dshVersion: z.string(),
  nodeVersion: z.string(), pnpmVersion: z.string(), npmRegistry: z.string().url(),
  targets: z.array(z.object({ os: targetOS, arch: z.enum(["arm64", "x64"]), launcher: asset, node: asset, lockfile: asset })).min(1),
});

/** Mounts only the published manifest and its named local artifacts, with no generic file server. */
export async function releaseRoutes(configPath: string, platformOrigin: string) {
  if (!isAbsolute(configPath)) throw new Error("MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR must be absolute");
  const dir = await realpath(configPath);
  async function file(relative: string) {
    const expected = join(dir, relative);
    if (await realpath(expected) !== expected) throw new Error("Release files must be inside the release directory");
    const entry = Bun.file(expected);
    if (!await entry.exists()) throw new Error("Missing local workbench release file");
    return entry;
  }
  async function readManifest(path: string) {
    const manifest = await file(path);
    if (manifest.size > 64 * 1024) throw new Error("Invalid local workbench release manifest");
    const text = await manifest.text();
    return { text, info: release.parse(JSON.parse(text)) };
  }
  const { text: manifestText, info } = await readManifest("v1/release.json");
  const etag = '"' + new Bun.CryptoHasher("sha256").update(manifestText).digest("hex") + '"';
  const scripts = { sh: await file("v1/bootstrap.sh"), ps1: await file("v1/bootstrap.ps1") };
  const published = new Map<string, { file: Bun.BunFile; etag: string }>();
  async function addAssets(info: z.infer<typeof release>) {
    for (const target of info.targets) {
      for (const { url, bytes, sha256 } of [target.node, target.launcher, target.lockfile]) {
        const parsed = new URL(url, platformOrigin);
        const prefix = rootPath + "/releases/" + info.releaseId + "/";
        if (parsed.origin !== platformOrigin) {
          if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw Error("Invalid release mirror origin");
          continue;
        }
        if (parsed.search || parsed.hash || !parsed.pathname.startsWith(prefix)) throw Error("Invalid local release asset path");
        const name = parsed.pathname.slice(prefix.length);
        if (!fileName.test(name)) throw Error("Invalid local release filename");
        const local = await file(join("releases", info.releaseId, name));
        if (local.size !== bytes) throw Error("Local workbench release asset size mismatch");
        published.set(parsed.pathname, { file: local, etag: '"' + sha256 + '"' });
      }
    }
  }
  await addAssets(info);
  // An installer can still hold the previous manifest while a new release is promoted.
  for (const entry of await readdir(join(dir, "releases"), { withFileTypes: true })) {
    if (!entry.isDirectory() || !fileName.test(entry.name) || entry.name === info.releaseId) continue;
    const path = join("releases", entry.name, "release.json");
    if (!await Bun.file(join(dir, path)).exists()) continue;
    const previous = await readManifest(path);
    if (previous.info.releaseId !== entry.name) throw new Error("Release manifest ID does not match its directory");
    await addAssets(previous.info);
  }
  const type = "Content-Type";
  const cache = "Cache-Control";
  const path = rootPath + "/v1";
  return new Elysia({ name: "mothership.local-workbench.releases" })
    .get(path + "/bootstrap.sh", () => new Response(scripts.sh, { headers: { [type]: "text/plain; charset=utf-8", [cache]: "no-cache" } }))
    .get(path + "/bootstrap.ps1", () => new Response(scripts.ps1, { headers: { [type]: "text/plain; charset=utf-8", [cache]: "no-cache" } }))
    .get(path + "/release.json", ({ request }) => {
      const headers = { [type]: "application/json", ETag: etag, [cache]: "no-cache" };
      return request.headers.get("If-None-Match") === etag ? new Response(null, { status: 304, headers }) : new Response(manifestText, { headers });
    })
    .get(rootPath + "/releases/:releaseId/:file", ({ request }) => {
      const entry = published.get(new URL(request.url).pathname);
      if (!entry) return new Response(null, { status: 404 });
      const headers = { [type]: "application/octet-stream", ETag: entry.etag, [cache]: "public, max-age=31536000, immutable", "Accept-Ranges": "bytes" };
      if (request.headers.get("If-None-Match") === entry.etag) return new Response(null, { status: 304, headers });
      const range = request.headers.get("Range");
      if (!range) return new Response(entry.file, { headers });
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const size = entry.file.size;
      const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2] ?? 0));
      const end = !match?.[1] || !match[2] ? size - 1 : Math.min(size - 1, Number(match[2]));
      if (!match || start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      return new Response(entry.file.slice(start, end + 1), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}` } });
    });
}
