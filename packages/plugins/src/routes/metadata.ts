import { SubmissionError } from "../services/submission-types";

/** Bound metadata separately from the larger, streaming Host upload. */
export async function metadata(request: Request, limit = 32 * 1024) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new SubmissionError(415, "json-required");
  const reader = request.body?.getReader();
  if (!reader) throw new SubmissionError(400, "json-required");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new SubmissionError(413, "metadata-too-large");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, length).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof SubmissionError) throw error;
    throw new SubmissionError(400, "invalid-json");
  } finally {
    reader.releaseLock();
  }
}
