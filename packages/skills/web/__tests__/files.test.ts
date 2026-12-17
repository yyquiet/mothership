import { expect, test } from "bun:test";
import { buildFileTree } from "../files";

test("Skill file search preserves every parent and displays only the original file basename", () => {
  const { root, directories, hasFiles } = buildFileTree("docs", [
    { path: "SKILL.md", size: 10 }, { path: "references/process/quality/checklist.md", size: 8 },
    { path: "references/notes.txt", size: 4 },
  ], "CHECKLIST", "en-US");
  expect(hasFiles).toBe(true);
  expect(directories).toEqual(["", "references", "references/process", "references/process/quality"]);
  expect(root.children?.[0]?.children?.[0]?.children?.[0]?.children).toEqual([
    { key: "references/process/quality/checklist.md", title: "checklist.md", isLeaf: true },
  ]);
});

test("file, image and ZIP URLs bind only draft downloads to their observed revision", async () => {
  const { skillFileUrl, skillArchiveUrl } = await import("../files");
  expect(skillFileUrl("/draft", "docs/guide.md", 7)).toBe("/draft/file?path=docs%2Fguide.md&revision=7");
  expect(skillFileUrl("/draft", "image.svg", 7, "image")).toBe("/draft/file?path=image.svg&revision=7&preview=image");
  expect(skillArchiveUrl("/draft", 7)).toBe("/draft/archive?revision=7");
  expect(skillFileUrl("/versions/id", "file.txt")).toBe("/versions/id/file?path=file.txt");
  expect(skillArchiveUrl("/versions/id")).toBe("/versions/id/archive");
});
