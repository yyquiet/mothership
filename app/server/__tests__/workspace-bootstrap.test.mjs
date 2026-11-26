import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("trusted bootstrap initializes direct directories and rejects symlink roots or direct children", async () => {
  const { prepareData } = await import("../../../packages/dsh-integration/image/bootstrap.mjs");
  const root = await mkdtemp(join(tmpdir(), "dsh-bootstrap-"));
  try {
    const data = join(root, "data"),
      other = join(root, "other");
    await mkdir(data);
    await mkdir(other);
    await symlink(data, join(root, "alias"));
    await expect(prepareData(join(root, "alias"), process.getuid(), process.getgid())).rejects.toThrow();
    await symlink(other, join(data, "home"));
    await expect(prepareData(data, process.getuid(), process.getgid())).rejects.toThrow();
    await rm(join(data, "home"));
    await prepareData(data, process.getuid(), process.getgid());
    await writeFile(join(data, "workspace", "keep"), "member");
    await symlink(other, join(data, "workspace", "private-link"));
    const before = await stat(join(data, "workspace", "keep"));
    await prepareData(data, process.getuid(), process.getgid());
    const after = await stat(join(data, "workspace", "keep"));
    expect(after.ctimeMs).toBe(before.ctimeMs);
    expect((await stat(join(data, "agents"))).isDirectory()).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
