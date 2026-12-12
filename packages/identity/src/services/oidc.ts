import { can } from "@mothership/authorization";
import type { createAuthFactory } from "../adapters/better-auth";
import type { createIdentityService } from "./identity";
import type { createOidcRepository } from "../repositories/oidc";
import type { IdentityOidcConfig } from "../types";

const allowedScopes = new Set(["openid", "profile", "email"]);
const error = (code: string, status = 400) => Response.json({ error: code }, { status, headers: { "Cache-Control": "no-store" } });

/** Restricts the standard provider to the fixed administrator-only integration. */
export function createOidcService(config: IdentityOidcConfig,
  auth: ReturnType<ReturnType<typeof createAuthFactory>>, identity: ReturnType<typeof createIdentityService>,
  repository: ReturnType<typeof createOidcRepository>) {
  return {
    async handle(request: Request): Promise<Response | null> {
      const url = new URL(request.url);
      const path = url.pathname;
      if (request.method === "GET" && ["/api/auth/.well-known/openid-configuration", "/api/auth/jwks"].includes(path)) {
        return auth.handler(request);
      }
      if (request.method === "GET" && path === "/api/auth/oauth2/authorize") {
        const query = url.searchParams;
        const scope = (query.get("scope") ?? "openid").split(" ").filter(Boolean);
        if ([...query.keys()].some(key => query.getAll(key).length !== 1) ||
          query.get("client_id") !== config.clientId || query.get("redirect_uri") !== config.redirectURI ||
          query.get("response_type") !== "code" || !scope.includes("openid") || scope.some(value => !allowedScopes.has(value)) ||
          query.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(query.get("code_challenge") ?? "") ||
          (query.has("prompt") && query.get("prompt") !== "none") || query.has("max_age")) return error("invalid_request");
        const actor = await identity.actor(request.headers);
        if (!actor) return error("login_required", 401);
        if (!can(actor, "knowledge.native")) return error("access_denied", 403);
        const current = await auth.api.getSession({ headers: request.headers });
        if (!current) return error("login_required", 401);
        const source = { userId: actor.userId, sourceSessionId: current.session.id };
        if (!await repository.sourceIsActive(source)) return error("access_denied", 403);
        await repository.ensureClient(config);
        const response = await auth.handler(request);
        let destination = response.headers.get("location");
        // Better Auth returns a JSON redirect for browser fetches and a 302 for navigation.
        if (!destination && response.headers.get("content-type")?.includes("application/json")) {
          const body = await response.clone().json() as { url?: string };
          destination = body.url ?? null;
        }
        if (destination) {
          const callback = new URL(destination, request.url);
          const code = callback.searchParams.get("code");
          if (code && (!await repository.sourceIsActive(source) || !await repository.bindCode(code, source))) return error("access_denied", 403);
        }
        response.headers.set("Cache-Control", "no-store");
        return response;
      }
      if (request.method === "POST" && path === "/api/auth/oauth2/token") {
        // Parse a clone so the installed provider remains responsible for code consumption and PKCE.
        let body: Record<string, unknown>;
        try {
          const content = await request.clone().text();
          if (content.length > 8192) return error("invalid_request");
          if (request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
            const form = new URLSearchParams(content);
            if ([...form.keys()].some(key => form.getAll(key).length !== 1)) return error("invalid_request");
            body = Object.fromEntries(form);
          } else if (request.headers.get("content-type")?.startsWith("application/json")) {
            body = JSON.parse(content) as Record<string, unknown>;
          } else return error("invalid_request");
        } catch { return error("invalid_request"); }
        if (!body || typeof body !== "object" || body.grant_type !== "authorization_code") return error("unsupported_grant_type");
        if (body.client_id !== config.clientId || body.redirect_uri !== config.redirectURI || typeof body.code !== "string") return error("invalid_request");
        const source = await repository.codeSource(body.code, config.clientId);
        if (!source || !await repository.sourceIsActive(source)) return error("invalid_grant", 401);
        const response = await auth.handler(request);
        if (response.ok) {
          const body = await response.clone().json() as { access_token: string };
          if (!await repository.sourceIsActive(source)) return error("invalid_grant", 401);
          try {
            if (!await repository.bindAccessToken(body.access_token, source)) return error("invalid_grant", 401);
          } catch {
            // A concurrent sign-out can delete the source session before the FK binding completes.
            return error("invalid_grant", 401);
          }
        }
        return response;
      }
      if (request.method === "GET" && path === "/api/auth/oauth2/userinfo") {
        const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z]+)$/)?.[1];
        if (!token) return error("invalid_token", 401);
        const source = await repository.accessSource(token, config.clientId);
        if (!source || !await repository.sourceIsActive(source)) return error("invalid_token", 401);
        return auth.handler(request);
      }
      return null;
    },
  };
}
