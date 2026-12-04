import { execFile } from "node:child_process";
import { constants as F } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { defaultArchiveLimits as limits, inspectPluginArchive } from "@mothership/plugins/inspection";
import { pluginCompatibility } from "../plugin-compatibility.ts";

const run = promisify(execFile);
const directory = F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const validPart = (name) =>
  typeof name === "string" &&
  name.length <= 255 &&
  ![".", "..", ""].includes(name) &&
  !/[\\/:\x00-\x1f\x7f]/.test(name);
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sensitive = (name) =>
  /^(?:\.npmrc|\.pypirc|\.netrc|\.aws|\.ssh|\.gnupg|id_(?:rsa|ecdsa|ed25519)|credentials\.json)$/i.test(name) ||
  (/^\.env(?:$|\.)/i.test(name) && !/^\.env\.(?:example|sample|template)$/i.test(name)) ||
  /\.(?:key|p12|pfx|pem)$/i.test(name);

/** Linux opens children relative to a pinned directory inode. The development fallback verifies each opened ancestor. */
async function atDirectory(path, fn, parentCheck = async () => {}) {
  const handle = await open(path, directory);
  try {
    const stat = await handle.stat();
    const pinned = process.platform === "linux" ? "/proc/self/fd/" + handle.fd : path;
    const check = async () => {
      if (process.platform !== "linux") {
        await parentCheck();
        if (!same(stat, await lstat(path))) fail("source-changed");
      }
    };
    await check();
    return await fn(pinned, check);
  } finally {
    await handle.close();
  }
}

/** Opens a regular file without following links, bounds the read and rejects mutations during the snapshot. */
async function bytesAt(path, max, check) {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > max) fail("unsafe-file");
  const handle = await open(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    await check();
    const stat = await handle.stat();
    if (!same(stat, before) || stat.size !== before.size || stat.nlink !== 1) fail("source-changed");
    const buffer = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const after = await handle.stat();
    if (total !== stat.size || after.ctimeMs !== stat.ctimeMs) fail("source-changed");
    await check();
    return buffer.subarray(0, total);
  } finally {
    await handle.close();
  }
}

