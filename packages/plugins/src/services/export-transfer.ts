import { createHash } from "node:crypto";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { SubmissionError } from "./submission-types";
import { readPluginArchive } from "./archive";
import { inspectManifest } from "./manifest";
import { PatchRows } from "./patch";
import type { ArchiveLimits, PluginCompatibility } from "./inspection-types";
import type { AppExportDependencies, ExportInput } from "./export-input";

export type ExportPart = { size: number; sha256: string; key: string };
export const integrity = () => new SubmissionError(422, "APP_EXPORT_INTEGRITY_FAILED");
export const unavailable = () => new SubmissionError(503, "storage-unavailable");

export function storageError(error: unknown): SubmissionError {
  if (error instanceof SubmissionError) return error;
  if (error instanceof ObjectStoreError && error.code === "missing")
    return new SubmissionError(409, "artifact-unavailable");
  return unavailable();
}

function fromIterator(iterator: AsyncGenerator<Uint8Array, void>) {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { value, done } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() {
        await iterator.return();
      },
    },
    { highWaterMark: 0 },
  );
}

async function* checked(source: ReadableStream<Uint8Array>, expected: ExportPart, signal: AbortSignal) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of source) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > expected.size) throw integrity();
    hash.update(chunk);
    yield chunk;
  }
  if (size !== expected.size || hash.digest("hex") !== expected.sha256) throw integrity();
}

/** The store may map an input stream failure to a transport error. Keep the validated reason separately. */
export async function putVerified(
  store: ObjectStore,
  source: ReadableStream<Uint8Array>,
  file: ExportPart,
  signal: AbortSignal,
) {
  let failure: unknown,
    complete = false;
  async function* consume() {
    try {
      yield* checked(source, file, signal);
      complete = true;
    } catch (error) {
      failure = error;
      throw error;
    }
  }
  const body = fromIterator(consume());
  try {
    await store.put(file.key, body, { size: file.size, contentType: "application/gzip", signal });
    if (!complete) throw unavailable();
  } catch (error) {
    throw storageError(failure ?? error);
  } finally {
    if (!body.locked) await body.cancel().catch(() => {});
  }
}

export async function assembleExport(store: ObjectStore, parts: ExportPart[], file: ExportPart, signal: AbortSignal) {
  async function* ordered() {
    for (const part of parts) {
      const { body } = await store.read(part.key, signal);
      yield* checked(body, part, signal);
    }
  }
  await putVerified(store, fromIterator(ordered()), file, signal);
}

/** Verify the stored bytes, inspecting one bounded archive at a time in native load order. */
export async function verifyStoredExport(
  store: ObjectStore,
  file: ExportPart,
  input: ExportInput,
  verify: AppExportDependencies["verifyArchive"],
  compatibility: PluginCompatibility,
  limits: ArchiveLimits,
  signal: AbortSignal,
) {
  const { body } = await store.read(file.key, signal);
  const { name, version, description, plugins, dshVersion } = input;
  const patches = new PatchRows(compatibility);
  let count = 0,
    readError: unknown;
  async function* read() {
    try {
      yield* checked(body, file, signal);
    } catch (error) {
      readError = error;
      throw error;
    }
  }
  const source = fromIterator(read());
  try {
    const result = await verify({
      name,
      version,
      description,
      plugins,
      source,
      maxBundleBytes: limits.compressedBytes,
      signal,
      async inspect(bytes, index) {
        const expected = plugins[index];
        if (!expected || index !== count++ || expected.size !== bytes.length || compatibility.dshVersion !== dshVersion)
          throw integrity();
        const { files, sha256 } = await readPluginArchive(bytes, { signal, limits });
        const metadata = inspectManifest(files, { compatibility, dshVersion }, patches);
        if (
          metadata.packageName !== expected.name ||
          metadata.packageVersion !== expected.version ||
          sha256 !== expected.sha256
        )
          throw integrity();
      },
    });
    if (result.bytes !== file.size || result.artifactSha256 !== file.sha256 || count !== plugins.length)
      throw integrity();
  } catch {
    if (readError) throw storageError(readError);
    if (signal.aborted) throw new SubmissionError(410, "APP_EXPORT_EXPIRED");
    throw integrity();
  } finally {
    if (!source.locked) await source.cancel().catch(() => {});
    if (!body.locked) await body.cancel().catch(() => {});
  }
}
