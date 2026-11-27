export type SkillUploadFile = { file: File; path: string };

/** Retains the paths produced by the folder picker and the ZIP filename. */
export function selectedSkillFiles(files: readonly File[]): SkillUploadFile[] {
  return files.map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

/** Reads folder drops without losing nested paths or entries returned in later browser batches. */
export async function readSkillDrop(items: readonly DataTransferItem[], fallback: readonly File[]) {
  const entries = items.filter(({ kind }) => kind === "file").map((item) => ({
    entry: item.webkitGetAsEntry?.(), file: item.getAsFile?.(),
  }));
  if (entries.every(({ entry }) => !entry)) return selectedSkillFiles(fallback);
  const found: SkillUploadFile[] = [];
  async function visit(entry: FileSystemEntry): Promise<void> {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      found.push({ file, path: entry.fullPath.replace(/^\//, "") });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await visit(child);
      }
    }
  }
  for (const { entry, file } of entries) {
    if (entry) await visit(entry);
    else if (file) found.push(...selectedSkillFiles([file]));
  }
  return found;
}
