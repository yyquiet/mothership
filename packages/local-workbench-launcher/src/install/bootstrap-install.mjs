import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const [root, npm, platform, action, workbench, pairing] = process.argv.slice(1);
const windows = process.platform === "win32";
const os = windows ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
const prefix = "/downloads/local-workbench/";
const project = process.env.MOTHERSHIP_BOOTSTRAP_PROJECT;

// Embedded as a data URL before the package is available. Only these static messages are public.
const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
const english = /^en(?:$|[-_.@])/i.test(locale);
const messages = {
  CODE: ["配对码无效。请重新复制配对命令。", "Invalid pairing code. Copy the pairing command again."],
  ORIGIN: ["平台地址无效。请从控制台重新复制命令。", "Invalid platform address. Copy the command from the console again."],
  RELEASE: ["无法获取启动器发行清单。请检查网络和平台地址。", "Cannot retrieve the launcher manifest. Check your network and platform address."],
  MANIFEST: ["启动器发行清单无效。请联系管理员。", "Invalid launcher manifest. Contact your administrator."],
  TARGET: ["没有适用于此系统和处理器的启动器。", "No launcher is available for this OS and CPU."],
  DOWNLOAD: ["无法下载启动器。请检查网络后重试。", "Launcher download failed. Check your network and retry."],
  INTEGRITY: ["启动器文件大小或摘要不符，已停止安装。", "Launcher size or checksum mismatch. Installation stopped."],
  EXTRACT: ["无法解压启动器。请检查磁盘空间和解压工具。", "Cannot extract the launcher. Check disk space and archive tools."],
  VERSIONS: ["启动器版本与清单不符。请联系管理员。", "Launcher versions do not match the manifest. Contact your administrator."],
  DEPENDENCIES: ["安装依赖失败。请检查网络和 npm 配置。", "Dependency installation failed. Check network and npm settings."],
  CHECK: ["启动器自检失败。请重新安装启动器。", "Launcher self-check failed. Reinstall the launcher."],
  FILES: ["无法安装启动器。请检查目录权限和磁盘空间。", "Cannot install the launcher. Check directory permissions and disk space."],
  START: ["无法运行启动器。请重新执行控制台命令。", "Cannot start the launcher. Retry the console command."],
};
let stage = "CODE";
class SetupError extends Error {
  constructor(key) {
    super(key);
    this.key = key;
  }
}

function child(program, args, extraEnvironment = {}, input, launch = false) {
  return new Promise((resolve, reject) => {
    // npm, tar and PowerShell failures can include credentials, command lines and internal paths.
    const stdio = launch ? [input ? "pipe" : "ignore", "inherit", "inherit"] : "ignore";
    // Keep the interactive Windows console available for the separate sign-in prompt.
    const processHandle = spawn(program, args, { stdio, windowsHide: !launch,
      env: { ...process.env, ...extraEnvironment } });
    if (input) {
      processHandle.stdin.on("error", reject);
      processHandle.stdin.end(input);
    }
    processHandle.once("error", reject);
    processHandle.once("exit", code => {
      if (code === 0) return resolve();
      if (!launch || code !== 1) return reject(new SetupError(stage));
      // The installed CLI has already printed its localized diagnostic.
      process.exitCode = 1;
      resolve();
    });
  });
}

async function download(origin, asset, path, expectedPath, limit) {
  if (typeof asset?.url !== "string" || !URL.canParse(asset.url, origin)) throw new SetupError("MANIFEST");
  const url = new URL(asset.url, origin);
  if (url.origin !== origin || url.pathname !== expectedPath || url.username || url.password || url.search || url.hash ||
      !/^[a-f0-9]{64}$/.test(asset?.sha256) || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > limit)
    throw new SetupError("MANIFEST");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new SetupError("DOWNLOAD");
  const hash = createHash("sha256");
  let bytes = 0;
  const target = await open(path, "wx", 0o600);
  try {
    for await (const block of response.body) {
      bytes += block.length;
      if (bytes > asset.bytes) throw new SetupError("INTEGRITY");
      hash.update(block);
      await target.writeFile(block);
    }
  } finally { await target.close(); }
  if (bytes !== asset.bytes || hash.digest("hex") !== asset.sha256) throw new SetupError("INTEGRITY");
}