/** Copies only ordinary bounded project files into an isolated npm working directory. Development dependencies stay outside. */
async function snapshot(source, dest, check, signal) {
  let entries = 0,
    size = 0;
  const copied = new Set();
  async function copyDir(from, to, verify, depth) {
    if (depth > 48) fail("archive-limit");
    await mkdir(to, { recursive: true });
    for await (const entry of await opendir(from)) {
      signal.throwIfAborted();
      if (++entries > limits.files * 3) fail("archive-limit");
      const name = entry.name;
      if (!validPart(name) || sensitive(name)) fail("sensitive-file");
      if (name === ".git" || name === "node_modules") continue;
      const path = join(from, name),
        target = join(to, name);
      if ((await lstat(path)).isDirectory()) {
        await atDirectory(path, (dir, guard) => copyDir(dir, target, guard, depth + 1), verify);
      } else {
        const data = await bytesAt(path, Math.min(limits.fileBytes, limits.unpackedBytes - size), verify);
        size += data.length;
        await writeFile(target, data, { flag: "wx", mode: (await lstat(path)).mode & 0o111 ? 0o700 : 0o600 });
      }
    }
  }
  // Resolve bundled dependencies from the requesting package through its in-project ancestors, including hoisted copies.
  const queue = [{ parts: [], ancestors: [] }];
  for (let i = 0; i < queue.length; i++) {
    const { parts, ancestors } = queue[i],
      key = parts.join("/");
    if (copied.has(key)) continue;
    copied.add(key);
    if (copied.size > limits.files) fail("archive-limit");
    const manifest = await descend(source, check, parts, async (dir, guard) => {
      await copyDir(dir, join(dest, ...parts), guard, parts.length);
      return JSON.parse((await bytesAt(join(dir, "package.json"), 1024 * 1024, guard)).toString());
    });
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
    if (dependencies.length > limits.files || queue.length > limits.files * 3) fail("archive-limit");
    for (const name of dependencies) {
      if (!packageName.test(name)) fail("open-dependency");
      const parents = [parts, ...ancestors];
      for (const [index, parent] of parents.entries()) {
        const candidate = [...parent, "node_modules", ...name.split("/")];
        try {
          await descend(source, check, candidate, async () => {});
          queue.push({ parts: candidate, ancestors: parents.slice(index) });
          break;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
  }
}

/** Reopens every component relative to the already verified directory. */
function descend(dir, check, parts, fn, i = 0) {
  return i === parts.length
    ? fn(dir, check)
    : atDirectory(join(dir, parts[i]), (child, guard) => descend(child, guard, parts, fn, i + 1), check);
}

function within(base, path) {
  const rel = relative(base, path);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
}

/** Lists explicit workspace projects and native profile bundles, repacking and inspecting the exact bytes on confirmation. */
export function createPackager({
  workspace = "/data/workspace",
  scratch = tmpdir(),
  installed,
  home = "/data/home",
  profile,
  origin,
  fetcher = fetch,
}) {
  async function native() {
    return (await installed()).filter(
      (p) => p.installed && p.availability === "profile" && !p.official && !p.error && packageName.test(p.name),
    );
  }
  async function projects() {
    const out = [];
    await atDirectory(workspace, async (dir, check) => {
      const folders = await opendir(dir);
      let visited = 0;
      for await (const entry of folders) {
        if (++visited > 5000) fail("archive-limit");
        if (
          !entry.isDirectory() ||
          entry.name.startsWith(".") ||
          !validPart(entry.name) ||
          entry.name === "node_modules"
        )
          continue;
        await atDirectory(
          join(dir, entry.name),
          async (child) => {
            const manifest = await lstat(join(child, "package.json")).catch((e) => {
              if (e.code !== "ENOENT") throw e;
            });
            if (manifest?.isFile())
              out.push({ id: "workspace/" + entry.name, label: entry.name, location: "工作台项目" });
          },
          check,
        );
      }
      const rootManifest = await lstat(join(dir, "package.json")).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (rootManifest?.isFile()) out.push({ id: "workspace", label: basename(workspace), location: "工作台项目" });
    });
    for (const row of await native())
      out.push({ id: "installed/" + row.name, label: row.name, location: "已安装原生包" });
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }
  async function withProject(id, fn) {
    if (id === "workspace") return atDirectory(workspace, fn);
    if (typeof id === "string" && id.startsWith("workspace/")) {
      const name = id.slice(10);
      if (!validPart(name) || name.startsWith(".") || name === "node_modules") fail("unknown-project");
      return atDirectory(workspace, (dir, check) => atDirectory(join(dir, name), fn, check));
    }
    const name = typeof id === "string" && id.startsWith("installed/") && id.slice(10);
    if (!name || !packageName.test(name) || !(await native()).some((row) => row.name === name)) fail("unknown-project");
    // pnpm's profile declaration is a symlink into this same node_modules store. Re-open its proven target component by component.
    if (!within(home, profile)) fail("unknown-project");
    return atDirectory(home, (base, check) =>
      descend(base, check, [...relative(home, profile).split("/"), "node_modules"], async (modules, guard) => {
        const root = await realpath(modules),
          target = await realpath(join(modules, name));
        if (!within(root, target)) fail("unknown-project");
        const parts = relative(root, target).split("/");
        return descend(modules, guard, parts, fn);
      }),
    );
  }
  async function build(id, signal = AbortSignal.timeout(120_000)) {
    signal.throwIfAborted();
    const job = join(scratch, randomUUID()),
      stage = join(job, "package");
    await mkdir(job, { mode: 0o700 });
    try {
      await withProject(id, (dir, check) => snapshot(dir, stage, check, signal));
      signal.throwIfAborted();
      // Fixed flags, private cache, no project/user npm config, scripts, registry access or inherited credentials.
      await run(
        "npm",
        [
          "pack",
          "./package",
          "--ignore-scripts",
          "--offline",
          "--workspaces=false",
          "--json",
          "--pack-destination",
          job,
        ],
        {
          cwd: job,
          env: {
            PATH: process.platform === "linux" ? "/usr/local/bin:/usr/bin:/bin" : process.env.PATH,
            HOME: job,
            npm_config_cache: join(job, "cache"),
            npm_config_userconfig: "/dev/null",
            npm_config_globalconfig: join(job, "global.npmrc"),
          },
          signal,
          timeout: 90_000,
          maxBuffer: 4 * 1024 * 1024,
        },
      ).catch(() => fail("pack-failed"));
      const dir = await opendir(job);
      let archive;
      for await (const e of dir) if (e.name.endsWith(".tgz") && e.isFile()) archive = join(job, e.name);
      if (!archive) fail("pack-failed");
      const bytes = await bytesAt(archive, limits.compressedBytes, async () => {});
      const { name, definition } = await inspectPluginArchive(bytes, {
        compatibility: pluginCompatibility,
        dshVersion: pluginCompatibility.dshVersion,
        signal,
      });
      if (id.startsWith("installed/") && definition.packageName !== id.slice(10)) fail("unknown-project");
      return { bytes, preview: { ...definition, name, projectId: id } };
    } finally {
      await rm(job, { recursive: true, force: true });
    }
  }
  async function send(auth, body, signal) {
    if (!uuid.test(auth?.id) || typeof auth.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(auth.token))
      fail("upload-token-invalid");
    const response = await fetcher(new URL("/api/runtime/plugins/uploads/" + auth.id, origin), {
      method: "PUT",
      body,
      signal,
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: "PluginUpload " + auth.token, "Content-Type": "application/gzip" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error("upload-failed"), { status: response.status });
    }
    const result = await response.json();
    if (!uuid.test(result?.id)) fail("upload-unconfirmed");
    return { submissionId: result.id };
  }
  return {
    projects,
    preview: async (id, signal) => (await build(id, signal)).preview,
    async upload(id, expected, auth, signal) {
      const { bytes, preview } = await build(id, signal);
      if (preview.sha256 !== expected?.sha256 || preview.size !== expected?.size) return { changed: preview };
      return send(auth, bytes, signal);
    },
    reconcile: (auth, signal) => send(auth, undefined, signal),
  };
}
