import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { inspectPluginArchive } from "../services/archive";
import { options, pluginBundle } from "./bundle-fixture";

test("indexes real streamed npm distribution bytes and computes server digests", async () => {
  const bytes = await pluginBundle();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.subarray(0, 40));
      c.enqueue(bytes.subarray(40));
      c.close();
    },
  });
  const result = await inspectPluginArchive(stream, options);
  const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
  expect(result.definition).toMatchObject({ size: bytes.length, sha256: hash(bytes), format: 1 });
  expect(result.definition).not.toHaveProperty("artifactId");
  const host = "export function apply(ctx) { return ctx; }";
  expect(result.definition.files).toContainEqual({ path: "dist/host.mjs", size: host.length, sha256: hash(host) });
  expect(result.unpackedBytes).toBe(result.definition.files.reduce((n, f) => n + f.size, 0));
});

for (const name of [
  "../notes",
  "outside/file",
  "package/../notes",
  "package/a/../b",
  "package/c:\\notes",
  "/package/notes",
]) {
  test("rejects non-package path " + name, async () => {
    await expect(inspectPluginArchive(await pluginBundle({ entries: [{ name }] }), options)).rejects.toMatchObject({
      code: "archive-path",
    });
  });
}
for (const type of ["symlink", "link", "block-device", "character-device", "fifo"] as const) {
  test("rejects non-regular entry " + type, async () => {
    await expect(
      inspectPluginArchive(
        await pluginBundle({ entries: [{ name: "package/extra", type, linkname: "dist/host.mjs" }] }),
        options,
      ),
    ).rejects.toMatchObject({ code: "archive-type" });
  });
}
for (const [first, second] of [
  ["abc", "abc"],
  ["abc", "ABC"],
  ["é", "e\u0301"],
  ["a", "a/b"],
  ["X/a", "x/b"],
]) {
  test("rejects conflicting paths " + JSON.stringify([first, second]), async () => {
    await expect(
      inspectPluginArchive(
        await pluginBundle({ entries: [first!, second!].map((name) => ({ name: "package/" + name })) }),
        options,
      ),
    ).rejects.toMatchObject({ code: "archive-path" });
  });
}
const limits = { compressedBytes: 65536, unpackedBytes: 65536, fileBytes: 4096, files: 10 };
for (const field of Object.keys(limits)) {
  test("enforces " + field + " while consuming the stream", async () => {
    await expect(
      inspectPluginArchive(await pluginBundle(), { ...options, limits: { ...limits, [field]: 1 } }),
    ).rejects.toMatchObject({ code: "archive-limit" });
  });
}
test("rejects truncated gzip and invalid trusted deployment limits", async () => {
  await expect(inspectPluginArchive((await pluginBundle()).subarray(0, -9), options)).rejects.toMatchObject({
    code: "invalid-archive",
  });
  await expect(
    inspectPluginArchive(await pluginBundle(), { ...options, limits: { ...limits, fileBytes: Infinity } }),
  ).rejects.toThrow();
});

test("stops pulling and cancels the source when compressed input exceeds its budget", async () => {
  const bytes = await pluginBundle();
  let consumed = 0,
    cancelled = false;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (consumed === bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.subarray(consumed, ++consumed));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  await expect(
    inspectPluginArchive(source, { ...options, limits: { ...limits, compressedBytes: 25 } }),
  ).rejects.toMatchObject({ code: "archive-limit" });
  expect(consumed).toBeLessThan(bytes.length);
  expect(cancelled).toBe(true);
});

test("directory headers do not use a regular file slot", async () => {
  const bytes = await pluginBundle({ entries: [{ name: "package/dist", type: "directory" }] });
  expect(
    (await inspectPluginArchive(bytes, { ...options, limits: { ...limits, files: 4 } })).definition.files,
  ).toHaveLength(4);
});
test("directory headers and implicit nodes have budgets before index expansion", async () => {
  const bounded = { ...options, limits: { ...limits, files: 5 } };
  const paths = Array.from({ length: 60 }, (_, i) => ({ name: "package/folder" + i, type: "directory" as const }));
  await expect(inspectPluginArchive(await pluginBundle({ entries: paths }), bounded)).rejects.toMatchObject({
    code: "archive-limit",
  });
  await expect(
    inspectPluginArchive(
      await pluginBundle({
        entries: [{ name: "package/" + Array.from({ length: 80 }, (_, i) => "p" + i).join("/") + "/notes" }],
      }),
      bounded,
    ),
  ).rejects.toMatchObject({ code: "archive-limit" });
});

test("an index budget failure cancels an unfinished upload stream", async () => {
  const entries = [
    ...Array.from({ length: 26 }, (_, i) => ({ name: "package/dir" + i, type: "directory" as const })),
    { name: "package/last", body: Array.from({ length: 1024 }, () => crypto.randomUUID()).join("") },
  ];
  const bytes = await pluginBundle({ entries });
  let consumed = 0,
    cancelled = false;
  const source = new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        await Bun.sleep(1);
        if (consumed === bytes.length) {
          c.close();
          return;
        }
        const chunk = bytes.subarray(consumed, consumed + 256);
        consumed += chunk.length;
        c.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  await expect(inspectPluginArchive(source, { ...options, limits: { ...limits, files: 5 } })).rejects.toMatchObject({
    code: "archive-limit",
  });
  expect(cancelled).toBe(true);
  expect(consumed).toBeLessThan(bytes.length);
});

test("cancels archive processing after the compressed source reaches EOF", async () => {
  const bytes = await pluginBundle({ files: { "notes.txt": "a".repeat(2 * 1024 * 1024) } });
  const aborted = new AbortController();
  let supplied = false,
    eof = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (!supplied) {
          supplied = true;
          c.enqueue(bytes);
          return;
        }
        c.close();
        eof = true;
        setImmediate(() => aborted.abort());
      },
    },
    { highWaterMark: 0 },
  );
  await expect(inspectPluginArchive(stream, { ...options, signal: aborted.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(eof).toBe(true);
});

test("checks the absolute inspection deadline when the cancellation timer has not run", async () => {
  const signal = new AbortController().signal;
  await expect(
    inspectPluginArchive(await pluginBundle(), { ...options, signal, deadline: Date.now() - 1 }),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  expect(signal.aborted).toBe(false);
});

test.each([
  ".git-credentials",
  "nested/.config/git/credentials",
  "nested/.docker/config.json",
  "nested/.ssh/known_hosts",
])("refuses credential path %s in independently supplied archive bytes", async (path) => {
  const contents = await pluginBundle({ files: { [path]: "inert fixture" } });
  await expect(inspectPluginArchive(contents, options)).rejects.toMatchObject({ code: "sensitive-file" });
});
