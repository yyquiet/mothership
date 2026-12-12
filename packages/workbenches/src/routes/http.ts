import { IdentityError } from "@mothership/identity";
import type { ZodType } from "zod";
import { uuid } from "../../contracts";
import { WorkbenchError } from "../services/types";

const bad = () => new WorkbenchError(400, "INVALID_REQUEST", "请求参数无效");
const noStore = { "Cache-Control": "no-store" };

/** Handles errors without echoing submitted credentials or PostgreSQL diagnostics. */
export function api(run: () => Promise<Response>): Promise<Response> {
  return run().catch(error => {
    if (error instanceof WorkbenchError || error instanceof IdentityError) {
      const headers = error.status === 429 ? { "Retry-After": "30" } : undefined;
      return json({ error: error.message, code: error.code ?? "ACCESS_REVOKED" }, error.status, headers);
    }
    return json({ error: "工作台服务暂不可用，请稍后再试", code: "UNAVAILABLE" }, 503);
  });
}
export function json(data: unknown, status = 200, headers?: Record<string, string>) {
  return Response.json(data, { status, headers: { ...headers, ...noStore } });
}
export function noContent() { return new Response(null, { status: 204, headers: noStore }); }
export function validated<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new WorkbenchError(422, "VALIDATION_FAILED", "请求参数无效");
  return result.data;
}
export function requestKey(request: Request) { return validated(uuid, request.headers.get("Idempotency-Key")); }
export function checkQuery(request: Request) {
  if (new URL(request.url).search) throw bad();
}

/** Reads bounded flat JSON and rejects duplicate field names before object parsing. */
export async function body<T>(request: Request, schema: ZodType<T>, optional = false) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (reader) {
      const read = await reader.read();
      if (read.done) break;
      size += read.value.byteLength;
      if (size > 16_384) {
        void reader.cancel().catch(() => {});
        throw new WorkbenchError(413, "PAYLOAD_TOO_LARGE", "请求内容过大");
      }
      chunks.push(read.value);
    }
    if (optional && size === 0) return validated(schema, {});
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? ""))
      throw new WorkbenchError(415, "UNSUPPORTED_MEDIA_TYPE", "请使用 JSON 格式");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const keys = new Set<string>();
    for (const match of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?/g)) {
      if (!match[2]) continue;
      const key = JSON.parse(match[1]!) as string;
      if (keys.has(key)) throw bad();
      keys.add(key);
    }
    return validated(schema, JSON.parse(text));
  } catch (error) {
    if (error instanceof WorkbenchError) throw error;
    throw bad();
  } finally {
    reader?.releaseLock();
  }
}
