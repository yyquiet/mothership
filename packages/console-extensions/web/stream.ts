import { MessageError } from "@mothership/ui/i18n";
import { EventSourceParserStream } from "eventsource-parser/stream";
import type { BrowserApi } from "@mothership/ui";

/** 不自动重连：POST 重放可能产生额外费用。未收到结束帧时不能把断流当成成功。 */
export async function* streamOperation(api: BrowserApi, path: string, generation: string, input: Record<string, unknown>, signal: AbortSignal) {
  const lifetime = new AbortController();
  const delivery = AbortSignal.any([signal, lifetime.signal]);
  const failed = () => new MessageError("extensions.extensionStreamInterruptedCheckPermissionsBudget");
  try {
    const response = await api.raw(path, { method: "POST", signal: delivery, body: JSON.stringify(input),
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-Mothership-Generation": generation } });
    if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) throw failed();
    const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
      new EventSourceParserStream({ onError: "terminate", maxBufferSize: 4 * 1024 * 1024 }));
    const reader = events.getReader();
    while (true) {
      const result = await reader.read().catch(() => {
        delivery.throwIfAborted();
        throw failed();
      });
      if (result.done) break;
      const { data, event } = result.value;
      delivery.throwIfAborted();
      if (event === "done") return;
      if (event !== "chunk") throw failed();
      let chunk: unknown;
      try { chunk = JSON.parse(data); } catch { throw failed(); }
      if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) throw failed();
      yield chunk as Record<string, string | number | boolean>;
    }
    throw failed();
  } finally {
    lifetime.abort();
  }
}
