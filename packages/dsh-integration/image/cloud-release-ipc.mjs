import { fork } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createReleaseStore, releaseRoot } from "./cloud-release-install.mjs";

/** Runs the fixed installer with an exclusive unprivileged UID and private parent IPC. */
export function startReleaseInstaller({ uid, origin, dshVersion, instanceId, key }) {
  const child = fork(fileURLToPath(import.meta.url), [], {
    uid, gid: uid, stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { RELEASE_INSTALLER_ORIGIN: origin, RELEASE_INSTALLER_DSH_VERSION: dshVersion, INSTANCE: instanceId, KEY: key },
    cwd: "/opt/mothership",
  });
  let requestId = 0;
  let closed = false;
  const pending = new Map();
  function close() {
    closed = true;
    for (const { reject } of pending.values()) reject(Object.assign(new Error("Installer unavailable"), { code: "INTEGRITY_FAILED" }));
    pending.clear();
  }
  child.on("error", close).on("disconnect", close).on("exit", close);
  child.on("message", ({ id, value, code }) => {
    const reply = pending.get(id);
    if (!reply) return;
    pending.delete(id);
    if (code) reply.reject(Object.assign(new Error(code), { code }));
    else reply.resolve(value);
  });
  return (method, value) => new Promise((resolve, reject) => {
    if (closed) { reject(new Error("Installer unavailable")); return; }
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    child.send({ id, method, value }, error => {
      if (error && pending.delete(id)) reject(error);
    });
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.send) {
  const ready = createReleaseStore({
    root: releaseRoot, instanceId: process.env.INSTANCE, key: process.env.KEY, origin: process.env.RELEASE_INSTALLER_ORIGIN, dshVersion: process.env.RELEASE_INSTALLER_DSH_VERSION,
  });
  // Start listening synchronously so the initial request cannot arrive before the store has initialized.
  let queue = Promise.resolve();
  process.on("message", ({ id, method, value }) => {
    queue = queue.then(async () => {
      try {
        const store = await ready;
        if (!Object.hasOwn(store, method)) throw new Error("Invalid installer operation");
        process.send?.({ id, value: await store[method](value) });
      } catch (error) {
        process.send?.({ id, code: error.code ?? "INTEGRITY_FAILED" });
      }
    });
  });
  void ready.catch(() => undefined);
  process.once("disconnect", () => process.exit(0));
}
