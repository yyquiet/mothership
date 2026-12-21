import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { normalizeExport, exportLimits, type ExportInput } from "../services/export-input";
import { assembleExport, putVerified, type ExportPart } from "../services/export-transfer";
import type { ObjectStore } from "@mothership/oss";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const descriptor = {
  formatVersion: 1 as const,
  templateVersion: "1",
  buildVersion: "1",
  dshVersion: "1.0.0",
  nodeVersion: "22.0.0",
  pnpmVersion: "10.0.0",
  templateSha256: digest("template"),
  appearanceSha256: digest("appearance"),
  brandSha256: digest("brand"),
  patchSha256: digest("patch"),
};
const input: ExportInput = {
  ...descriptor,
  name: " My app ",
  version: "1.0.0",
  description: "",
  plugins: ["a", "b"].map((name) => ({ name, version: "1.0.0", source: "local", size: 1, sha256: digest(name) })),
};
const limits = { compressedBytes: 1024, unpackedBytes: 2048, fileBytes: 512, files: 20 };
const normalize = (value = input) => normalizeExport(value, descriptor, false, limits);
test("cache identity binds every deployment inspection limit independently of field order", () => {
  const before = normalize().contentHash;
  for (const key of Object.keys(limits) as (keyof typeof limits)[])
    expect(normalizeExport(input, descriptor, false, { ...limits, [key]: limits[key] - 1 }).contentHash).not.toBe(
      before,
    );
  expect(
    normalizeExport(input, descriptor, false, { files: 20, fileBytes: 512, unpackedBytes: 2048, compressedBytes: 1024 })
      .contentHash,
  ).toBe(before);
});
test("input identity covers order, code and deployment settings and excludes unrelated data", () => {
  const { contentHash } = normalize();
  expect(normalize({ ...input, name: "My app" }).contentHash).toBe(contentHash);
  expect(normalize({ ...input, plugins: [...input.plugins].reverse() }).contentHash).not.toBe(contentHash);
  expect(
    normalize({ ...input, plugins: input.plugins.map((p) => ({ ...p, sha256: digest("new") })) }).contentHash,
  ).not.toBe(contentHash);
  expect(() => normalize({ ...input, brandSha256: digest("other") })).toThrow("APP_EXPORT_SOURCE_CHANGED");
  expect(() => normalize({ ...input, plugins: Array(51).fill(input.plugins[0]) })).toThrow("APP_EXPORT_BUNDLE_LIMIT");
  expect(() => normalize({ ...input, plugins: [{ ...input.plugins[0]!, source: "enterprise" }] })).toThrow();
  expect(() => normalize({ ...input, plugins: [{ ...input.plugins[0]!, resourceId: crypto.randomUUID() }] })).toThrow();
  expect(() => normalize({ ...input, version: "latest" })).toThrow();
  expect(exportLimits.partBytes).toBe(128 * 1024 ** 2);
  expect(exportLimits.maxBytes).toBe(500 * 1024 ** 2);
});

test("concatenation verifies each part and total while streaming in order, rejecting corrupt reads", async () => {
  const parts: ExportPart[] = ["ab", "cd", "e"].map((data, i) => ({
    size: data.length,
    sha256: digest(data),
    key: String(i),
  }));
  let output = "",
    corrupt = false;
  const store: ObjectStore = {
    async put(_, body, options) {
      expect(body).toBeInstanceOf(ReadableStream);
      output = await new Response(body as ReadableStream).text();
      return options;
    },
    async read(key) {
      const data = corrupt && key === "1" ? "xx" : ["ab", "cd", "e"][Number(key)]!;
      return {
        body: new Response(data).body!,
        metadata: { size: data.length, contentType: "application/octet-stream" },
      };
    },
    async head() {
      return null;
    },
    async delete() {},
    async *list() {},
    close() {},
  };
  const file = { size: 5, sha256: digest("abcde"), key: "final" };
  const signal = new AbortController().signal;
  await assembleExport(store, parts, file, signal);
  expect(output).toBe("abcde");
  corrupt = true;
  await expect(assembleExport(store, parts, file, signal)).rejects.toMatchObject({
    code: "APP_EXPORT_INTEGRITY_FAILED",
  });
  await expect(putVerified(store, new Response("abc").body!, file, signal)).rejects.toMatchObject({
    code: "APP_EXPORT_INTEGRITY_FAILED",
  });
});

test("500 MiB across four private parts streams through the existing upload bound", async () => {
  const chunk = Buffer.alloc(1024 ** 2, 97);
  const sizes = [128, 128, 128, 116];
  const total = createHash("sha256");
  const parts = sizes.map((mb, index) => {
    const hash = createHash("sha256");
    for (let i = 0; i < mb; i++) {
      hash.update(chunk);
      total.update(chunk);
    }
    return { size: mb * chunk.length, sha256: hash.digest("hex"), key: String(index) };
  });
  let received = 0,
    read = 0;
  const store: ObjectStore = {
    async put(_, stream, options) {
      if (stream instanceof Uint8Array) throw Error("buffered");
      for await (const bytes of stream) {
        expect(bytes.length).toBeLessThanOrEqual(chunk.length);
        received += bytes.length;
      }
      return options;
    },
    async read(key) {
      expect(Number(key)).toBe(read++);
      let count = sizes[Number(key)];
      return {
        metadata: { size: count * chunk.length, contentType: "application/gzip" },
        body: new ReadableStream({
          pull(controller) {
            if (count-- > 0) controller.enqueue(chunk);
            else controller.close();
          },
        }),
      };
    },
    async head() {
      return null;
    },
    async delete() {},
    async *list() {},
    close() {},
  };
  await assembleExport(
    store,
    parts,
    { size: exportLimits.maxBytes, key: "final", sha256: total.digest("hex") },
    new AbortController().signal,
  );
  expect(received).toBe(exportLimits.maxBytes);
}, 15000);
