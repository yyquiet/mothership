import { execFile } from "node:child_process";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { cp, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { terminalLanguage } from "../messages.mjs";
import { nodeTargets, nodeVersion } from "./node-assets.mjs";
import { checkFiles, fingerprint, limits, portableName, sha256, signedFields, sources } from "./runtime-format.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const npmRegistry = "https://registry.npmmirror.com/";
const signingKey = process.env.MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE;
const [destination, releaseId, managed] = process.argv.slice(2);
class ReleaseError extends Error {
  constructor(zh, en) { super(terminalLanguage() === "en" ? en : zh); }
}

async function runtimeArchive(packageDir, sequence) {
  const paths = [...sources];
  async function visit(directory) {
    if (!(await lstat(join(packageDir, directory))).isDirectory()) throw new ReleaseError("受管资源必须是目录。", "Expected a managed directory.");
    for (const entry of await readdir(join(packageDir, directory), { withFileTypes: true })) {
      const path = directory + "/" + entry.name;
      if (!portableName(entry.name) || path.length > 240 || paths.length >= limits.files)
        throw new ReleaseError("受管运行包目录结构无效。", "Invalid managed runtime tree.");
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) paths.push(path);
      else throw new ReleaseError("运行包资源必须为普通文件。", "Runtime assets must be regular files.");
    }
  }
  if (managed) await visit("managed");
  const files = [];
  let size = 0;
  for (const path of paths.sort()) {
    const source = join(packageDir, path);
    const stat = await lstat(source);
    size += 4 * Math.ceil(stat.size / 3);
    if (!stat.isFile() || size > limits.json) throw new ReleaseError("运行包文件无效或过大。", "Invalid or oversized runtime files.");
    files.push([path, await readFile(source, "base64")]);
  }
  checkFiles(files);
  const json = Buffer.from(JSON.stringify({ sequence, files }));
  if (json.length > limits.json) throw new ReleaseError("运行包 JSON 过大。", "Oversized runtime JSON.");
  const bytes = gzipSync(json, { level: 9 });
  bytes[9] = 255; // Normalize the gzip OS field for reproducible releases.
  if (bytes.length > limits.compressed) throw new ReleaseError("运行包压缩文件过大。", "Oversized runtime archive.");
  return bytes;
}

async function signRuntime(packageDir, artifacts, dshVersion, lockfile) {
  const value = process.env.MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE;
  if (signingKey === undefined && value === undefined) return;
  const sequence = Number(value);
  if (!signingKey || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(sequence))
    throw new ReleaseError("签名发行需要 Ed25519 私钥文件和正整数序号。", "Signed runtime releases require an Ed25519 private key file and positive sequence.");
  let key;
  try { key = createPrivateKey(await readFile(signingKey)); }
  catch {
    throw new ReleaseError("无法读取签名私钥。请检查密钥文件和权限。", "Cannot read the signing key. Check its format and permissions.");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new ReleaseError("运行包签名需要 Ed25519 密钥。", "An Ed25519 runtime key is required.");
  const publicKey = createPublicKey(key);
  const bytes = await runtimeArchive(packageDir, sequence);
  const bootstrapApi = 1;
  const baseSha256 = sha256(JSON.stringify({ bootstrapApi, nodeVersion, dshVersion, lockSha256: lockfile.sha256 }));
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

async function build() {
  if (!destination || !releaseId || !/^[a-zA-Z0-9]/.test(releaseId) || !portableName(releaseId))
    throw new ReleaseError("用法：node src/install/build-release.mjs 输出目录 发行编号 [受管资源目录]", "Usage: node src/install/build-release.mjs OUTPUT_DIRECTORY RELEASE_ID [MANAGED_ASSET_DIRECTORY]");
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
      throw new ReleaseError("无法访问签名私钥文件。请检查路径和权限。", "Cannot access the signing key. Check its path and permissions.");
    });
    async function publishable(path) {
      if (!secret) return true;
      const entry = await lstat(path, { bigint: true });
      if ((!entry.isFile() && !entry.isDirectory()) || (secret.dev === entry.dev && secret.ino === entry.ino))
        throw new ReleaseError("签名发行物不能包含签名密钥或链接。", "Signing keys and links cannot be included in a signed release.");
      return true;
    }
    await Promise.all([mkdir(artifacts, { recursive: true }), mkdir(current, { recursive: true }), mkdir(packageDir)]);
    await cp(join(root, "src"), join(packageDir, "src"), { recursive: true,
      filter: path => !path.split(/[\\/]/).includes("__tests__") && !path.endsWith("build-release.mjs") && publishable(path) });
    await copyFile(join(root, "package.json"), join(packageDir, "package.json"));
    if (managed) await cp(resolve(managed), join(packageDir, "managed"), { recursive: true, filter: publishable });
    await copyFile(join(root, "package-lock.json"), join(artifacts, "package-lock.json"));
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const dshVersion = pkg.dependencies["@deepseek-ai/dsh"];
    const lockfile = await manifestEntry("package-lock.json");
    const runtime = await signRuntime(packageDir, artifacts, dshVersion, lockfile);
    await Promise.all([
      run("tar", ["-czf", join(artifacts, "launcher.tar.gz"), "-C", packageDir, "."], {
        env: { ...process.env, COPYFILE_DISABLE: "1", COPY_EXTENDED_ATTRIBUTES_DISABLE: "1" },
      }),
      run("zip", ["-q", "-r", join(artifacts, "launcher.zip"), "."], { cwd: packageDir }),
    ]);
    const [posix, windows] = await Promise.all(["launcher.tar.gz", "launcher.zip"].map(manifestEntry));
    const targets = nodeTargets.map(({ os, arch, node }) => ({ os, arch, node, launcher: os === "windows" ? windows : posix, lockfile }));
    const release = { format: 1, releaseId, launcherVersion: pkg.version, dshVersion,
      pnpmVersion: pkg.dependencies.pnpm, nodeVersion, npmRegistry, targets, runtime };
    const installer = (await readFile(join(root, "src/install/bootstrap-install.mjs"))).toString("base64");
    const shTargets = nodeTargets.filter(({ os }) => os !== "windows").map(({ os, arch, node }) =>
      "    " + os + "-" + arch + ") url='" + node.url + "'; bytes=" + node.bytes + "; hash='" + node.sha256 + "' ;;").join("\n");
    const psTargets = nodeTargets.filter(({ os }) => os === "windows").map(({ arch, node }) =>
      "    '" + (arch === "x64" ? "AMD64" : "ARM64") + "' { $arch='" + arch + "'; $url='" + node.url + "'; $bytes=" +
      node.bytes + "; $hash='" + node.sha256 + "' }").join("\n");
    const manifest = JSON.stringify(release, null, 2) + "\n";
    await Promise.all([
      writeFile(join(current, "release.json"), manifest),
      writeFile(join(artifacts, "release.json"), manifest),
      writeFile(join(current, "bootstrap.sh"), substitute(await readFile(join(root, "bootstrap/bootstrap.sh"), "utf8"), shTargets, installer)),
      writeFile(join(current, "bootstrap.ps1"), "\ufeff" + substitute(await readFile(join(root, "bootstrap/bootstrap.ps1"), "utf8"), psTargets, installer)),
    ]);
    await rename(result, out);
  } finally { await rm(stage, { recursive: true, force: true }); }
}

try { await build(); }
catch (error) {
  const fallback = terminalLanguage() === "en" ? "Release build failed. Check inputs, output path and archive tools." :
    "发行物构建失败。请检查输入文件、输出目录及归档工具。";
  console.error(error instanceof ReleaseError ? error.message : fallback);
  process.exitCode = 1;
}
