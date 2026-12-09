import { expect, test } from "bun:test";

async function helpers() {
  const mod = await import("../image/plugins/author-provenance.mjs").catch(() => ({}));
  expect(typeof mod.previewSourceProjects).toBe("function");
  expect(typeof mod.freezePreviewSources).toBe("function");
  return mod;
}

test("a newly composed preview records its actual source projects once", async () => {
  const { previewSourceProjects } = await helpers();
  expect(previewSourceProjects({ compositionInput: {}, composition: [
    { projectId: "installed/a", packageName: "a" }, { projectId: "installed/a", packageName: "a" },
    { projectId: "workspace/b", packageName: "b" },
  ] })).toEqual([{ projectId: "installed/a", packageName: "a" }, { projectId: "workspace/b", packageName: "b" }]);
});

test("an existing archive never follows another workbench's historical composition locations", async () => {
  const { previewSourceProjects } = await helpers();
  expect(previewSourceProjects({ projectId: "installed/suite", packageName: "suite", composition: [{ projectId: "workspace/old", packageName: "old" }] }))
    .toEqual([{ projectId: "installed/suite", packageName: "suite" }]);
});

test("confirmation excludes stale cards, freezes observations and fills pending Git reads without blocking", async () => {
  const { freezePreviewSources } = await helpers();
  const preview = { compositionInput: {}, composition: [{ projectId: "installed/a", packageName: "a" }, { projectId: "installed/b", packageName: "b" }] };
  const a = { projectId: "installed/a", packageName: "a", repository: null, directory: ".", commit: "a".repeat(40), branch: "main", remote: "origin", git: "available", worktree: "dirty", push: "pushed", checkedAt: "2026-12-09T01:00:00.000Z" };
  const result = freezePreviewSources(preview, [a, { ...a, projectId: "installed/stale" }]);
  a.commit = "b".repeat(40);
  expect(result).toHaveLength(2);
  expect(result[0]).toMatchObject({ commit: "a".repeat(40), worktree: "dirty", push: "pushed" });
  expect(result[1]).toMatchObject({ projectId: "installed/b", git: "unreadable", push: "unverified" });
});
