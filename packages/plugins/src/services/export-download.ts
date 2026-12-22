import { createHash } from "node:crypto";
import { ObjectStoreError } from "@mothership/oss";
import { SubmissionError } from "./submission-types";
import { expired, missing } from "./export-access";
import type { AppExportContext, ExportInput } from "./export-input";
import { exportDirectoryName } from "./export-name";
import { finish, type ExportState } from "./export-state";
import { storageError } from "./export-transfer";

const readMs = 10 * 60_000;
export const liveReaders = (readers: Record<string, number>) =>
  Object.fromEntries(Object.entries(readers).filter(([, until]) => until > Date.now()));

function downloadName(input: ExportInput) {
  // Keep the original filename when redownloading an existing build during its retention window.
  if (input.buildVersion === "1" || input.buildVersion === "2") {
    const stem = input.name.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "application";
    return stem + "-" + input.version.replace(/[^a-zA-Z0-9.-]/g, "_") + ".tar.gz";
  }
  return exportDirectoryName(input) + ".tar.gz";
}

/** Downloads use the stable workspace identity and an independent reader lease for each open stream. */
export function exportDownload(state: ExportState) {
  return async (ctx: AppExportContext, id: string) => {
    const previous = await state.transaction(async (repo) => {
      await state.browser(repo, ctx);
      return repo.get(id, ctx.identity);
    });
    if (!previous) throw missing();
    const enterprise = await state.enterprise(previous, previous.input);
    const lease = crypto.randomUUID();
    const row = await state.transaction(async (repo) => {
      await state.browser(repo, ctx);
      const row = await repo.get(id, ctx.identity, true);
      if (!row) throw missing();
      if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) throw expired();
      if (row.status !== "ready") throw new SubmissionError(409, "artifact-unavailable");
      await enterprise(repo, false);
      if (row.expiresAt!.getTime() <= Date.now()) throw expired();
      const readers = liveReaders(row.readers);
      if (Object.keys(readers).length >= 32) throw new SubmissionError(429, "rate-limited");
      return repo.update(row, { readers: { ...readers, [lease]: Date.now() + readMs } });
    });
    async function release(invalid = false) {
      await state.transaction(async (repo) => {
        const current = await repo.get(id, ctx.identity, true);
        if (!current?.readers[lease]) return;
        const readers = liveReaders(current.readers);
        delete readers[lease];
        await repo.update(current, {
          readers,
          ...(invalid && current.status === "ready" ? finish("artifact-unavailable", ctx.requestId) : {}),
        });
      });
    }
    try {
      const result = await state.storage().read(row.objectKey, AbortSignal.timeout(readMs));
      if (result.metadata.size !== row.size) {
        await result.body.cancel().catch(() => {});
        throw new ObjectStoreError("missing", "Unexpected object length");
      }
      const reader = result.body.getReader();
      const digest = createHash("sha256");
      let received = 0,
        cancelled = false;
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            let corrupt = false;
            try {
              const next = await reader.read();
              if (cancelled) return;
              if (next.done) throw new Error("Incomplete object");
              received += next.value.length;
              digest.update(next.value);
              if (received < row.size!) {
                controller.enqueue(next.value);
                return;
              }
              // Withhold the final chunk so Content-Length can never acknowledge corrupt bytes.
              corrupt = received !== row.size || !(await reader.read()).done || digest.digest("hex") !== row.sha256;
              if (cancelled) return;
              if (corrupt) throw new Error("Invalid object");
              controller.enqueue(next.value);
              controller.close();
            } catch {
              if (cancelled) return;
              await reader.cancel().catch(() => {});
              await release(corrupt).catch(() => {});
              controller.error(new Error("Download interrupted"));
              return;
            }
            await release().catch(() => {});
          },
          async cancel() {
            cancelled = true;
            await reader.cancel().catch(() => {});
            await release().catch(() => {});
          },
        },
        { highWaterMark: 0 },
      );
      return { body, size: row.size!, filename: downloadName(row.input) };
    } catch (error) {
      const failure = storageError(error);
      await release(failure.code === "artifact-unavailable");
      throw failure;
    }
  };
}
