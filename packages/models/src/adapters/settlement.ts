/** Stops client delivery on revocation/disconnect while draining one accepted model call for billing. */
export function settlementResponse(response: Response, delivery: AbortSignal): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let detached = false, done = false, draining = false;
  let reading: Promise<void> | null = null;
  let stop = () => {};
  function drain() {
    if (draining) return;
    draining = true;
    void (async () => {
      try {
        await reading;
        while (!done) done = (await reader.read()).done;
      } catch { /* The independent upstream deadline also bounds background settlement. */ }
      finally { done = true; stop(); reader.releaseLock(); }
    })();
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => {
        if (detached || done) return;
        detached = true;
        stop();
        controller.error(new DOMException("Model delivery stopped", "AbortError"));
        drain();
      };
      stop = () => delivery.removeEventListener("abort", abort);
      delivery.addEventListener("abort", abort, { once: true });
      if (delivery.aborted) abort();
    },
    pull(controller) {
      if (detached || done) return;
      reading = (async () => {
        try {
          const result = await reader.read();
          if (result.done) {
            done = true; stop(); reader.releaseLock();
            if (!detached) controller.close();
          } else if (!detached) controller.enqueue(result.value);
        } catch (error) {
          done = true; stop(); reader.releaseLock();
          if (!detached) controller.error(error);
        }
      })();
      return reading.finally(() => { reading = null; });
    },
    cancel() { detached = true; stop(); drain(); },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}
