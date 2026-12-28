import { expect, spyOn, test } from "bun:test";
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

test("a failed lock write cannot leave the next management command permanently busy", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mothership-management-lock-"));
  try {
    const path = join(directory, "management.lock");
    // Fail while preparing the owner record, after an in-place writer would have created an empty lock.
    const stringify = JSON.stringify;
    const fault = spyOn(JSON, "stringify").mockImplementation((value, ...rest) => {
      if (value?.owner && value.pid === process.pid) throw new Error("record unavailable");
      return stringify(value, ...rest);
    });
    try { await expect(acquireLock(path)).rejects.toThrow("record unavailable"); }
    finally { fault.mockRestore(); }
    const contenders = await Promise.all([acquireLock(path), acquireLock(path)]);
    expect(contenders.filter(Boolean)).toHaveLength(1);
    await contenders.find(Boolean)();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
