import { diffLines } from "diff";
import type { BrowserApi } from "@mothership/ui";
import type { PluginFile } from "../contracts";
import { pluginAdminApi, type PluginFileTarget } from "./resource";

/** The manifest and API target belong to the same immutable submission or release. */
export type PluginFileSource = { files: PluginFile[]; target: PluginFileTarget };
type FileSide = { file: PluginFile; target: PluginFileTarget };
/** A changed path and the available immutable sides used to read its text. */
export type PluginFileChange = { path: string; kind: "added" | "changed" | "removed"; before?: FileSide; after?: FileSide };
type DiffLine = { kind: "context" | "added" | "removed"; text: string };

const maxBytes = 64 * 1024;
const maxLines = 1_000;
const maxEditLength = 400;

/** Classifies changes by exact manifest paths and file digests before loading any file contents. */
export function pluginFileChanges(previous: PluginFileSource | undefined, next: PluginFileSource): PluginFileChange[] {
  const before = new Map(previous?.files.map(file => [file.path, { file, target: previous.target }]));
  const changes: PluginFileChange[] = [];
  for (const file of next.files) {
    const old = before.get(file.path);
    before.delete(file.path);
    if (old?.file.sha256 === file.sha256) continue;
    changes.push({ path: file.path, kind: old ? "changed" : "added", before: old, after: { file, target: next.target } });
  }
  for (const [path, old] of before) changes.push({ path, kind: "removed", before: old });
  return changes;
}

function linesOf(text: string) {
  return text ? text.replace(/\n$/, "").split("\n") : [];
}

/** Reads only the selected path and bounds both the diff computation and the rendered source. */
export async function readPluginFileDiff(api: BrowserApi, change: PluginFileChange, signal?: AbortSignal):
  Promise<{ status: "ready"; lines: DiffLine[] } | { status: "unavailable" } | { status: "limit" }> {
  if ((change.before?.file.size ?? 0) + (change.after?.file.size ?? 0) > maxBytes) return { status: "limit" };
  const plugins = pluginAdminApi(api);
  const read = (side?: FileSide) => side ? plugins.file(side.target, side.file.path, signal) : undefined;
  const [before, after] = await Promise.all([read(change.before), read(change.after)]);
  if (before?.text === null || after?.text === null) return { status: "unavailable" };
  const oldText = before?.text ?? "";
  const newText = after?.text ?? "";
  if (oldText.length + newText.length > maxBytes) return { status: "limit" };
  const oldLines = linesOf(oldText);
  const newLines = linesOf(newText);
  if (oldLines.length + newLines.length > maxLines) return { status: "limit" };
  if (!change.before) return { status: "ready", lines: newLines.map(text => ({ kind: "added", text })) };
  if (!change.after) return { status: "ready", lines: oldLines.map(text => ({ kind: "removed", text })) };
  const groups = diffLines(oldText, newText, { maxEditLength });
  if (!groups) return { status: "limit" };
  return { status: "ready", lines: groups.flatMap(group => {
    const kind = group.added ? "added" : group.removed ? "removed" : "context";
    return linesOf(group.value).map(text => ({ kind, text }));
  }) };
}
