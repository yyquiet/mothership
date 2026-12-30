import { isAbsolute, join } from "node:path";
import { readdir, realpath } from "node:fs/promises";
import { z } from "zod";
import { gt, valid } from "semver";
import { targetOS, type TargetOS } from "../../contracts";

export const rootPath = "/downloads/local-workbench";
const fileName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const asset = z.object({ url: z.string(), sha256: digest, bytes: z.number().int().positive() });
const script = z.strictObject({ bytes: z.int().positive().max(512 * 1024), sha256: digest });
const management = z.strictObject({ format: z.literal(1), cmd: script, sh: script, menu: script });
const runtime = z.strictObject({
  format: z.literal(1), bootstrapApi: z.literal(1), dshVersion: z.string().regex(/^[0-9][a-zA-Z0-9.+-]{0,63}$/),
  sha256: digest, bytes: z.int().positive().max(32 * 1024 * 1024), baseSha256: digest, keyId: digest,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/).refine(value => Buffer.from(value, "base64url").toString("base64url") === value),
  sequence: z.int().positive(), url: z.string(),
});
/** Signed by the release builder. The launcher's pinned public key authenticates the complete descriptor. */
export type LocalRuntimeRelease = z.infer<typeof runtime>;
const release = z.object({
  catalogDigest: digest.optional(), runtime: runtime.optional(), autostart: z.boolean().optional(), management: management.optional(),
  format: z.literal(1), releaseId: z.string().regex(fileName), launcherVersion: z.string(), dshVersion: z.string(),
  nodeVersion: z.string(), pnpmVersion: z.string(), npmRegistry: z.string().url(),
  targets: z.array(z.object({ os: targetOS, arch: z.enum(["arm64", "x64"]), launcher: asset, node: asset, lockfile: asset })).min(1),
});

export interface LauncherRelease {
  version: string;
  systems: TargetOS[];
  autostart: boolean;
  management?: true;
}

/** Only compare known launcher versions. Runtime-only builds also rotate releaseId. */
export function launcherFeatures(release: LauncherRelease | undefined, os: TargetOS, current?: string) {
  if (!release?.systems.includes(os)) return {};
  const installed = valid(current);
  const published = valid(release.version);
  return {
    ...(release.autostart && { canToggleAutostart: true as const }),
    ...(installed && published && gt(published, installed) && { launcherUpdateAvailable: true as const }),
  };
}

/** Verify release metadata and build an allowlist of immutable local artifacts at startup. */
export async function readReleases(configPath: string, platformOrigin: string) {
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
  // The v1 paths are mutable. Keep the verified bytes with this manifest across disk promotions.
  const managerScripts = [];
  if (info.management) {
    for (const [name, key] of [["manage.cmd", "cmd"], ["manage.sh", "sh"], ["manage.mjs", "menu"]] as const) {
      const { bytes, sha256 } = info.management[key];
      const source = await file("v1/" + name);
      if (source.size !== bytes) throw Error("Local workbench management script size mismatch");
      const content = await source.bytes();
      if (content.length !== bytes || new Bun.CryptoHasher("sha256").update(content).digest("hex") !== sha256)
        throw Error("Local workbench management script digest mismatch");
      managerScripts.push({ name, body: new Blob([content]), etag: '"' + sha256 + '"' });
    }
  }
  const published = new Map<string, { file: Bun.BunFile; etag: string }>();
  async function addAssets(info: z.infer<typeof release>) {
    if (info.runtime) {
      const { url, sha256, bytes, dshVersion } = info.runtime;
      if (info.releaseId.length > 100 || url !== rootPath + "/releases/" + info.releaseId + "/runtime.json.gz" || dshVersion !== info.dshVersion)
        throw Error("Local runtime does not match the release");
      const blob = await file(join("releases", info.releaseId, "runtime.json.gz"));
      if (blob.size !== bytes || new Bun.CryptoHasher("sha256").update(await blob.bytes()).digest("hex") !== sha256)
        throw Error("Local runtime size or digest mismatch");
      published.set(url, { file: blob, etag: '"' + sha256 + '"' });
    }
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
        if (!fileName.test(name) || name === "runtime.json.gz") throw Error("Invalid local release filename");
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
  const launcher: LauncherRelease = { version: info.launcherVersion, systems: info.targets.map(target => target.os),
    autostart: info.autostart === true, ...(info.management && { management: true }) };
  return { manifestText, etag, scripts, managerScripts, published, launcher, runtime: info.runtime, dshVersion: info.dshVersion, catalogDigest: info.catalogDigest };
}
