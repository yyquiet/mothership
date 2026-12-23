import { resolveImageAttachmentAccess } from "@deepseek-ai/dsh-llm";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { wrapGatewayAdapter } from "./gateway-errors.mjs";
import { resolveProfiles } from "./pi-ai-config.mjs";

/** Keeps the same DSH route identity that was recorded by the startup overlay. */
export const enterpriseId = (id) => "enterprise-" + id;

/** Registers the managed route with its virtual key or a legacy workspace token. */
export function registerModel(ctx, row, origin, readToken) {
  if (!Number.isSafeInteger(row.contextWindow) || row.contextWindow <= 0) throw new Error("Invalid model context window");
  const provider = enterpriseId(row.id);
  const profiles = resolveProfiles({ [provider]: {
    displayName: row.name + " · v" + row.number,
    apiKeyEnv: "MOTHERSHIP_RESOURCE_TOKEN", api: "openai-completions",
    baseURL: new URL("/api/v1/runtime/models/" + row.id, origin).href,
    // Keep the current agent step alive across brief control-plane restarts.
    retryPolicy: { mode: "normal", maxRetries: 10 },
    models: [{ id: row.key, name: row.name, contextWindow: row.contextWindow,
      input: row.supportsImages === true ? ["text", "image"] : ["text"] }],
  } });
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: async () => row.credential ?? readToken(),
    auth: {},
    resolveAttachments: () => ctx.get("attachments"),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments, (path) => ctx.get("fs")?.processPathFromHostPath(path), ref,
    ),
  });
  return ctx.llm.registerAdapter([provider], wrapGatewayAdapter(adapter));
}
