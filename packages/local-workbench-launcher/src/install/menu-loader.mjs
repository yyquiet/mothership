// Embedded in the downloaded file. Only built-ins are available before the first installation.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

const language = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
const message = (zh, en) => /^en(?:$|[-_.@])/i.test(language) ? en : zh;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
const limit = 512 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const moduleFrom = data => import("data:text/javascript;base64," + data);
class InvalidMenu extends Error {}

export function parseInput(encoded) {
  if (typeof encoded !== "string" || !/^[A-Za-z0-9_-]{1,4096}$/.test(encoded)) throw new Error();
  const input = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  const { platform, workbench, name, pairing, code, expectedGeneration, expiresAt } = input;
  if (!/^https?:\/\//.test(platform) || new URL(platform).origin !== platform ||
      typeof workbench !== "string" || !uuid.test(workbench) || input.os !== os || typeof name !== "string" ||
      !name.trim() || [...name].length > 60 || /\p{Cc}/u.test(name)) throw new Error();
  if ([pairing, code, expectedGeneration, expiresAt].some(value => value !== undefined) &&
      (typeof pairing !== "string" || !uuid.test(pairing) || typeof code !== "string" || !/^[\w-]{43}$/.test(code) || !Number.isSafeInteger(expectedGeneration) ||
       expectedGeneration < 0 || typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt)))) throw new Error();
  return input;
}

function userOwned(entry) {
  return !process.getuid || (entry.uid === process.getuid() && !(entry.mode & 0o022));
}

async function directory(root, platform) {
  let path = root;
  for (const part of ["cache", digest(platform), "v1"]) {
    path = join(path, part);
    await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const entry = await lstat(path);
    if (!entry.isDirectory() || !userOwned(entry)) throw new InvalidMenu();
  }
  return path;
}

function checkAsset(asset) {
  if (!Number.isSafeInteger(asset?.bytes) || asset.bytes < 1 || asset.bytes > limit ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new InvalidMenu();
}

// Load exactly the bytes that were checked. Running the interactive function is a separate, one-shot step.
async function validate(record, platform) {
  if (record?.format !== 1 || record.platform !== platform) throw new InvalidMenu();
  checkAsset(record);
  const bytes = Buffer.from(record.source, "base64");
  if (bytes.length !== record.bytes || digest(bytes) !== record.sha256) throw new InvalidMenu();
  const { runMenu } = await moduleFrom(bytes.toString("base64")).catch(() => { throw new InvalidMenu(); });
  if (typeof runMenu !== "function") throw new InvalidMenu();
  return { record, runMenu };
}

async function cached(path, platform) {
  for (const file of ["current.json", "previous.json"]) {
    try {
      const name = join(path, file);
      const stat = await lstat(name);
      if (!stat.isFile() || !userOwned(stat) || stat.size > 2 * limit || stat.nlink !== 1) continue;
      return await validate(JSON.parse(await readFile(name, "utf8")), platform);
    } catch { /* A damaged current entry must not hide the last known good one. */ }
  }
}

async function publish(path, next, prior) {
  // Serialize the short publish step only. A crashed writer leaves the previous record readable.
  const lock = join(path, "publish.lock");
  const guard = await open(lock, "wx", 0o600).catch(async error => {
    if (error.code !== "EEXIST") throw error;
    if (Date.now() - (await lstat(lock)).mtimeMs > 60_000) await rm(lock);
  });
  if (!guard) return;
  const temp = join(path, randomUUID() + ".tmp");
  try {
    const live = await cached(path, next.platform);
    if (live?.record.sha256 !== prior?.sha256) return;
    async function replace(file, record) {
      await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      await rename(temp, join(path, file));
    }
    if (prior && prior.sha256 !== next.sha256) await replace("previous.json", prior);
    await replace("current.json", next);
  } finally {
    await guard.close();
    await rm(lock, { force: true });
    await rm(temp, { force: true });
  }
}

async function body(response, max) {
  if (!response.ok || !response.body) throw new Error();
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new InvalidMenu();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function update(platform, prior, signal) {
  const url = platform + "/downloads/local-workbench/v1/";
  const headers = prior?.record.etag ? { "If-None-Match": prior.record.etag } : {};
  const manifest = await fetch(url + "release.json", { redirect: "error", signal, headers });
  if (manifest.status === 304 && prior) return prior;
  const text = await body(manifest, limit);
  let release;
  try { release = JSON.parse(text); } catch { throw new InvalidMenu(); }
  if (release?.format !== 1 || release.management?.format !== 1 || !Array.isArray(release.targets) ||
      !release.targets.some(target => target?.os === os && target.arch === process.arch)) throw new InvalidMenu();
  const { menu } = release.management;
  checkAsset(menu);
  const etag = manifest.headers.get("etag");
  if (prior && menu.sha256 === prior.record.sha256 && menu.bytes === prior.record.bytes)
    return { ...prior, record: { ...prior.record, etag } };
  const response = await fetch(url + "manage.mjs", { redirect: "error", signal });
  const bytes = await body(response, menu.bytes);
  return validate({ format: 1, platform, bytes: menu.bytes, sha256: menu.sha256, etag, source: bytes.toString("base64") }, platform);
}

export async function selectMenu(root, platform) {
  const path = await directory(root, platform);
  const prior = await cached(path, platform);
  const signal = AbortSignal.timeout(5000);
  try {
    const current = await update(platform, prior, signal);
    signal.throwIfAborted();
    if (current !== prior) await publish(path, current.record, prior?.record);
    return { runMenu: current.runMenu, online: true };
  } catch (error) {
    if (!prior) throw error;
    console.error(error instanceof InvalidMenu ?
      message("菜单更新失败，正在使用上一次可用版本。", "Menu update failed. Using the last working version.") :
      message("无法连接平台，正在使用本地菜单。", "Cannot reach the platform. Using the local menu."));
    return { runMenu: prior.runMenu, online: false };
  }
}

export async function start() {
  const [root, npm, file] = process.argv.slice(1);
  let failure = message("请从控制台重新下载适用于本机的管理脚本。", "Download the management script for this system again.");
  try {
    const script = await readFile(file, "utf8");
    const input = parseInput(script.match(/^# MS_INPUT=(\S+)$/m)?.[1]);
    const installer = script.match(/^# MS_INSTALLER=(\S+)$/m)?.[1];
    if (!installer) throw new Error();
    let menu;
    for (;;) {
      try { menu = await selectMenu(root, input.platform); break; }
      catch {
        console.error(message("此电脑尚无可用的本地菜单。请检查网络和本机目录权限后重试。",
          "No usable menu on this computer. Check the network and local folder permissions."));
        if (!process.stdin.isTTY) { process.exitCode = 1; return; }
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          if (!/^y$/i.test(await rl.question(message("重新下载菜单？[y/N] ", "Retry menu download? [y/N] ")))) return;
        } finally { rl.close(); }
      }
    }
    failure = message("管理脚本执行失败，请检查本机安装。", "Management failed. Check the local installation.");
    const prepare = async () => {
      if (!menu.online) throw new Error();
      const module = await moduleFrom(installer);
      return module.prepare(root, npm, input.platform);
    };
    await menu.runMenu({ root, input, online: menu.online, prepare });
  } catch {
    console.error(failure);
    process.exitCode = 1;
  }
}
