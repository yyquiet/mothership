import { checkServerCatalog, localInjection, lockedDependencies, resolveTarget, targetDigest } from "../../../dsh-integration/build.mjs";
import { execFile } from "node:child_process";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { cp, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { nodeTargets, nodeVersion } from "./node-assets.mjs";
import { checkFiles, fingerprint, limits, portableName, sha256, signedFields, sources } from "./runtime-format.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const npmRegistry = "https://registry.npmmirror.com/";
const signingKey = process.env.MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE;
const [destination, releaseId, managed] = process.argv.slice(2);

const diagnostics = {
  LAUNCHER_RELEASE_MANAGED_DIRECTORY_REQUIRED: "Expected a managed directory.",
  LAUNCHER_RELEASE_MANAGED_TREE_INVALID: "Invalid managed runtime tree.",
  LAUNCHER_RELEASE_ASSET_INVALID: "Runtime assets must be regular files.",
  LAUNCHER_RELEASE_FILES_INVALID: "Invalid or oversized runtime files.",
  LAUNCHER_RELEASE_JSON_LIMIT: "Oversized runtime JSON.",
  LAUNCHER_RELEASE_ARCHIVE_LIMIT: "Oversized runtime archive.",
  LAUNCHER_RELEASE_SIGNING_CONFIG_INVALID: "Signed runtime releases require an Ed25519 private key file and positive sequence.",
  LAUNCHER_RELEASE_SIGNING_KEY_INVALID: "Cannot read the signing key. Check its format and permissions.",
  LAUNCHER_RELEASE_SIGNING_KEY_TYPE_INVALID: "An Ed25519 runtime key is required.",
  LAUNCHER_RELEASE_ARGUMENTS_INVALID: "Usage: node src/install/build-release.mjs OUTPUT_DIRECTORY RELEASE_ID [MANAGED_ASSET_DIRECTORY]",
  LAUNCHER_RELEASE_SIGNING_KEY_UNAVAILABLE: "Cannot access the signing key. Check its path and permissions.",
  LAUNCHER_RELEASE_UNSAFE_ENTRY: "Signing keys and links cannot be included in a signed release.",
  LAUNCHER_RELEASE_BUILD_FAILED: "Release build failed. Check inputs, output path and archive tools.",
};

class ReleaseError extends Error {
  constructor(code) {
    super(diagnostics[code]);
    this.code = code;
  }
}

async function runtimeArchive(packageDir, sequence) {
  const paths = [...sources];
  async function visit(directory) {
    if (!(await lstat(join(packageDir, directory))).isDirectory()) throw new ReleaseError("LAUNCHER_RELEASE_MANAGED_DIRECTORY_REQUIRED");
    for (const entry of await readdir(join(packageDir, directory), { withFileTypes: true })) {
      const path = directory + "/" + entry.name;
      if (!portableName(entry.name) || path.length > 240 || paths.length >= limits.files)
        throw new ReleaseError("LAUNCHER_RELEASE_MANAGED_TREE_INVALID");
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) paths.push(path);
      else throw new ReleaseError("LAUNCHER_RELEASE_ASSET_INVALID");
    }
  }
  if (managed) await visit("managed");
  const files = [];
  let size = 0;
  for (const path of paths.sort()) {
    const source = join(packageDir, path);
    const stat = await lstat(source);
    size += 4 * Math.ceil(stat.size / 3);
    if (!stat.isFile() || size > limits.json) throw new ReleaseError("LAUNCHER_RELEASE_FILES_INVALID");
    files.push([path, await readFile(source, "base64")]);
  }
  try { checkFiles(files); }
  catch { throw new ReleaseError("LAUNCHER_RELEASE_FILES_INVALID"); }
  const json = Buffer.from(JSON.stringify({ sequence, files }));
  if (json.length > limits.json) throw new ReleaseError("LAUNCHER_RELEASE_JSON_LIMIT");
  const bytes = gzipSync(json, { level: 9 });
  bytes[9] = 255; // Normalize the gzip OS field for reproducible releases.
  if (bytes.length > limits.compressed) throw new ReleaseError("LAUNCHER_RELEASE_ARCHIVE_LIMIT");
  return bytes;
}

