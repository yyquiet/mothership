const encoder = new TextEncoder();
const keepAlive = encoder.encode(": keep-alive\n\n");
const maxBytes = 4 * 1024 * 1024;

/** 每次只向处理器取一个结果；心跳不延长空闲期限，异常信息不得穿透可信边界。 */
export function streamOperation(
  work: () => Promise<unknown>, valid: (value: unknown) => boolean, signal: AbortSignal,
  lifetime: AbortController, allowed: () => Promise<boolean>, idleMs = 60_000,
) {
  let iterator: AsyncIterator<unknown> | undefined;
  let closed = false, checking = false, bytes = 0;
  let idle: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let monitor: ReturnType<typeof setInterval>;
  let output: ReadableStreamDefaultController<Uint8Array>;
  function finish(event?: "done" | "error") {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    clearInterval(heartbeat);
    clearInterval(monitor);
    signal.removeEventListener("abort", abort);
    lifetime.abort();
    if (event) {
      output.enqueue(encoder.encode(`event: ${event}\ndata: {}\n\n`));
      output.close();
    }
    if (event !== "done") void dispose();
  }
  async function dispose() {
    try { await iterator?.return?.(); } catch { /* 清理异常可能包含第三方密钥。 */ }
  }
  const abort = () => finish("error");
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(abort, idleMs);
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller;
      touch();
      heartbeat = setInterval(() => {
        if (!closed && (controller.desiredSize ?? 0) > 0) controller.enqueue(keepAlive);
      }, 15_000);
      monitor = setInterval(async () => {
        if (checking) return;
        checking = true;
        try { if (!await allowed()) abort(); } catch { abort(); } finally { checking = false; }
      }, 4000);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        if (!iterator) {
          const source = await work() as AsyncIterable<unknown>;
          iterator = source[Symbol.asyncIterator]();
          if (closed) { void dispose(); return; }
        }
        const result = await iterator.next();
        if (closed) return;
        if (result.done) { finish("done"); return; }
        // 只序列化快照，不保留原对象的 getter 或 toJSON。
        const value = result.value;
        if (!value || typeof value !== "object" || Array.isArray(value)) return abort();
        const snapshot = Object.fromEntries(Object.entries(value));
        if (!valid(snapshot)) return abort();
        const chunk = encoder.encode(`event: chunk\ndata: ${JSON.stringify(snapshot)}\n\n`);
        bytes += chunk.byteLength;
        if (bytes > maxBytes) return abort();
        touch();
        controller.enqueue(chunk);
      } catch { abort(); }
    },
    cancel() { finish(); },
  });
  return new Response(body, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
