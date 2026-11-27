import { expect, test } from "bun:test";
import { buildFileTree } from "../files";

test("Skill file search preserves every parent and displays only the original file basename", () => {
  const { root, directories, hasFiles } = buildFileTree("docs", [
    { path: "SKILL.md", size: 10 }, { path: "references/process/quality/checklist.md", size: 8 },
    { path: "references/notes.txt", size: 4 },
  ], "CHECKLIST");
  expect(hasFiles).toBe(true);
  expect(directories).toEqual(["", "references", "references/process", "references/process/quality"]);
  expect(root.children?.[0]?.children?.[0]?.children?.[0]?.children).toEqual([
    { key: "references/process/quality/checklist.md", title: "checklist.md", isLeaf: true },
  ]);
});