async function signRuntime(packageDir, artifacts, dshVersion) {
  const value = process.env.MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE;
  if (signingKey === undefined && value === undefined) return;
  const sequence = Number(value);
  if (!signingKey || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(sequence))
    throw new ReleaseError("LAUNCHER_RELEASE_SIGNING_CONFIG_INVALID");
  let key;
  try { key = createPrivateKey(await readFile(signingKey)); }
  catch {
    throw new ReleaseError("LAUNCHER_RELEASE_SIGNING_KEY_INVALID");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new ReleaseError("LAUNCHER_RELEASE_SIGNING_KEY_TYPE_INVALID");
  const publicKey = createPublicKey(key);
  const bytes = await runtimeArchive(packageDir, sequence);
  const bootstrapApi = 1;
  // Reproduce the original 1.0.0 base fingerprint across launcher-only releases.
  // The published asset keeps its exact byte digest for download verification.
  const lock = JSON.parse(await readFile(join(artifacts, "package-lock.json"), "utf8"));
  lock.version = lock.packages[""].version = "1.0.0";
  const lockSha256 = sha256(JSON.stringify(lock, null, 2) + "\n");
  const baseSha256 = sha256(JSON.stringify({ bootstrapApi, nodeVersion, dshVersion, lockSha256 }));
  const release = { format: 1, bootstrapApi, dshVersion, sha256: sha256(bytes), bytes: bytes.length,
    baseSha256, keyId: fingerprint(publicKey), url: "/downloads/local-workbench/releases/" + releaseId + "/runtime.json.gz", sequence };
  release.signature = sign(null, signedFields(release), key).toString("base64url");
  await Promise.all([
    writeFile(join(artifacts, "runtime.json.gz"), bytes),
    writeFile(join(packageDir, "runtime.json.gz"), bytes),
    writeFile(join(packageDir, "runtime-base.json"), JSON.stringify({
      release, publicKey: publicKey.export({ type: "spki", format: "pem" }),
    }) + "\n"),
    copyFile(new URL("../../../dsh-integration/runtime-update.mjs", import.meta.url), join(packageDir, "runtime-update.mjs")),
  ]);
  return release;
}

function substitute(template, targets, installer) {
  return template.replace("@NODE_VERSION@", nodeVersion).replace("@NODE_TARGETS@", targets)
    .replace("@INSTALLER_BASE64@", installer);
}

// Share platform detection, private Node provisioning and account permissions with the copyable commands.
function manager(template, bootstrap, targets, installer, loader) {
  const runtime = bootstrap.split("# START COMMAND")[0]
    .replace(/^#!\/bin\/sh\r?\n/, "")
    .replace(/# BEGIN COMMAND ARGUMENTS[\s\S]*?# END COMMAND ARGUMENTS/, "");
  if (runtime === bootstrap || runtime.includes("# BEGIN COMMAND ARGUMENTS")) throw new ReleaseError("LAUNCHER_RELEASE_BUILD_FAILED");
  return substitute(template.replace("@RUNTIME@", () => runtime.trimEnd()), targets, installer)
    .replace("@LOADER_BASE64@", loader);
}

async function build() {
  if (!destination || !releaseId || !/^[a-zA-Z0-9]/.test(releaseId) || !portableName(releaseId))
    throw new ReleaseError("LAUNCHER_RELEASE_ARGUMENTS_INVALID");
  const out = resolve(destination);
  await mkdir(dirname(out), { recursive: true });
  const stage = await mkdtemp(join(dirname(out), ".mothership-release-"));
  const packageDir = join(stage, "package");
  const result = join(stage, "release");
  const artifacts = join(result, "releases", releaseId);
  const current = join(result, "v1");

  async function manifestEntry(name) {
    const bytes = await readFile(join(artifacts, name));
    return { url: "/downloads/local-workbench/releases/" + releaseId + "/" + name,
      bytes: bytes.length, sha256: sha256(bytes) };
  }

  try {
    const secret = signingKey && await stat(signingKey, { bigint: true }).catch(() => {
      throw new ReleaseError("LAUNCHER_RELEASE_SIGNING_KEY_UNAVAILABLE");
    });
    async function publishable(path) {
      if (!secret) return true;
      const entry = await lstat(path, { bigint: true });
      if ((!entry.isFile() && !entry.isDirectory()) || (secret.dev === entry.dev && secret.ino === entry.ino))
        throw new ReleaseError("LAUNCHER_RELEASE_UNSAFE_ENTRY");
      return true;
    }
    await Promise.all([mkdir(artifacts, { recursive: true }), mkdir(current, { recursive: true }), mkdir(packageDir)]);
    await cp(join(root, "src"), join(packageDir, "src"), { recursive: true,
      filter: path => !path.split(/[\\/]/).includes("__tests__") && !path.endsWith("build-release.mjs") && publishable(path) });
    const target = resolveTarget();
    const lock = lockedDependencies(target, "launcher");
    if (nodeVersion !== target.localNode) throw new ReleaseError("LAUNCHER_RELEASE_BUILD_FAILED");
    if (managed) await cp(resolve(managed), join(packageDir, "managed"), { recursive: true, filter: publishable });
    await writeFile(join(artifacts, "package-lock.json"), lock.text);
    let catalogDigest;
    if (managed) {
      const directory = join(packageDir, "managed");
      const descriptor = join(directory, "injection.json");
      const current = await readFile(descriptor, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      const definition = localInjection(directory, target);
      // The fixed launcher can still be distributed without the managed plugin checker.
      if (definition.entries.some(entry => entry.id === "mothership-plugin-market")) {
        try {
          catalogDigest = checkServerCatalog(target, process.env.DSH_BUILD_CATALOG).catalogDigest;
        } catch {
          throw new ReleaseError("LAUNCHER_RELEASE_MANAGED_TREE_INVALID");
        }
        if (!current) throw new ReleaseError("LAUNCHER_RELEASE_MANAGED_TREE_INVALID");
      }
      const expected = JSON.stringify({ ...definition, targetDigest: targetDigest(target), catalogDigest });
      if (current !== undefined && current !== expected) throw new ReleaseError("LAUNCHER_RELEASE_MANAGED_TREE_INVALID");
      await writeFile(descriptor, expected);
    }
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    pkg.dependencies = lock.dependencies;
    await writeFile(join(packageDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const dshVersion = target.version;
    const lockfile = await manifestEntry("package-lock.json");
    const runtime = await signRuntime(packageDir, artifacts, dshVersion);
    await Promise.all([
      run("tar", ["-czf", join(artifacts, "launcher.tar.gz"), "-C", packageDir, "."], {
        env: { ...process.env, COPYFILE_DISABLE: "1", COPY_EXTENDED_ATTRIBUTES_DISABLE: "1" },
      }),
      run("zip", ["-q", "-r", join(artifacts, "launcher.zip"), "."], { cwd: packageDir }),
    ]);
    const [posix, windows] = await Promise.all(["launcher.tar.gz", "launcher.zip"].map(manifestEntry));
    const targets = nodeTargets.map(({ os, arch, node }) => ({ os, arch, node, launcher: os === "windows" ? windows : posix, lockfile }));
    const release = { format: 1, releaseId, autostart: true, launcherVersion: pkg.version, dshVersion,
      pnpmVersion: pkg.dependencies.pnpm, nodeVersion, npmRegistry, targets, runtime, catalogDigest };
    const [installer, shTemplate, psTemplate] = await Promise.all([
      readFile(join(root, "src/install/bootstrap-install.mjs"), "base64"),
      readFile(join(root, "bootstrap/bootstrap.sh"), "utf8"),
      readFile(join(root, "bootstrap/bootstrap.ps1"), "utf8"),
    ]);
    const shTargets = nodeTargets.filter(({ os }) => os !== "windows").map(({ os, arch, node }) =>
      "    " + os + "-" + arch + ") url='" + node.url + "'; bytes=" + node.bytes + "; hash='" + node.sha256 + "' ;;").join("\n");
    const psTargets = nodeTargets.filter(({ os }) => os === "windows").map(({ arch, node }) =>
      "    '" + (arch === "x64" ? "AMD64" : "ARM64") + "' { $arch='" + arch + "'; $url='" + node.url + "'; $bytes=" +
      node.bytes + "; $hash='" + node.sha256 + "' }").join("\n");
    const [cmdTemplate, shellTemplate, loader, menu] = await Promise.all([
      readFile(join(root, "bootstrap/manage.cmd"), "utf8"),
      readFile(join(root, "bootstrap/manage.sh"), "utf8"),
      readFile(join(root, "src/install/menu-loader.mjs"), "base64"),
      readFile(join(root, "src/install/management-menu.mjs")),
    ]);
    const cmd = manager(cmdTemplate, psTemplate, psTargets, installer, loader).replace(/\r?\n/g, "\r\n");
    const sh = manager(shellTemplate, shTemplate, shTargets, installer, loader);
    const metadata = content => ({ bytes: Buffer.byteLength(content), sha256: sha256(content) });
    release.management = { format: 1, cmd: metadata(cmd), sh: metadata(sh), menu: metadata(menu) };
    const manifest = JSON.stringify(release, null, 2) + "\n";
    await Promise.all([
      writeFile(join(current, "release.json"), manifest),
      writeFile(join(current, "manage.cmd"), cmd),
      writeFile(join(current, "manage.sh"), sh),
      writeFile(join(current, "manage.mjs"), menu),
      writeFile(join(artifacts, "release.json"), manifest),
      writeFile(join(current, "bootstrap.sh"), substitute(shTemplate, shTargets, installer)),
      writeFile(join(current, "bootstrap.ps1"), "\ufeff" + substitute(psTemplate, psTargets, installer)),
    ]);
    await rename(result, out);
  } finally { await rm(stage, { recursive: true, force: true }); }
}

try { await build(); }
catch (error) {
  const code = error instanceof ReleaseError ? error.code : "LAUNCHER_RELEASE_BUILD_FAILED";
  console.error(`[${code}] ${diagnostics[code]}`);
  process.exitCode = 1;
}
