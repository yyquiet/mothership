import { isSkillManifest, legacySkillEntrypoint, type SkillDefinition } from "../contracts";

export type DisplayFile = { path: string; size: number };
export type FileTreeNode = { key: string; title: string; isLeaf: boolean; children?: FileTreeNode[] };

/** Binds draft bytes to the displayed manifest while immutable releases already have version-specific URLs. */
export function skillFileUrl(base: string, path: string, revision?: number, preview?: "image") {
  return base + "/file?" + new URLSearchParams({ path, ...(revision !== undefined && { revision: String(revision) }), ...(preview && { preview }) });
}

/** Downloads the same package revision shown by the file tree. */
export function skillArchiveUrl(base: string, revision?: number) {
  return base + "/archive" + (revision === undefined ? "" : "?revision=" + revision);
}

/** Supplies the file list for package and migrated textual versions. */
export function displayFiles(definition: SkillDefinition, name: string): DisplayFile[] {
  if (isSkillManifest(definition)) return definition.files;
  const encoder = new TextEncoder();
  return [
    { path: "SKILL.md", size: encoder.encode(legacySkillEntrypoint(name, definition)).length },
    ...(definition.files ?? []).map(({ path, text }) => ({ path, size: encoder.encode(text).length })),
  ];
}

/** Keeps matched files in their original directory hierarchy. */
export function buildFileTree(name: string, files: DisplayFile[], search: string, language: string) {
  const root: FileTreeNode = { key: "", title: name, isLeaf: false, children: [] };
  const directories = new Map([["", root]]);
  const filter = search.trim().normalize("NFC").toLowerCase();
  for (const file of files) {
    if (!file.path.normalize("NFC").toLowerCase().includes(filter)) continue;
    const segments = file.path.split("/");
    let cursor = root;
    for (const [index, title] of segments.entries()) {
      const key = segments.slice(0, index + 1).join("/");
      if (index === segments.length - 1) {
        cursor.children!.push({ key, title, isLeaf: true });
      } else {
        let child = directories.get(key);
        if (!child) {
          child = { key, title, isLeaf: false, children: [] };
          directories.set(key, child);
          cursor.children!.push(child);
        }
        cursor = child;
      }
    }
  }
  const collator = new Intl.Collator(language);
  for (const directory of directories.values())
    directory.children!.sort((a, b) => Number(a.isLeaf) - Number(b.isLeaf) || collator.compare(a.title, b.title));
  return { root, directories: [...directories.keys()], hasFiles: !!root.children?.length };
}

/** Formats visible binary units with consistent precision. */
export function byteSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}
