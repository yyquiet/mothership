import { createHash } from "node:crypto";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";

/** The browser pins this non-secret digest to the original handed-off member and running instance. */
export function pluginBinding(identity: PluginWorkspaceIdentity) {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

/** Reads only the dedicated managed plugin small unary RPC envelope. Its private transfer token stays in transit. */
export async function readPluginEnvelope(request: Request, maxBytes = 16 * 1024) {
  if (
    request.method !== "POST" ||
    !request.body ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  )
    return new Response(null, { status: 400 });
  const reader = request.body.getReader();
  try {
    let length = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    const body = Buffer.concat(chunks, length).toString("utf8");
    const input = JSON.parse(body)?.payload?.args?.input;
    const binding: unknown = input?.binding;
    return { body, binding, draft: input?.method === "draft" };
  } catch {
    return new Response(null, { status: 400 });
  } finally {
    reader.releaseLock();
  }
}
