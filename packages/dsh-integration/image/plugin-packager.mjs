import { pluginReason } from "./plugins/failures.mjs";
import { execFile } from "node:child_process";
import { constants as F } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { basename, join, relative, isAbsolute, sep, dirname, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { defaultArchiveLimits, inspectPluginArchive, validName, validVersion } from "@mothership/plugins/inspection";
import { isSensitivePluginPath, publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { publicPluginDiagnostic } from "@mothership/plugins/diagnostics";
import { composePluginBundle, inspectCompositionSource, PluginCompositionError } from "@mothership/plugins/composition";
import { pluginCompatibility } from "../plugin-compatibility.ts";
import { apiData, apiError, requestTrace } from "./api.mjs";
import { readPluginGit } from "./plugin-git.mjs";
import { sourceRepository } from "@mothership/plugins/source-code";

const run = promisify(execFile);
const directory = F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const validPart = (name) =>
  typeof name === "string" &&
  name.length <= 255 &&
  ![".", "..", ""].includes(name) &&
  // oxlint-disable-next-line no-control-regex -- 拒绝包名中的控制字符。
  !/[\\/:\x00-\x1f\x7f]/.test(name);
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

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
async function fileSnapshot(path, max, check, proveLink) {
  const before = await lstat(path);
  if (!before.isFile() || (before.nlink !== 1 && !proveLink)) fail("unsafe-file");
  if (before.size > max) fail("archive-limit");
  const handle = await open(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    await check();
    const stat = await handle.stat();
    if (!same(stat, before) || stat.size !== before.size || stat.nlink !== before.nlink) fail("source-changed");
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
    const bytes = buffer.subarray(0, total);
    if (stat.nlink !== 1 && !(await proveLink(bytes, stat))) fail("unsafe-file");
    return { bytes, stat };
  } finally {
    await handle.close();
  }
}

/** Read the manifest before enumerating the selected directory. These same bytes drive dependency selection and npm. */
async function packageManifest(dir, check, root, proveLink) {
  const path = join(dir, "package.json");
  let file;
  try {
    file = await fileSnapshot(path, 1024 * 1024, check, proveLink);
  } catch (error) {
    if (error.code === "ENOENT") fail(root ? "unknown-project" : "open-dependency");
    throw error;
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
  } catch {
    fail("manifest");
  }
  if (
    !validName(manifest?.name) ||
    !validVersion(manifest?.version) ||
    (root && (!manifest.dsh?.bundle || typeof manifest.dsh.bundle !== "object" || Array.isArray(manifest.dsh.bundle)))
  )
    fail("manifest");
  const engines = manifest.engines;
  if (root && (engines === undefined || (engines && typeof engines === "object" && !Array.isArray(engines) && !Object.hasOwn(engines, "dsh")))) {
    // Authoring targets this pinned DSH. Add its exact range only to the frozen distribution, preserving the source bytes/stat.
    manifest = { ...manifest, engines: { ...engines, dsh: pluginCompatibility.dshVersion } };
    file = { ...file, bytes: Buffer.from(JSON.stringify(manifest) + "\n") };
  }
  return { ...file, manifest };
}

/** Copies only ordinary bounded project files into an isolated npm working directory. Development dependencies stay outside. */
async function snapshot(source, dest, check, signal, limits, proveLink) {
  let entries = 0,
    size = 0;
  const copied = new Set();
  async function stageFile(file, target) {
    size += file.bytes.length;
    if (size > limits.unpackedBytes) fail("archive-limit");
    await writeFile(target, file.bytes, { flag: "wx", mode: file.stat.mode & 0o111 ? 0o700 : 0o600 });
  }
  async function copyDir(from, to, verify, depth, manifest) {
    if (depth > 48) fail("archive-limit");
    await mkdir(to, { recursive: true });
    if (manifest) await stageFile(manifest, join(to, "package.json"));
    for await (const entry of await opendir(from)) {
      signal.throwIfAborted();
      if (++entries > limits.files * 3) fail("archive-limit");
      const name = entry.name;
      if (!validPart(name) || isSensitivePluginPath(join(relative(dest, to), name).split(sep).join("/"))) fail("sensitive-file");
      if ((manifest && name === "package.json") || name === ".git" || name === "node_modules") continue;
      const path = join(from, name),
        target = join(to, name);
      if ((await lstat(path)).isDirectory()) {
        await atDirectory(path, (dir, guard) => copyDir(dir, target, guard, depth + 1), verify);
      } else {
        const file = await fileSnapshot(path, Math.min(limits.fileBytes, limits.unpackedBytes - size), verify, proveLink);
        await stageFile(file, target);
      }
    }
  }
  // Resolve bundled dependencies from the requesting package through its in-project ancestors, including hoisted copies.
  let identity;
  const queue = [{ parts: [], ancestors: [] }];
  for (let i = 0; i < queue.length; i++) {
    const { parts, ancestors } = queue[i],
      key = parts.join("/");
    if (copied.has(key)) continue;
    copied.add(key);
    if (copied.size > limits.files) fail("archive-limit");
    const manifest = await descend(source, check, parts, async (dir, guard) => {
      const file = await packageManifest(dir, guard, parts.length === 0, proveLink);
      await copyDir(dir, join(dest, ...parts), guard, parts.length, file);
      const current = await lstat(join(dir, "package.json")).catch((error) => {
        if (error.code === "ENOENT") fail("source-changed");
        throw error;
      });
      if (!same(file.stat, current) || file.stat.ctimeMs !== current.ctimeMs || file.stat.size !== current.size)
        fail("source-changed");
      return file.manifest;
    });
    if (!parts.length) identity = { name: manifest.name, version: manifest.version };
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
    if (dependencies.length > limits.files || queue.length > limits.files * 3) fail("archive-limit");
    for (const name of dependencies) {
      if (!validName(name)) fail("open-dependency");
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
  return identity;
}

/** Reopens every component relative to the already verified directory. */
function descend(dir, check, parts, fn, i = 0) {
  return i === parts.length
    ? fn(dir, check)
    : atDirectory(join(dir, parts[i]), (child, guard) => descend(child, guard, parts, fn, i + 1), check);
}

function within(base, path) {
  const rel = relative(base, path);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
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
  authorizeRead,
  readLimits = async () => defaultArchiveLimits,
}) {
  async function native() {
    return (await installed()).filter(
      (p) => p.installed && p.availability === "profile" && !p.official && !p.error && validName(p.name),
    );
  }
  const directoryRefs = new Map([
    ['home', { root: home, parts: [], name: '用户目录', parentId: null }],
    ['workspace', { root: workspace, parts: [], name: '工作区', parentId: null }],
  ]);
  const directoryIds = new Map(), projectRefs = new Map(), projectIds = new Map(), unavailableProjects = new Map();
  const allowedFolder = name => validPart(name) && name !== '.git' && name !== 'node_modules' && !isSensitivePluginPath(name);
  function issueDirectory(ref, name, parentId) {
    const parts = [...ref.parts, name], key = ref.root + '/' + parts.join('/');
    let id = directoryIds.get(key);
    if (!id) {
      if (directoryRefs.size >= 10000) fail('archive-limit');
      id = 'folder/' + randomUUID(); directoryIds.set(key, id);
      directoryRefs.set(id, { root: ref.root, parts, name, parentId });
    }
    return id;
  }
  function selectedDirectory(id) {
    const ref = directoryRefs.get(id);
    if (!ref) fail('unknown-project');
    return ref;
  }
  async function openSelected(ref, fn) {
    let opened = false;
    try {
      return await atDirectory(ref.root, (dir, check) => descend(dir, check, ref.parts, (...args) => {
        opened = true;
        return fn(...args);
      }));
    } catch (error) {
      if (!opened && error.code === "ENOENT") fail("unknown-project");
      throw error;
    }
  }
  function issueProject(path, ref, preferred) {
    let id = projectIds.get(path);
    if (!id) {
      if (projectRefs.size >= 10000) fail('archive-limit');
      id = preferred && !projectRefs.has(preferred) ? preferred : 'directory/' + randomUUID();
      projectIds.set(path, id); projectRefs.set(id, ref);
    }
    return id;
  }
  // Resolve the native session's cwd on the Host. Only an opaque picker reference crosses into the browser.
  // Reopen each component below a trusted root without following links, just as for a manual selection.
  function projectPath(path, cwd = workspace) {
    if (typeof path !== "string" || !path.trim() || path.length > 4096 || !isAbsolute(cwd) ||
        path.split(/[\\/]/).includes("..") || /^[A-Za-z]:(?![\\/])/.test(path)) fail("unknown-project");
    const target = resolve(cwd, path);
    const root = [workspace, home].find(base => target === base || within(base, target));
    if (!root) fail("unknown-project");
    const parts = target === root ? [] : relative(root, target).split(sep);
    if (parts.length > 48 || parts.some(part => !allowedFolder(part) || part.startsWith("."))) fail("unknown-project");
    return issueProject(target, { root, parts });
  }
  // Keep legacy tool calls separate so paths named "workspace" or "installed" stay literal.
  function sessionProject(id, cwd = workspace) {
    if (typeof id !== "string" || id.length > 1024 || !/^(workspace($|\/)|installed\/)/.test(id))
      fail("unknown-project");
    if (id.startsWith("installed/")) return id;
    const parts = id.split("/").slice(1);
    if (parts.some(part => !validPart(part))) fail("unknown-project");
    return projectPath(parts.length ? parts.join(sep) : ".", cwd);
  }
  async function projectReference(path) {
    for (const root of [home, workspace]) {
      const base = await realpath(root);
      if (path === base || within(base, path)) return { root, parts: relative(base, path).split(sep).filter(Boolean) };
    }
    fail('unknown-project');
  }
  async function projects() {
    const out = [];
    for (const row of await native()) {
      let id = 'installed/' + row.name;
      try {
        // An installation can be relinked. Existing issued identities keep their original source directory.
        const path = await withProject(id, dir => realpath(dir), true);
        id = issueProject(path, await projectReference(path), id);
      } catch {
        // A failed current install must not reuse an identity already bound to an older source directory.
        id = unavailableProjects.get(row.name);
        if (!id) {
          if (unavailableProjects.size >= 10000) fail('archive-limit');
          id = 'directory/' + randomUUID(); unavailableProjects.set(row.name, id);
        }
      }
      out.push({ id, label: row.name, packageName: row.name, location: '本地已安装',
        ...(row.meta?.title !== undefined ? { displayTitle: row.meta.title } : {}) });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }
  async function directories(id) {
    if (id == null) return { id: null, parentId: null, path: '', entries: [...directoryRefs].filter(([key]) => key === 'home' || key === 'workspace').map(([id, ref]) => ({ id, name: ref.name, path: ref.root })), partial: false };
    const ref = selectedDirectory(id);
    return openSelected(ref, async (dir, check) => {
      const entries = []; let count = 0, partial = false;
      for await (const entry of await opendir(dir)) {
        if (++count > 5000) { partial = true; break; }
        if (!entry.isDirectory() || !allowedFolder(entry.name)) continue;
        await check();
        entries.push({ id: issueDirectory(ref, entry.name, id), name: entry.name });
      }
      await check();
      return { id, parentId: ref.parentId, path: join(ref.root, ...ref.parts), entries: entries.sort((a, b) => a.name.localeCompare(b.name)), partial };
    });
  }
  async function findProjects(directoryId) {
    const ref = selectedDirectory(directoryId);
    await projects();
    return openSelected(ref, async (dir, check) => {
      const out = []; let count = 0, partial = false;
      async function candidate(base, verify, parts) {
        const stat = await lstat(join(base, 'package.json')).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!stat?.isFile()) return;
        let manifest;
        try { manifest = JSON.parse((await fileSnapshot(join(base, 'package.json'), 1024 * 1024, verify)).bytes.toString('utf8')); } catch { /* A malformed project remains selectable for detailed distribution diagnostics. */ }
        const path = await realpath(base);
        const id = issueProject(path, { root: ref.root, parts });
        out.push({ id, label: validName(manifest?.name) ? manifest.name : basename(path),
          ...(validName(manifest?.name) ? { packageName: manifest.name } : {}), location: '指定目录', path: join(ref.root, ...parts) });
      }
      await candidate(dir, check, ref.parts);
      for await (const entry of await opendir(dir)) {
        if (++count > 5000) { partial = true; break; }
        if (!entry.isDirectory() || !allowedFolder(entry.name)) continue;
        await atDirectory(join(dir, entry.name), (child, verify) => candidate(child, verify, [...ref.parts, entry.name]), check);
      }
      await check();
      return { projects: out, partial };
    });
  }
  async function withProject(id, fn, nativeOnly = false) {
    if (!nativeOnly && projectRefs.has(id)) return openSelected(projectRefs.get(id), fn);
    if (id === "workspace") return atDirectory(workspace, fn);
    if (typeof id === "string" && id.startsWith("workspace/")) {
      const parts = id.slice(10).split("/");
      if (parts.length > 48 || parts.some(part => !allowedFolder(part) || part.startsWith("."))) fail("unknown-project");
      return openSelected({ root: workspace, parts }, fn);
    }
    const name = typeof id === "string" && id.startsWith("installed/") && id.slice(10);
    if (!name || !validName(name) || !(await native()).some((row) => row.name === name)) fail("unknown-project");
    // Native local installs link to authored projects too, not just pnpm's node_modules store.
    // Resolve the declaration once, then reopen its target under a pinned workbench root without following links.
    if (!within(home, profile)) fail("unknown-project");
    return atDirectory(home, (base, check) =>
      descend(base, check, [...relative(home, profile).split(sep), "node_modules"], async (modules) => {
        const target = await realpath(join(modules, name));
        const visit = (dir, verify, root) => {
          if (!within(root, target)) fail("unknown-project");
          const path = relative(root, target);
          if (isSensitivePluginPath(path.split(sep).join("/"))) fail("sensitive-file");
          return descend(dir, verify, path.split(sep), fn);
        };
        const root = await realpath(base);
        if (within(root, target)) return visit(base, check, root);
        return atDirectory(workspace, async (dir, verify) => visit(dir, verify, await realpath(dir)));
      }),
    );
  }
  async function profileFile(parts) {
    if (!within(home, profile)) fail("unknown-project");
    return atDirectory(home, (base, check) =>
      descend(base, check, [...relative(home, profile).split(sep), ...parts.slice(0, -1)], (dir, guard) =>
        fileSnapshot(join(dir, parts.at(-1)), 4 * 1024 ** 2, guard),
      ),
    );
  }

  // pnpm 11 hoists packages into the native profile and may hard-link its content-addressed files.
  // Never apply this exception to a linked project, an unknown store, or a different inode.
  async function storeProof(path, name) {
    if (!profile || !name || path !== join(await realpath(profile), "node_modules", name)) return;
    const metadata = await profileFile(["node_modules", ".modules.yaml"]).catch(() => null);
    if (!metadata) return;
    const { storeDir, packageManager, hoistedLocations } = JSON.parse(metadata.bytes);
    const stores = [
      join(dirname(home), ".pnpm-store", "v11"),
      join(home, ".pnpm-store", "v11"),
      join(homedir(), ".local/share/pnpm/store/v11"),
      join(homedir(), "Library/pnpm/store/v11"),
      join(homedir(), "AppData/Local/pnpm/store/v11"),
    ];
    if (
      packageManager !== "pnpm@11.28.5" ||
      !stores.includes(storeDir) ||
      !Object.values(hoistedLocations ?? {}).some(
        (paths) => Array.isArray(paths) && paths.includes("node_modules/" + name),
      )
    )
      return;
    return async (bytes, stat) => {
      const hash = createHash("sha512").update(bytes).digest("hex");
      const key = hash.slice(2) + (stat.mode & 0o111 ? "-exec" : "");
      return atDirectory(storeDir, (root, check) =>
        descend(root, check, ["files", hash.slice(0, 2)], async (dir, verify) => {
          const source = await lstat(join(dir, key));
          await verify();
          return source.isFile() && same(source, stat);
        }),
      ).catch(() => false);
    };
  }

  // The user may replace a local tarball after installation. Its path alone cannot identify a release.
  async function lockedBytes(pkg, limits) {
    if (!pkg?.source?.startsWith("file:") || !/\.(tgz|tar\.gz)$/i.test(pkg.source)) return;
    const file = pkg.source.slice(5);
    const root = [workspace, home].find((base) => within(base, file));
    if (!root) return;
    const parts = relative(root, file).split(sep);
    if (!parts.every(allowedFolder) || isSensitivePluginPath(parts.join("/"))) return;
    const lock = await profileFile(["pnpm-lock.yaml"]);
    const data = parseYaml(lock.bytes.toString("utf8"), { schema: "failsafe", maxAliasCount: 0 });
    const version = data?.importers?.["."]?.dependencies?.[pkg.name]?.version;
    const entry = data?.packages?.[pkg.name + "@" + version];
    if (
      !version?.startsWith("file:") ||
      resolve(profile, version.slice(5)) !== file ||
      entry?.resolution?.tarball !== version ||
      entry.version !== pkg.version
    )
      return;
    const { bytes } = await openSelected({ root, parts: parts.slice(0, -1) }, (dir, check) =>
      fileSnapshot(join(dir, parts.at(-1)), limits.compressedBytes, check),
    );
    if ("sha512-" + createHash("sha512").update(bytes).digest("base64") === entry.resolution.integrity) return bytes;
  }
  async function effectiveLimits(signal) {
    const limits = await readLimits(signal);
    if (
      !limits ||
      Object.entries(defaultArchiveLimits).some(
        ([key, max]) => !Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > max,
      )
    )
      fail("limits-unavailable");
    return limits;
  }
  async function provenance(input, signal) {
    if (!Array.isArray(input) || input.length > 32 || input.some(row => !row || typeof row.projectId !== "string" || row.projectId.length > 300 || !validName(row.packageName))) fail("unknown-project");
    const observed = [], cache = new Map();
    const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(8000)]);
    const bundles = await native();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, input.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= input.length) break;
        const item = input[index];
        const fallback = { projectId: item.projectId, packageName: item.packageName, repository: null, directory: null, commit: null, branch: null, remote: null,
          git: "unreadable", worktree: "unknown", push: "unverified", checkedAt: new Date().toISOString() };
        try {
          observed[index] = await withProject(item.projectId, async (dir, check) => {
            const file = await fileSnapshot(join(dir, "package.json"), 1024 * 1024, check);
            const manifest = JSON.parse(file.bytes.toString("utf8"));
            if (!validName(manifest.name)) return fallback;
            const path = await realpath(dir), bundle = bundles.find(row => row.name === manifest.name);
            const original = !path.split(/[\\/]/).includes("node_modules") || bundle?.source?.startsWith("link:");
            let value;
            if (original) value = await readPluginGit(path, { roots: [home, workspace], home, signal: deadline, remoteCache: cache });
            else {
              const repository = sourceRepository(typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url);
              value = { ...fallback, repository, git: repository ? "declared" : "not-repository" };
            }
            await check();
            return { ...value, projectId: item.projectId, packageName: manifest.name };
          });
        } catch { observed[index] = fallback; }
      }
    }));
    return observed;
  }
  async function build(id, signal = AbortSignal.timeout(120_000), sourceOnly = false, applicationRows, authorize = authorizeRead) {
    signal.throwIfAborted();
    const limits = await effectiveLimits(signal);
    const job = join(scratch, randomUUID()),
      stage = join(job, "package");
    await mkdir(job, { mode: 0o700 });
    try {
      const identity = await withProject(id, async (dir, check) => {
        const path = await realpath(dir);
        if (authorize) await authorize(path, signal);
        const name = id.startsWith("installed/") && id.slice(10);
        const proveLink = await storeProof(path, name).catch(() => undefined);
        return snapshot(dir, stage, check, signal, limits, proveLink);
      });
      signal.throwIfAborted();
      // Fixed flags, private cache, no project/user npm config, scripts, registry access or inherited credentials.
      await run(
        process.platform === "win32" ? process.execPath : "npm",
        [
          ...(process.platform === "win32" ? [join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")] : []),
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
            PATH: process.platform === "linux" ? [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":") : process.env.PATH,
            HOME: job,
            npm_config_cache: join(job, "cache"),
            npm_config_userconfig: join(job, "user.npmrc"),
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
      const { bytes } = await fileSnapshot(archive, limits.compressedBytes, async () => {});
      const options = {
        limits,
        compatibility: pluginCompatibility,
        dshVersion: pluginCompatibility.dshVersion,
        signal,
      };
      if (sourceOnly) {
        const preview = await inspectCompositionSource({ projectId: id, bytes }, options);
        if (id.startsWith("installed/") && !projectRefs.has(id) && preview.packageName !== id.slice(10)) fail("unknown-project");
        return { bytes, preview };
      }
      const { name, definition } = await inspectPluginArchive(bytes, options, applicationRows).catch(error => {
        // The model-facing check can still identify the rejected, already frozen distribution.
        throw Object.assign(error, { distribution: { ...identity, size:bytes.length, sha256:createHash("sha256").update(bytes).digest("hex") } });
      });
      if (id.startsWith("installed/") && !projectRefs.has(id) && definition.packageName !== id.slice(10)) fail("unknown-project");
      return { bytes, preview: { ...definition, name, projectId: id } };
    } finally {
      await rm(job, { recursive: true, force: true });
    }
  }
  async function composition(input, signal = AbortSignal.timeout(120_000), authorize) {
    if (!input || !Array.isArray(input.sources) || !input.sources.length || input.sources.length > 32 ||
      !validName(input.target?.packageName) || !validVersion(input.target?.packageVersion) ||
      (input.target.description !== undefined && (typeof input.target.description !== "string" || input.target.description.length > 4000))) fail("manifest");
    const compositionInput = { target: { ...input.target }, sources: input.sources.map(row => {
      if (!row || typeof row.projectId !== "string" || row.projectId.length > 300 || (row.entryIds !== undefined &&
        (!Array.isArray(row.entryIds) || row.entryIds.length > 5000 || row.entryIds.some(id => typeof id !== "string" || id.length > 300)))) fail("manifest");
      return { projectId: row.projectId, ...(row.entryIds === undefined ? {} : { entryIds: [...row.entryIds] }) };
    }) };
    const sources = [], issues = [], limits = await effectiveLimits(signal);
    let compressed = 0;
    for (const row of compositionInput.sources) {
      signal.throwIfAborted();
      try {
        const built = await build(row.projectId, signal, true, undefined, authorize);
        compressed += built.bytes.length;
        if (compressed > limits.compressedBytes) fail("archive-limit");
        sources.push({ ...row, bytes: built.bytes });
      } catch (error) {
        signal.throwIfAborted();
        issues.push({ scope: "source", projectId: row.projectId, code: error?.code === "ENOENT" ? "unknown-project" : ["ELOOP", "ENOTDIR"].includes(error?.code) ? "unsafe-file" : error?.code,
          location: error?.location, diagnostic: error?.diagnostic });
      }
    }
    if (issues.length) throw new PluginCompositionError(issues);
    const result = await composePluginBundle({ target: compositionInput.target, sources }, {
      limits, compatibility: pluginCompatibility, dshVersion: pluginCompatibility.dshVersion, signal,
    });
    return { bytes: result.bytes, preview: { ...result.preview, compositionInput } };
  }
  async function send(auth, body, signal) {
    if (!uuid.test(auth?.id) || typeof auth.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(auth.token))
      fail("upload-token-invalid");
    const response = await fetcher(new URL("/api/v1/runtime/plugins/uploads/" + auth.id, origin), {
      method: "PUT",
      body,
      signal,
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: "PluginUpload " + auth.token, "Content-Type": "application/gzip" },
    });
    if (!response.ok) {
      const envelope = await response.json().catch(() => null);
      const rejection = apiError(envelope, response);
      const details = response.status === 422 ? rejection?.details : undefined;
      if (!response.bodyUsed) await response.body?.cancel();
      throw Object.assign(new Error("upload-failed"), {
        status: response.status,
        // The native authoring RPC uses kebab-case classifications.
        code: response.status !== 500 ? pluginReason(rejection?.code) : undefined,
        requestId: rejection ? requestTrace(envelope.requestId) : undefined,
        location: publicPluginLocation(details?.location),
        diagnostic: publicPluginDiagnostic(details?.diagnostic),
      });
    }
    const result = apiData(await response.json(), response);
    if (!uuid.test(result?.id)) fail("upload-unconfirmed");
    return { submissionId: result.id };
  }
  return {
    projectPath,
    sessionProject,
    projects,
    directories,
    findProjects,
    provenance,
    source: async (id, signal, authorize) => (await build(id, signal, true, undefined, authorize)).preview,
    compose: async (input, signal, authorize) => (await composition(input, signal, authorize)).preview,
    async uploadComposition(input, expected, auth, signal) {
      const { bytes, preview } = await composition(input, signal);
      if (preview.sha256 !== expected?.sha256 || preview.size !== expected?.size) return { changed: preview };
      return send(auth, bytes, signal);
    },
    limits: effectiveLimits,
    async freeze(id, signal = AbortSignal.timeout(120_000), applicationRows) {
      if (id.startsWith("installed/")) {
        const pkg = (await native()).find((row) => row.name === id.slice(10));
        if (pkg?.source?.startsWith("file:")) {
          const limits = await effectiveLimits(signal);
          const bytes = await lockedBytes(pkg, limits).catch(() => undefined);
          if (bytes) {
            const { definition: preview } = await inspectPluginArchive(bytes, {
              limits,
              compatibility: pluginCompatibility,
              dshVersion: pluginCompatibility.dshVersion,
              signal,
            }, applicationRows);
            if (preview.packageName !== pkg.name || preview.packageVersion !== pkg.version) fail("source-changed");
            return { bytes, preview };
          }
        }
      }
      return build(id, signal, false, applicationRows);
    },
    preview: async (id, signal, authorize) => (await build(id, signal, false, undefined, authorize)).preview,
    async upload(id, expected, auth, signal) {
      const { bytes, preview } = await build(id, signal);
      if (preview.sha256 !== expected?.sha256 || preview.size !== expected?.size) return { changed: preview };
      return send(auth, bytes, signal);
    },
    reconcile: (auth, signal) => send(auth, undefined, signal),
  };
}
