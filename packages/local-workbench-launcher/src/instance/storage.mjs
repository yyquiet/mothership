import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

/** Makes an instance-owned directory with no access for other POSIX users. */
export function makePrivate(path) {
  return mkdir(path, { recursive: true, mode: 0o700 });
}

/** Publishes a private record only after its complete contents are written and synced. */
export async function writePrivate(path, value) {
  await publishPrivate(path, value, rename);
}

async function publishPrivate(path, value, publish) {
  await makePrivate(dirname(path));
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally { await file.close(); }
    await publish(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
}

/** Reads a private record, treating only a missing file as absent. */
export async function readRecord(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const execute = promisify(execFile);

async function startedAt(pid) {
  try {
    const result = process.platform === "win32" ?
      await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "(Get-Process -Id " + pid + " -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"],
      { windowsHide: true, timeout: 3000 }) :
      await execute("ps", ["-p", String(pid), "-o", "lstart="],
        { env: { ...process.env, LC_ALL: "C" }, timeout: 1000 });
    return result.stdout.trim() || null;
  } catch { return null; }
}

/** Acquires a per-instance lock without reclaiming a PID whose identity is ambiguous. */
export async function acquireLock(path) {
  const started = await startedAt(process.pid);
  const owner = { owner: randomUUID(), pid: process.pid, bootEpoch: Date.now(), started };
  for (;;) {
    // A killed writer must never expose an empty lock. link atomically fails if another owner won.
    try { await publishPrivate(path, owner, link); break; }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const prior = await readRecord(path).catch(() => null);
      if (!prior || !Number.isSafeInteger(prior.pid) || prior.pid <= 0 ||
          prior.bootEpoch > Date.now() - 1000) return null;
      try {
        process.kill(prior.pid, 0);
        const currentStart = await startedAt(prior.pid);
        if (!currentStart || !prior.started || currentStart === prior.started) return null;
      } catch (failure) { if (failure.code !== "ESRCH") return null; }
      // Exclusive acquisition must also protect removal of the stale record from a second contender.
      const staleGuard = await open(path + ".reclaim", "wx", 0o600).catch((failure) => {
        if (failure.code !== "EEXIST") throw failure;
        return null;
      });
      if (!staleGuard) return null;
      try {
        const current = await readRecord(path);
        if (current?.owner === prior.owner) await unlink(path);
      } finally {
        await staleGuard.close();
        await unlink(path + ".reclaim");
      }
    }
  }
  return async () => { await unlink(path); };
}
