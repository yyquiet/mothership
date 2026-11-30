import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkillArtifacts } from "../artifacts";

test("artifact collection keeps referenced packages and removes only unused digest directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-collection-"));
  const artifacts = createSkillArtifacts(root);
  try {
    const upload = await artifacts.start();
    for (const digest of ["a".repeat(64), "b".repeat(64)]) {
      const id = crypto.randomUUID();
      await artifacts.stageFile(upload, id, "c".repeat(64), Buffer.from("bytes"));
      await artifacts.promote(upload, id, digest);
    }
    await artifacts.collect(new Set(["a".repeat(64)]));
    expect(await readdir(join(root, "objects"))).toEqual(["a".repeat(64)]);
    await artifacts.collect(new Set());
    expect(await readdir(join(root, "objects"))).toEqual([]);
    await artifacts.collect(new Set());
  } finally { await rm(root, { recursive: true, force: true }); }
});
