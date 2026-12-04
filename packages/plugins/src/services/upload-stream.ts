import { createHash } from "node:crypto";
import { SubmissionError } from "./submission-types";

/** Cancels the real source on deadline. A first write also verifies size and digest before S3 receives EOF. */
export function observeStream(
  source: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  expected?: { expectedSize: number; expectedSha256: string },
) {
  const reader = source.getReader();
  const hash = expected && createHash("sha256");
  let size = 0,
    active = true;
  let failure: SubmissionError | undefined;
  let output: ReadableStreamDefaultController<Uint8Array>;
  function release(cancel: boolean) {
    if (!active) return;
    active = false;
    signal.removeEventListener("abort", abort);
    if (cancel) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  function abort() {
    output.error(signal.reason);
    release(true);
  }
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      },
      async pull(controller) {
        try {
          const part = await reader.read();
          if (!active) return;
          if (part.done) {
            if (expected && (size !== expected.expectedSize || hash!.digest("hex") !== expected.expectedSha256))
              throw new SubmissionError(422, "archive-mismatch");
            controller.close();
            release(false);
          } else {
            size += part.value.byteLength;
            if (expected && size > expected.expectedSize) throw new SubmissionError(422, "upload-incomplete");
            hash?.update(part.value);
            controller.enqueue(part.value);
          }
        } catch (error) {
          // Canceling a pending read also rejects it; that does not prove a bad or partial upload.
          if (!active) return;
          failure =
            error instanceof SubmissionError
              ? error
              : expected
                ? new SubmissionError(422, "upload-incomplete")
                : new SubmissionError(503, "storage-unavailable");
          controller.error(failure);
          release(true);
        }
      },
      cancel() {
        release(true);
      },
    },
    { highWaterMark: 0 },
  );
  return {
    body,
    failure: () => failure,
    close() {
      if (active) {
        output.close();
        release(true);
      }
    },
  };
}
