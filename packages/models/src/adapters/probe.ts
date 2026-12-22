import { modelMessages } from "../errors";
import type { ModelTestResult } from "../../contracts";

type Json = Record<string, unknown>;
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
const object = (value: unknown): Json | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const boundary = /\r?\n\r?\n/;

/** Bounded SSE evidence also retains the assistant fields required to replay thinking-model tool calls. */
async function readProbe(response: Response) {
  const result = { streamed: false, usage: false, content: "", reasoning: "", thinking: [] as unknown[], calls: new Map<number, ToolCall>() };
  if (!response.headers.get("content-type")?.startsWith("text/event-stream") || !response.body) {
    await response.body?.cancel();
    return result;
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "", size = 0;
  try {
    while (!result.streamed) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_048_576) break;
      buffer += decoder.decode(value, { stream: true });
      let delimiter = boundary.exec(buffer);
      while (delimiter) {
        const frame = buffer.slice(0, delimiter.index);
        buffer = buffer.slice(delimiter.index + delimiter[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (data === "[DONE]") { result.streamed = true; break; }
        if (data) {
          const chunk = object(JSON.parse(data));
          if (!chunk || chunk.error) return result;
          const usage = object(chunk.usage);
          if (count(usage?.prompt_tokens) && usage.prompt_tokens > 0 && count(usage.completion_tokens) && usage.completion_tokens > 0) result.usage = true;
          for (const choice of Array.isArray(chunk.choices) ? chunk.choices : []) {
            const delta = object(object(choice)?.delta);
            if (!delta) continue;
            if (typeof delta.content === "string") result.content += delta.content;
            if (typeof delta.reasoning_content === "string") result.reasoning += delta.reasoning_content;
            if (Array.isArray(delta.thinking_blocks)) result.thinking.push(...delta.thinking_blocks);
            for (const raw of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
              const tool = object(raw), fn = object(tool?.function);
              if (!tool || !count(tool.index) || tool.index > 15 || !fn || (tool.type !== undefined && tool.type !== "function")) throw new Error("Invalid tool delta");
              const call = result.calls.get(tool.index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
              if (typeof tool.id === "string") call.id += tool.id;
              if (typeof fn.name === "string") call.function.name += fn.name;
              if (typeof fn.arguments === "string") call.function.arguments += fn.arguments;
              result.calls.set(tool.index, call);
            }
          }
        }
        delimiter = boundary.exec(buffer);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return result;
}

/** Runs one ordinary probe or a two-request local tool roundtrip under the caller's shared timeout. */
export async function probeModel(toolsEnabled: boolean, request: (body: Json) => Promise<Response>, checks: ModelTestResult["checks"]) {
  const update = (id: ModelTestResult["checks"][number]["id"], passed: boolean, code?: keyof typeof modelMessages) => {
    const check = checks.find(item => item.id === id)!;
    check.status = passed ? "passed" : "failed";
    if (!passed && code) Object.assign(check, { code, message: modelMessages[code] });
  };
  const nonce = crypto.randomUUID(), name = "mothership_connection_probe";
  const tools = [{ type: "function", function: { name, description: "Verify model connectivity. Call this tool with the provided nonce.",
    parameters: { type: "object", properties: { nonce: { type: "string", enum: [nonce] } }, required: ["nonce"], additionalProperties: false } } }];
  const messages: Json[] = [{ role: "user", content: toolsEnabled ? `Call ${name} with nonce ${nonce}. After receiving the tool result, reply with exactly its receipt and nothing else.` : "Reply with the single word OK." }];
  const body = { messages, max_tokens: toolsEnabled ? 1024 : 32, stream: true, stream_options: { include_usage: true }, ...(toolsEnabled ? { tools, tool_choice: "auto" } : {}) };
  const first = await readProbe(await request(body));
  update("connection", true);
  update("stream", first.streamed, "MODEL_TEST_STREAM_FAILED");
  update("usage", first.usage, "MODEL_TEST_USAGE_MISSING");
  update("completion", !!(first.content || first.reasoning || first.calls.size), "MODEL_TEST_COMPLETION_INVALID");
  if (!toolsEnabled) return;
  const call = first.calls.size === 1 ? first.calls.get(0) : undefined;
  let args: Json | undefined;
  try { args = call ? object(JSON.parse(call.function.arguments)) : undefined; } catch { /* Invalid arguments are a failed capability check. */ }
  const valid = !!call?.id && call.function.name === name && args?.nonce === nonce && Object.keys(args).length === 1;
  update("tools", valid, "MODEL_TEST_TOOL_CALL_INVALID");
  if (!valid || !call || !first.streamed) return;
  // The receipt is generated after the call so an answer cannot pass without reading the tool result.
  const receipt = crypto.randomUUID();
  messages.push({ role: "assistant", content: first.content || null, tool_calls: [call],
    ...(first.reasoning ? { reasoning_content: first.reasoning } : {}), ...(first.thinking.length ? { thinking_blocks: first.thinking } : {}) },
  { role: "tool", tool_call_id: call.id, content: JSON.stringify({ receipt }) });
  const second = await readProbe(await request(body));
  update("stream", first.streamed && second.streamed, "MODEL_TEST_STREAM_FAILED");
  update("usage", first.usage && second.usage, "MODEL_TEST_USAGE_MISSING");
  update("toolResult", second.streamed && second.calls.size === 0 && second.content.trim() === receipt, "MODEL_TEST_TOOL_RESULT_INVALID");
}
