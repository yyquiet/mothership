import { expect, test } from "bun:test";
import { readSkillDrop } from "../upload-files";

function file(path: string) {
  const name = path.split("/").at(-1)!;
  return { isFile: true, isDirectory: false, name, fullPath: path,
    file: (success: (file: File) => void) => success(new File([path], name)),
  } as FileSystemFileEntry;
}

function folder(path: string, batches: FileSystemEntry[][]) {
  return { isFile: false, isDirectory: true, name: path.split("/").at(-1), fullPath: path,
    createReader: () => {
      let next = 0;
      return { readEntries: (success: (entries: FileSystemEntry[]) => void) => success(batches[next++] ?? []) };
    },
  } as FileSystemDirectoryEntry;
}

test("reads every batch of drag-and-drop directory entries with paths relative to the drop root", async () => {
  const references = folder("/my-skill/references", [[file("/my-skill/references/steps.md")]]);
  const dropped = folder("/my-skill", [[file("/my-skill/SKILL.md")], [references], [file("/my-skill/example.txt")]]);
  const items: DataTransferItem[] = [{ kind: "file", type: "", webkitGetAsEntry: () => dropped,
    getAsFile: () => null, getAsString: () => {} }];
  const result = await readSkillDrop(items, []);
  expect(result.map(({ file, path }) => [file.name, path])).toEqual([
    ["SKILL.md", "my-skill/SKILL.md"], ["steps.md", "my-skill/references/steps.md"], ["example.txt", "my-skill/example.txt"],
  ]);
});

test("falls back to the dropped ZIP when the browser has no directory entry", async () => {
  const zip = new File(["zip"], "my-skill.zip");
  expect(await readSkillDrop([], [zip])).toEqual([{ file: zip, path: "my-skill.zip" }]);
});
