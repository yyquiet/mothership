import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const [root, npm, platform, action, workbench, pairing] = process.argv.slice(1);
const windows = process.platform === "win32";
const os = windows ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
const prefix = "/downloads/local-workbench/";
const project = process.env.MOTHERSHIP_BOOTSTRAP_PROJECT;

function child(program, args, extraEnvironment = {}, input) {
  return new Promise((resolve, reject) => {
    const processHandle = spawn(program, args, { stdio: [input ? "pipe" : "ignore", "inherit", "inherit"], windowsHide: true,
      env: { ...process.env, ...extraEnvironment } });
    if (input) {
      processHandle.stdin.on("error", reject);
      processHandle.stdin.end(input);
    }
    processHandle.once("error", reject);
    processHandle.once("exit", code => code === 0 ? resolve() : reject(new Error("Installation command failed.")));
  });
}

async function download(origin, asset, path, expectedPath, limit) {
  const url = new URL(asset?.url, origin);
  if (url.origin !== origin || url.pathname !== expectedPath || url.username || url.password || url.search || url.hash ||
      !/^[a-f0-9]{64}$/.test(asset?.sha256) || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > limit)
    throw new Error("Invalid distribution asset.");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error("Distribution download unavailable.");
  const hash = createHash("sha256");
  let bytes = 0;
  const target = await open(path, "wx", 0o600);
  try {
    for await (const block of response.body) {
      bytes += block.length;
      if (bytes > asset.bytes) throw new Error("Distribution file exceeds its manifest size.");
      hash.update(block);
      await target.writeFile(block);
    }
  } finally { await target.close(); }
  if (bytes !== asset.bytes || hash.digest("hex") !== asset.sha256) throw new Error("Distribution file digest mismatch.");
}

async function pairingCode() {
  if (action !== "pair") return undefined;
  let code = "";
  for await (const chunk of process.stdin) {
    code += chunk.toString("ascii");
    if (code.length > 45) throw new Error("Invalid pairing code.");
  }
  if (!/^[a-zA-Z0-9_-]{43}\r?\n?$/.test(code)) throw new Error("Invalid pairing code.");
  return code.trim() + "\n";
}

async function main() {
  const input = await pairingCode();
  const origin = new URL(platform);
  if (!["http:", "https:"].includes(origin.protocol) || origin.origin !== platform) throw new Error("Invalid platform origin.");
  const response = await fetch(platform + prefix + "v1/release.json", { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("Local workbench release unavailable.");
  const release = await response.json();
  if (release?.format !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(release.releaseId) ||
      "v" + release.nodeVersion !== process.version || release.npmRegistry !== "https://registry.npmmirror.com/" || !Array.isArray(release.targets))
    throw new Error("Invalid local workbench release manifest.");
  const asset = release.targets.find(target => target.os === os && target.arch === process.arch);
  if (!asset) throw new Error("This OS and CPU do not have a local workbench release.");
  const file = windows ? "launcher.zip" : "launcher.tar.gz";
  const releases = join(root, "releases");
  const destination = join(releases, release.releaseId);
  const launcher = join(destination, "src", "cli.mjs");
  const ready = join(destination, ".installed");
  await mkdir(releases, { recursive: true, mode: 0o700 });
  if (!await access(ready).then(() => true, () => false)) {
    // Each install prepares an independent tree. A crash leaves staging data without blocking a retry.
    const stage = await mkdtemp(join(releases, ".staging-"));
    try {
      const archive = join(stage, file);
      const archivePrefix = prefix + "releases/" + release.releaseId + "/";
      const content = join(stage, "package");
      await mkdir(content, { mode: 0o700 });
      await Promise.all([
        download(platform, asset.launcher, archive, archivePrefix + file, 100 * 1024 * 1024),
        download(platform, asset.lockfile, join(content, "package-lock.json"), archivePrefix + "package-lock.json", 4 * 1024 * 1024),
      ]);
      if (windows) {
        await child("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:MS_LAUNCHER_ARCHIVE,$env:MS_LAUNCHER_DESTINATION)"],
          { MS_LAUNCHER_ARCHIVE: archive, MS_LAUNCHER_DESTINATION: content });
      } else await child("tar", ["-xzf", archive, "-C", content]);
      const metadata = JSON.parse(await readFile(join(content, "package.json"), "utf8"));
      if (metadata.name !== "@mothership/local-workbench-launcher" || metadata.version !== release.launcherVersion ||
          metadata.dependencies["@deepseek-ai/dsh"] !== release.dshVersion || metadata.dependencies.pnpm !== release.pnpmVersion)
        throw new Error("Release package and manifest versions differ.");
      await child(process.execPath, [npm, "ci", "--prefix", content, "--omit=dev", "--workspaces=false",
        "--no-audit", "--no-fund", "--registry", release.npmRegistry]);
      await child(process.execPath, [join(content, "src", "cli.mjs"), "self-check"]);
      const marker = await open(join(content, ".installed"), "wx", 0o600);
      await marker.close();
      try { await rename(content, destination); }
      catch (error) {
        // Another installer may publish this same immutable release while this process is preparing.
        if (!await access(ready).then(() => true, () => false)) throw error;
      }
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  const args = [launcher, action, "--platform", platform, "--workbench", workbench];
  if (action === "pair") args.push("--pairing", pairing, ...(project ? ["--project", project] : []));
  await child(process.execPath, args, { MOTHERSHIP_BOOTSTRAP_PROJECT: "" }, input);
}

try { await main(); }
catch (error) {
  console.error(error?.code ? "Native workbench setup failed. Please retry the console command." : error.message);
  process.exitCode = 1;
}
