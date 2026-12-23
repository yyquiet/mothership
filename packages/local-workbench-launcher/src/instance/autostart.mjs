import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isatty } from "node:tty";
import { LauncherError } from "../diagnostics.mjs";
import { text } from "../messages.mjs";
import { readIdentity, withPairLock } from "./identity.mjs";
import { acquireLock, readRecord, writePrivate } from "./storage.mjs";

// stdin belongs to the bootstrap script / pairing code. Read only from a real console.
function askAtTerminal() {
  const output = process.stderr.isTTY ? process.stderr : process.stdout;
  if (!output.isTTY) return;
  let fd;
  // A bare CONIN$ is resolved relative to the working directory by Node on Windows.
  try { fd = openSync(process.platform === "win32" ? String.raw`\\.\CONIN$` : "/dev/tty", "r"); }
  catch { return; }
  try {
    if (!isatty(fd)) return;
    const buffer = Buffer.alloc(256);
    for (;;) {
      writeSync(output.fd, text("AUTOSTART_ASK"));
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) return;
      const input = buffer.toString("utf8", 0, n);
      if (!input.endsWith("\n") || input.trim().length > 3) return;
      if (/^(?:y|yes)?$/i.test(input.trim())) return true;
      if (/^no?$/i.test(input.trim())) return false;
    }
  } finally { closeSync(fd); }
}

async function readSetting(item, key) {
  try {
    const result = await item.enabled();
    if (typeof result !== "boolean") throw new LauncherError(key);
    return result;
  }
  catch { throw new LauncherError(key); }
}

/** Only interactive pair/resume may ask. A manual toggle has no automatic retry path. */
export async function configureAutostart(options, makeItem) {
  const { path, platform, workbench, instanceId, toggle = false, ask = askAtTerminal } = options;
  const file = join(path, "autostart.json");
  const release = await acquireLock(join(path, "run", "autostart.lock"));
  if (!release) throw new LauncherError("AUTOSTART_BUSY");
  try {
    const previous = await readRecord(file);
    const first = !toggle && !previous?.answered;
    const choice = first ? await ask() : undefined;
    if (first && choice === undefined) return;
    // Remember the answer even when a concurrent pairing prevents registration.
    // The system item still requires a second identity check under the pairing lock.
    if (first) {
      const current = await readIdentity(path, platform, workbench);
      if (current.instanceId !== instanceId) throw new LauncherError("BINDING");
      await writePrivate(file, { answered: true });
    }
    return await withPairLock(path, async () => {
      const identity = await readIdentity(path, platform, workbench);
      if (instanceId && identity.instanceId !== instanceId) throw new LauncherError("BINDING");
      const item = makeItem({ ...options, executable: process.execPath, instanceId: identity.instanceId });
      const enabled = await readSetting(item, "AUTOSTART_READ");
      const target = toggle ? !enabled : choice ?? enabled;
      // Refresh paths after a manual upgrade, but never re-enable a disabled system item.
      if (target || enabled) {
        let failed = false;
        try { await item.set(target); }
        catch { failed = true; }
        const actual = await readSetting(item, "AUTOSTART_UNKNOWN");
        if (actual !== target) throw new LauncherError("AUTOSTART_FAILED");
        if (failed) throw new LauncherError("AUTOSTART_UNKNOWN");
      }
      try { await writePrivate(file, { answered: true, enabled: target }); }
      catch { throw new LauncherError("AUTOSTART_UNKNOWN"); }
      if (toggle || first) return target ? "AUTOSTART_ON" : "AUTOSTART_OFF";
    });
  } finally { await release(); }
}
