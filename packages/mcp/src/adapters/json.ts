/** Bounds JSON from incoming requests and untrusted runner diagnostics before parsing. */
export async function readMcpJson(request: Pick<Request, "body">, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("JSON body required");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const pieces: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => undefined);
        throw new RangeError("Body too large");
      }
      pieces.push(decoder.decode(value, { stream: true }));
    }
    pieces.push(decoder.decode());
    return JSON.parse(pieces.join("")) as unknown;
  } finally { reader.releaseLock(); }
}
