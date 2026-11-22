import { guardedUpstream } from "@mothership/publications";
import type { ModelGateway } from "../definition";

// The OpenAI-compatible endpoint must not expose LiteLLM routing or credential override fields.
const completionFields = new Set([
  "messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options",
  "max_tokens", "max_completion_tokens", "temperature", "top_p", "frequency_penalty",
  "presence_penalty", "stop", "n", "response_format", "reasoning_effort", "seed", "logprobs",
  "top_logprobs", "logit_bias",
]);

/** Forwards only completion fields and assigns the upstream model and user from the grant. */
export async function forwardCompletion(request: Request, gateway: ModelGateway, target: {
  key: string; alias: string; memberId: string;
}, authorized: () => Promise<boolean>) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid model request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.messages) || body.model !== target.key)
    return Response.json({ error: "Invalid model request" }, { status: 400 });
  const input = Object.fromEntries(Object.entries(body).filter(([name]) => completionFields.has(name)));
  return guardedUpstream(request, authorized, async (signal) => {
    const result = await fetch(new URL("chat/completions", gateway.baseURL), {
      method: "POST", signal, redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${gateway.key}` },
      body: JSON.stringify({ ...input, model: target.alias, user: target.memberId }),
    });
    if (result.ok) return result;
    await result.body?.cancel();
    return Response.json({ error: "Gateway rejected the completion request" }, { status: result.status });
  }, ["content-type"]);
}
