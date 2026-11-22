const refreshMs = 4000;

/** Relays an approved upstream response and terminates the stream on permission loss. */
export async function guardedUpstream(request: Request, allowed: () => Promise<boolean>, open: (signal: AbortSignal) => Promise<Response>,
  responseHeaders: string[], timeoutMs = 180_000) {
  if (!(await allowed())) return Response.json({ error: "Resource not available" }, { status: 403 });
  const gate = new AbortController();
  const signal = AbortSignal.any([request.signal, gate.signal, AbortSignal.timeout(timeoutMs)]);
  let polling = false;
  const monitor = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      if (!(await allowed())) gate.abort();
    } catch {
      gate.abort();
    } finally {
      polling = false;
    }
  }, refreshMs);
  const stop = () => clearInterval(monitor);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const response = await open(signal);
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const name of responseHeaders) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!response.body) {
      stop();
      return new Response(null, { status: response.status, headers });
    }
    const reader = response.body.getReader();
    return new Response(new ReadableStream({
      async pull(controller) {
        try {
          const result = await reader.read();
          if (result.done) { stop(); controller.close(); }
          else controller.enqueue(result.value);
        } catch (error) { stop(); controller.error(error); }
      },
      async cancel(reason) { stop(); gate.abort(); await reader.cancel(reason).catch(() => undefined); },
    }), { status: response.status, headers });
  } catch {
    stop();
    return Response.json({ error: "Upstream service unavailable" }, { status: 502 });
  }
}
