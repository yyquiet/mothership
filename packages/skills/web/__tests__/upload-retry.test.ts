import { expect, test } from "bun:test";
import type { SkillInspection } from "../../contracts";
import { retryPreview, retrySelections, type ResultRow } from "../upload-retry";

const preview: SkillInspection = {
  uploadId: "second", failures: [], packages: ["b", "a"].map(name => ({
    name, id: "new-" + name, existing: null, unchanged: false, diff: { added: [], removed: [], changed: [] },
    manifest: { format: 1, name, description: name, files: [], digest: name, totalBytes: 0 },
  })),
};

test("partial import after reinspection retries the skipped failure against the new preview only", () => {
  const conflict: ResultRow = { name: "a", requestId: "original", result: {
    status: "failed", id: "old-a", error: "changed", reinspectionRequired: true,
  } };
  const skipped: ResultRow = { name: "b", requestId: "original", result: { status: "failed", id: "old-b", error: "failed" } };
  expect(retrySelections(preview, [conflict, skipped])).toBeUndefined();
  expect(retrySelections(preview, [skipped])).toEqual(["new-b"]);
  expect(skipped).toMatchObject({ requestId: "original", result: { id: "old-b" } });
  expect(retrySelections({ ...preview, packages: [] }, [skipped])).toBeUndefined();
  expect(retrySelections({ ...preview, packages: [{ ...preview.packages[0], unchanged: true }] }, [skipped])).toBeUndefined();
});

test("reinspection keeps the failed root ZIP and its full diagnostic on current and legacy servers", () => {
  for (const name of ["a", "archive.zip"]) {
    const failure = { name, error: "staging", code: "SKILL_STAGING_FAILED", details: { params: {} } };
    const next = retryPreview({ ...preview, packages: [], failures: [failure] }, ["a"], ["archive.zip"]);
    expect(next.failures[0]).toBe(failure);
  }
  const partial = retryPreview({ ...preview, failures: [{ name: "other", error: "outside" }] }, ["b"], ["archive.zip"]);
  expect(partial.packages.map(item => item.id)).toEqual(["new-b"]);
  expect(partial.failures).toEqual([]);
});
