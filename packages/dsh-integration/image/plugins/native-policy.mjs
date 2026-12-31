import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { readPluginArchive } from "@mothership/plugins/inspection";

// 与 DSH 的 anchorPathSpec 一致：点开头的相对路径按启动目录解析，其余文件参数由 pnpm 在 profile 中解析。
function localSource(spec, profile) {
  const path = spec.replace(/^(?:file|link):/, "");
  if (isAbsolute(path)) return path;
  if (/^\.{1,2}(?:[/\\]|$)/.test(path)) return resolve(profile.cwd, path);
  if (path !== spec || (!spec.includes(":") && /\.(?:tgz|tar\.gz)$/i.test(spec))) return resolve(profile.dir, path);
}

// 归档名不代表包名。复用平台的有界归档读取器，不解包到磁盘，也不执行包内代码。
async function localPackageName(path) {
  const info = await stat(path);
  let manifest;
  if (info.isDirectory()) {
    const file = join(path, "package.json");
    const meta = await stat(file);
    if (!meta.isFile() || meta.size > 1024 * 1024) return;
    manifest = await readFile(file);
  } else if (info.isFile()) {
    const { files } = await readPluginArchive(createReadStream(path), {});
    manifest = files.get("package.json")?.bytes;
  }
  if (!manifest || manifest.length > 1024 * 1024) return;
  const name = JSON.parse(manifest.toString("utf8")).name;
  if (typeof name === "string" && name) return name;
}

/** Typert 在调用时读取 Service 方法。操作通知不具备否决权，必须在原生写入前复核来源和策略。 */
export function guardNative(native, installer, origin, profile) {
  const restore = [];
  function wrap(key, action) {
    const descriptor = Object.getOwnPropertyDescriptor(native, key);
    const original = native[key].bind(native);
    const value = (...args) => action(original, ...args);
    Object.defineProperty(native, key, { configurable: true, writable: true, value });
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(native, key)?.value !== value) return;
      if (descriptor) Object.defineProperty(native, key, descriptor);
      else delete native[key];
    });
    return original;
  }
  const reason = "management-required";
  const denied = (target, stage, code = reason) => ({ changed: false, application: "failed", stage, target, error: { code } });
  const bundles = wrap("listBundles", async (list, ...args) => {
    const rows = await list(...args);
    // rc.5 的 removeBundle 会再次读取 this.listBundles()；只对受信调用链保留原始清单。
    if (origin.getStore()) return rows;
    const locked = await installer.protectedPackages(rows);
    return rows.map(pkg => locked.has(pkg.name) ? { ...pkg, removable: false, readOnlyReason: reason } : pkg);
  });
  async function lockedEntries(fresh) {
    const rows = await bundles();
    const locked = await installer.protectedPackages(rows, fresh);
    return new Set(rows.filter(pkg => pkg.enabled && locked.has(pkg.name)).flatMap(pkg => pkg.rows.map(row => row.entryId)));
  }
  wrap("listPlugins", async (list, ...args) => {
    const rows = await list(...args);
    if (origin.getStore()) return rows;
    const entries = await lockedEntries(false);
    return rows.map(row => entries.has(row.entryId) ? { ...row, readOnlyReason: reason } : row);
  });
  wrap("setPluginEnabled", async (set, id, enabled) =>
    !enabled && (await lockedEntries(true)).has(id) ? denied(id, "enable") : set(id, enabled));
  const locked = async name => (await installer.protectedPackages(await bundles({ names: [name] }), true)).has(name);
  wrap("setBundleEnabled", async (set, name, enabled) =>
    !enabled && await locked(name) ? denied(name, "enable") : set(name, enabled));
  wrap("removeBundle", async (remove, name) => await locked(name) ? denied(name, "remove") : remove(name));
  wrap("installBundle", async (install, spec, ...args) => {
    if (typeof spec !== "string") return denied("", "install", "invalid-spec");
    const value = spec.trim();
    const path = localSource(value, profile);
    if (path) {
      // 未管理任何包时完全沿用原生安装。存在受保护包时，不允许无法识别名称的本地来源直接写入。
      const names = await installer.protectedPackages(await bundles(), true);
      if (names.size) {
        const name = await localPackageName(path).catch(() => undefined);
        if (!name) return denied(spec, "install", "invalid-spec");
        if (names.has(name)) return denied(name, "install");
      }
    } else {
      // 包名中的首个 @ 可能属于 scope；只去掉其后的版本或别名参数。
      const at = value.indexOf("@", 1);
      const name = at < 0 ? value : value.slice(0, at);
      if (/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) && await locked(name)) return denied(name, "install");
    }
    return install(spec, ...args);
  });
  wrap("updateBundle", async (update, name, version, ...args) => {
    const rows = await bundles({ names: [name] });
    if (!(await installer.protectedPackages(rows, true)).has(name)) return update(name, version, ...args);
    return { from: rows.find(pkg => pkg.name === name).version, to: version, step: "check", result: denied(name, "remove") };
  });
  return () => { for (const undo of restore.reverse()) undo(); };
}