async function pairingCode() {
  if (action !== "pair") return undefined;
  let code = "";
  for await (const chunk of process.stdin) {
    code += chunk.toString("ascii");
    if (code.length > 45) throw new SetupError("CODE");
  }
  if (!/^[a-zA-Z0-9_-]{43}\r?\n?$/.test(code)) throw new SetupError("CODE");
  return code.trim() + "\n";
}

async function main() {
  const input = await pairingCode();
  stage = "ORIGIN";
  const origin = new URL(platform);
  if (!["http:", "https:"].includes(origin.protocol) || origin.origin !== platform) throw new SetupError("ORIGIN");
  stage = "RELEASE";
  const response = await fetch(platform + prefix + "v1/release.json", { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new SetupError("RELEASE");
  stage = "MANIFEST";
  const release = await response.json();
  if (release?.format !== 1 || typeof release.releaseId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(release.releaseId) ||
      "v" + release.nodeVersion !== process.version || release.npmRegistry !== "https://registry.npmmirror.com/" || !Array.isArray(release.targets))
    throw new SetupError("MANIFEST");
  const asset = release.targets.find(target => target.os === os && target.arch === process.arch);
  if (!asset) throw new SetupError("TARGET");
  const file = windows ? "launcher.zip" : "launcher.tar.gz";
  stage = "FILES";
  const releases = join(root, "releases");
  const destination = join(releases, release.releaseId);
  const launcher = join(destination, "src", "cli.mjs");
  const ready = join(destination, ".installed");
  await mkdir(releases, { recursive: true, mode: 0o700 });
  if (!await access(ready).then(() => true, () => false)) {
    // Each install prepares an independent tree. A crash leaves staging data without blocking a retry.
    const staging = await mkdtemp(join(releases, ".staging-"));
    try {
      const archive = join(staging, file);
      const archivePrefix = prefix + "releases/" + release.releaseId + "/";
      const content = join(staging, "package");
      await mkdir(content, { mode: 0o700 });
      stage = "DOWNLOAD";
      const downloads = await Promise.allSettled([
        download(platform, asset.launcher, archive, archivePrefix + file, 100 * 1024 * 1024),
        download(platform, asset.lockfile, join(content, "package-lock.json"), archivePrefix + "package-lock.json", 4 * 1024 * 1024),
      ]);
      const failed = downloads.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
      stage = "EXTRACT";
      if (windows) {
        await child("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:MS_LAUNCHER_ARCHIVE,$env:MS_LAUNCHER_DESTINATION)"],
          { MS_LAUNCHER_ARCHIVE: archive, MS_LAUNCHER_DESTINATION: content });
      } else await child("tar", ["-xzf", archive, "-C", content]);
      stage = "VERSIONS";
      const metadata = JSON.parse(await readFile(join(content, "package.json"), "utf8"));
      if (metadata.name !== "@mothership/local-workbench-launcher" || metadata.version !== release.launcherVersion ||
          metadata.dependencies["@deepseek-ai/dsh"] !== release.dshVersion || metadata.dependencies.pnpm !== release.pnpmVersion)
        throw new SetupError("VERSIONS");
      stage = "DEPENDENCIES";
      await child(process.execPath, [npm, "ci", "--prefix", content, "--omit=dev", "--workspaces=false",
        "--no-audit", "--no-fund", "--logs-max=0", "--registry", release.npmRegistry]);
      stage = "CHECK";
      await child(process.execPath, [join(content, "src", "cli.mjs"), "self-check"]);
      stage = "FILES";
      const marker = await open(join(content, ".installed"), "wx", 0o600);
      await marker.close();
      try { await rename(content, destination); }
      catch (error) {
        // Another installer may publish this same immutable release while this process is preparing.
        if (!await access(ready).then(() => true, () => false)) throw error;
      }
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  stage = "START";
  await access(launcher);
  const args = [launcher, action, "--platform", platform, "--workbench", workbench];
  if (action === "pair") args.push("--pairing", pairing, ...(project ? ["--project", project] : []));
  await child(process.execPath, args, { MOTHERSHIP_BOOTSTRAP_PROJECT: "" }, input, true);
}

try { await main(); }
catch (error) {
  const key = error instanceof SetupError ? error.key : ["ENOSPC", "EACCES", "EPERM"].includes(error?.code) ? "FILES" : stage;
  console.error(messages[key][english ? 1 : 0]);
  process.exitCode = 1;
}
