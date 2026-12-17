import { expect, test } from "bun:test";
import type { BrowserApi } from "@mothership/ui";
import type { PluginFile, PluginFilePreview } from "../../contracts";
import { pluginFileChanges, readPluginFileDiff } from "../file-diff";

const oldTarget = { resourceId: "740408fc-d01c-464f-9d39-d81383063afe", versionId: "07305b84-ffc1-4fca-824f-a273dfb3be20" };
const newTarget = { submissionId: "8f3a11e0-24b3-4816-baa6-b99499922a02" };
const oldSha = "a".repeat(64);
const newSha = "b".repeat(64);
const oldFile = "/api/plugins/740408fc-d01c-464f-9d39-d81383063afe/versions/07305b84-ffc1-4fca-824f-a273dfb3be20/file?path=";
const pendingFile = "/api/plugins/submissions/8f3a11e0-24b3-4816-baa6-b99499922a02/file?path=";

function transport(responses: Record<string, PluginFilePreview>) {
  const paths: string[] = [];
  const api: BrowserApi = Object.assign(async <T>(path: string) => {
    paths.push(path);
    if (!(path in responses)) throw new Error(`Unexpected file request: ${path}`);
    return responses[path] as T;
  }, {
    receipt: async () => { throw new Error("Unexpected submission receipt"); },
    page: async () => { throw new Error("Unexpected paginated request"); },
    raw: async () => { throw new Error("Text comparison must use the JSON preview"); },
  });
  return { api, paths };
}

function file(path: string, sha256: string, size = 60): PluginFile { return { path, size, sha256 }; }
function preview(path: string, sha256: string, text: string | null): PluginFilePreview {
  return { ...file(path, sha256), text };
}

test("a same-path modification compares the old immutable version and the new frozen submission", async () => {
  const path = "dist/a #.js";
  const { api, paths } = transport({
    [`${oldFile}dist%2Fa%20%23.js`]: preview(path, oldSha, "shared\nold source\n"),
    [`${pendingFile}dist%2Fa%20%23.js`]: preview(path, newSha, "shared\nnew source\n"),
  });
  const changes = pluginFileChanges({ files: [file(path, oldSha), file("same.js", oldSha)], target: oldTarget },
    { files: [file(path, newSha), file("same.js", oldSha)], target: newTarget });
  expect(changes.map(({ kind, path }) => [kind, path])).toEqual([["changed", "dist/a #.js"]]);
  expect(await readPluginFileDiff(api, changes[0]!)).toEqual({ status: "ready", lines: [
    { kind: "context", text: "shared" }, { kind: "removed", text: "old source" }, { kind: "added", text: "new source" },
  ] });
  expect(paths).toEqual([`${oldFile}dist%2Fa%20%23.js`, `${pendingFile}dist%2Fa%20%23.js`]);
});

test("a deleted file shows the source from the old release without querying the new package", async () => {
  const { api, paths } = transport({ [`${oldFile}removed.md`]: preview("removed.md", oldSha, "<script>plain text</script>\n\nlast line") });
  const changes = pluginFileChanges({ files: [file("removed.md", oldSha)], target: oldTarget }, { files: [], target: newTarget });
  expect(changes.map(({ kind, path }) => [kind, path])).toEqual([["removed", "removed.md"]]);
  expect(await readPluginFileDiff(api, changes[0]!)).toEqual({ status: "ready", lines: [
    { kind: "removed", text: "<script>plain text</script>" }, { kind: "removed", text: "" }, { kind: "removed", text: "last line" },
  ] });
  expect(paths).toEqual([`${oldFile}removed.md`]);
});

test("binary and oversize or overly complex source keep the file classification without a misleading text diff", async () => {
  const { api, paths } = transport({ [`${oldFile}binary`]: preview("binary", oldSha, null),
    [`${pendingFile}binary`]: preview("binary", newSha, "source"),
    [`${pendingFile}too-many-lines`]: preview("too-many-lines", newSha, "\n".repeat(1001)) });
  const changes = pluginFileChanges({ files: [file("binary", oldSha)], target: oldTarget }, {
    files: [file("binary", newSha), file("too-many-bytes", newSha, 65_537), file("too-many-lines", newSha, 1001)], target: newTarget,
  });
  expect(await readPluginFileDiff(api, changes[0]!)).toEqual({ status: "unavailable" });
  expect(await readPluginFileDiff(api, changes[1]!)).toEqual({ status: "limit" });
  expect(await readPluginFileDiff(api, changes[2]!)).toEqual({ status: "limit" });
  expect(paths).toEqual([`${oldFile}binary`, `${pendingFile}binary`, `${pendingFile}too-many-lines`]);
});

test("disjoint source falls back when its edit distance exceeds the computation bound", async () => {
  const path = "many-replacements.txt";
  const { api } = transport({ [oldFile + path]: preview(path, oldSha, "before\n".repeat(201)),
    [pendingFile + path]: preview(path, newSha, "after\n".repeat(201)) });
  const [change] = pluginFileChanges({ files: [file(path, oldSha)], target: oldTarget },
    { files: [file(path, newSha)], target: newTarget });
  expect(await readPluginFileDiff(api, change!)).toEqual({ status: "limit" });
});
