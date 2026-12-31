/** Typert 在调用时读取 Service 方法。操作通知不具备否决权，必须在原生写入前复核来源和策略。 */
export function guardNative(native, installer, origin) {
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
  const denied = (target, stage) => ({ changed: false, application: "failed", stage, target, error: { code: reason } });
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
  wrap("updateBundle", async (update, name, version, ...args) => {
    const rows = await bundles({ names: [name] });
    if (!(await installer.protectedPackages(rows, true)).has(name)) return update(name, version, ...args);
    return { from: rows.find(pkg => pkg.name === name).version, to: version, step: "check", result: denied(name, "remove") };
  });
  return () => { for (const undo of restore.reverse()) undo(); };
}
