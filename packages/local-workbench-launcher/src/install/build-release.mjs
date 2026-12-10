import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { nodeTargets, nodeVersion } from "./node-assets.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const npmRegistry = "https://registry.npmmirror.com/";
const [destination, releaseId, managed] = process.argv.slice(2);
if (!destination || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(releaseId))
  throw new Error("Usage: node src/install/build-release.mjs OUTPUT_DIRECTORY RELEASE_ID [MANAGED_ASSET_DIRECTORY]");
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
    bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function substitute(template, targets, installer) {
  return template.replace("@NODE_VERSION@", nodeVersion).replace("@NODE_TARGETS@", targets)
    .replace("@INSTALLER_BASE64@", installer);
}

try {
  await Promise.all([mkdir(artifacts, { recursive: true }), mkdir(current, { recursive: true }), mkdir(packageDir)]);
  await cp(join(root, "src"), join(packageDir, "src"), { recursive: true,
    filter: path => !path.split(/[\\/]/).includes("__tests__") && !path.endsWith("build-release.mjs") });
  await copyFile(join(root, "package.json"), join(packageDir, "package.json"));
  if (managed) await cp(resolve(managed), join(packageDir, "managed"), { recursive: true });
  await copyFile(join(root, "package-lock.json"), join(artifacts, "package-lock.json"));
  await Promise.all([
    run("tar", ["-czf", join(artifacts, "launcher.tar.gz"), "-C", packageDir, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1", COPY_EXTENDED_ATTRIBUTES_DISABLE: "1" },
    }),
    run("zip", ["-q", "-r", join(artifacts, "launcher.zip"), "."], { cwd: packageDir }),
  ]);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const [posix, windows, lockfile] = await Promise.all(["launcher.tar.gz", "launcher.zip", "package-lock.json"].map(manifestEntry));
  const targets = nodeTargets.map(({ os, arch, node }) => ({ os, arch, node, launcher: os === "windows" ? windows : posix, lockfile }));
  const release = { format: 1, releaseId, launcherVersion: pkg.version, dshVersion: pkg.dependencies["@deepseek-ai/dsh"],
    pnpmVersion: pkg.dependencies.pnpm, nodeVersion, npmRegistry, targets };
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
