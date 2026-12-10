import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireLock, writePrivate } from "../instance/storage.mjs";

test("a prior ownership record whose PID has been reused doesn't block recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mothership-instance-lock-"));
  try {
    const path = join(directory, "supervisor.lock");
    await writePrivate(path, { owner: "old-instance", pid: process.pid, bootEpoch: Date.now() - 10_000, started: "expired" });
    const release = await acquireLock(path);
    expect(release).toBeFunction();
    try { expect(await acquireLock(path)).toBeNull(); }
    finally { await release?.(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
