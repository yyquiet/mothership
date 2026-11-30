import { Elysia } from "elysia";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Actor } from "@mothership/identity";

/** Trusted local identities and the sole server credential admitted by the native reverse proxy. */
export interface KnowledgeNativeGatewayDependencies {
  identity: { actor(headers: Headers): Promise<Actor | null> };
  serviceKey: string;
  consoleOrigin: string;
  nativeOrigin?: string;
}

/** Checks the current Mothership identity before the native gateway forwards any upstream request. */
export function createKnowledgeNativeGateway(deps: KnowledgeNativeGatewayDependencies) {
  const origin = (value: string) => {
    let parsed: URL;
    try { parsed = new URL(value); } catch { throw new Error("Invalid native gateway origin"); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error("Invalid native gateway origin");
    }
    return parsed;
  };
  const consoleURL = origin(deps.consoleOrigin), nativeURL = origin(deps.nativeOrigin ?? deps.consoleOrigin);
  if (consoleURL.hostname !== nativeURL.hostname) throw new Error("Native gateway and console require the same hostname");
  if (!deps.serviceKey.trim() || /[\r\n\0]/.test(deps.serviceKey)) throw new Error("Invalid native gateway service credential");
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expectedKey = digest(deps.serviceKey);
  const response = (status: number) => new Response(null, { status, headers: {
    "Cache-Control": "no-store", ...(status === 401 ? { "WWW-Authenticate": "Mothership", "X-Mothership-Login": consoleURL.origin + "/knowledge" } : {}),
  } });
  return new Elysia({ name: "mothership.knowledge-native-gateway" }).get("/api/knowledge-native/authorize", async ({ request }) => {
    const providedKey = request.headers.get("X-API-Key") ?? "";
    if (timingSafeEqual(digest(providedKey), expectedKey)) return response(204);
    // Native JWTs and claimed account headers cannot substitute for a Mothership browser session.
    const headers = new Headers({ Cookie: request.headers.get("cookie") ?? "" });
    let actor: Actor | null;
    try { actor = await deps.identity.actor(headers); } catch { return response(503); }
    if (!actor) return response(401);
    if (!actor.platformAdmin) return response(403);
    const method = request.headers.get("X-Mothership-Native-Method") ?? "GET";
    const browserOrigin = request.headers.get("X-Mothership-Native-Origin");
    if (!["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return response(403);
    if (browserOrigin && browserOrigin !== nativeURL.origin) return response(403);
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && browserOrigin !== nativeURL.origin) return response(403);
    return response(204);
  }, { detail: { hide: true } });
}
