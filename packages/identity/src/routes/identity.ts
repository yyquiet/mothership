import { DrizzleQueryError } from "drizzle-orm/errors";
import { Elysia, t } from "elysia";
import type { createAuthFactory } from "../adapters/better-auth";
import type { createIdentityService } from "../services/identity";
import { IdentityError } from "../types";
import type { createAccountSessionService } from "../services/account-sessions";
import type { createOidcService } from "../services/oidc";

// Native auth bypasses the ordinary API envelope. Never log request URLs, headers or exceptions.
function nativeFailure(operation: string, protocol: "oidc" | "session", error: unknown) {
  const category = error instanceof DrizzleQueryError ? "database" : "unexpected";
  const requestId = crypto.randomUUID();
  const body = protocol === "oidc" ? { error: "server_error" } : { error: "Internal server error", code: "INTERNAL_ERROR" };
  console.error(JSON.stringify({ event: "IDENTITY_INTERNAL_ERROR", operation, category, status: 500, requestId }));
  return Response.json(body, { status: 500, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
}

const id = t.String({ format: "uuid" });
const name = t.String({ minLength: 1, maxLength: 120 });
const role = t.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" });
const email = t.String({ format: "email", maxLength: 254 });
const invitationToken = t.String({ minLength: 1, maxLength: 128 });

/** Binds tenant administration and the supported session endpoints to HTTP. */
export function createIdentityRoutes(service: ReturnType<typeof createIdentityService>, auth: ReturnType<ReturnType<typeof createAuthFactory>>,
  sessions: ReturnType<typeof createAccountSessionService>, oidc?: ReturnType<typeof createOidcService>) {
  const actor = async (request: Request) => {
    const current = await service.actor(request.headers);
    if (!current) throw new IdentityError(401, "请重新登录", "UNAUTHENTICATED");
    return current;
  };
  const expectedActor = async (request: Request) => { if (request.headers.has("X-Mothership-Account")) await actor(request); };
  const core = new Elysia({ name: "mothership.identity" })
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, error.publicBody());
    })
    .all("/api/auth/*", async ({ request, status }) => {
      try {
        const protocolResponse = await oidc?.handle(request);
        if (protocolResponse) return protocolResponse;
      } catch (error) {
        const path = new URL(request.url).pathname;
        const operation = ["/api/auth/oauth2/authorize", "/api/auth/oauth2/token", "/api/auth/oauth2/userinfo",
          "/api/auth/.well-known/openid-configuration", "/api/auth/jwks"].find(route => route === path);
        return nativeFailure(operation ?? "oidc", "oidc", error);
      }
      // Expose only session and authenticated password changes; account creation stays invitation-only.
      const path = new URL(request.url).pathname;
      if (!(
        (request.method === "POST" && ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/change-password"].includes(path)) ||
        (request.method === "GET" && path === "/api/auth/get-session")
      )) return status(404, { error: "Not found", code: "NOT_FOUND" });
      // Native auth responses bypass the API envelope. Only thrown platform failures need sanitizing here.
      try {
        if (request.method === "POST") await expectedActor(request);
        if (path === "/api/auth/sign-in/email") return await sessions.signIn(request);
        if (path === "/api/auth/change-password") return await service.changePassword(await actor(request), request);
        if (path === "/api/auth/get-session" && !await service.actor(request.headers)) return Response.json(null);
        return await auth.handler(request);
      } catch (error) {
        if (error instanceof IdentityError && error.status < 500) throw error;
        return nativeFailure(path, "session", error);
      }
    }, { detail: { hide: true } })
    .get("/api/account-sessions", async ({ request, set }) => {
      set.headers["Cache-Control"] = "no-store";
      return sessions.list(request.headers);
    })
    .post("/api/account-sessions/deactivate", async ({ request }) => { await expectedActor(request); return sessions.deactivate(request); })
    .post("/api/account-sessions/:id/activate", async ({ request, params }) => { await expectedActor(request); return sessions.activate(request, params.id); }, { params: t.Object({ id: t.String({ minLength: 1, maxLength: 128 }) }) })
    .delete("/api/account-sessions/:id", async ({ request, params }) => { await expectedActor(request); return sessions.revoke(request, params.id); }, { params: t.Object({ id: t.String({ minLength: 1, maxLength: 128 }) }) })
    .get("/api/me", async ({ request }) => service.me(await actor(request)))
    .patch("/api/me", async ({ request, body }) => service.updateProfile(await actor(request), body), {
      body: t.Object({ name }),
    });
  const administration = new Elysia({ name: "mothership.identity.administration" })
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, error.publicBody());
    })
    .get("/api/grant-subjects", async ({ request }) => service.grantSubjects(await actor(request)))
    .get("/api/users", async ({ request }) => service.listUsers(await actor(request)))
    .patch("/api/users/:userId", async ({ request, params, body }) => service.updateUser(await actor(request), params.userId, body), {
      params: t.Object({ userId: id }), body: t.Object({ active: t.Optional(t.Boolean()), role: t.Optional(t.Nullable(role)) }, { minProperties: 1 }),
    })
    .get("/api/invitations", async ({ request }) => service.listGlobalInvitations(await actor(request)))
    .post("/api/invitations", async ({ request, body }) => service.inviteGlobally(await actor(request), body), {
      body: t.Object({ email, organizationId: t.Optional(id), role: t.Optional(role) }),
    })
    .delete("/api/invitations/:invitationId", async ({ request, params }) =>
      service.revokeGlobalInvitation(await actor(request), params.invitationId), {
      params: t.Object({ invitationId: id }),
    })
    .get("/api/organizations", async ({ request }) => service.listOrganizations(await actor(request)))
    .post("/api/organizations", async ({ request, body }) => service.createOrg(await actor(request), body.name), {
      body: t.Object({ name }),
    })
    .get("/api/organizations/:organizationId", async ({ request, params }) => service.requireOrg(await actor(request), params.organizationId), {
      params: t.Object({ organizationId: id }),
    })
    .patch("/api/organizations/:organizationId", async ({ request, params, body }) =>
      service.updateOrg(await actor(request), params.organizationId, body), {
      params: t.Object({ organizationId: id }), body: t.Object({ name: t.Optional(name), active: t.Optional(t.Boolean()) }),
    })
    .get("/api/organizations/:organizationId/members", async ({ request, params }) =>
      service.listMembers(await actor(request), params.organizationId), { params: t.Object({ organizationId: id }) })
    .delete("/api/organizations/:organizationId/members/:memberId", async ({ request, params, body }) =>
      service.removeMember(await actor(request), params.organizationId, params.memberId, body.generation, body.workspace ?? "retain"), {
      params: t.Object({ organizationId: id, memberId: id }),
      body: t.Object({ generation: id, workspace: t.Optional(t.Union([t.Literal("retain"), t.Literal("delete")])) }),
    })
    .patch("/api/organizations/:organizationId/members/:memberId", async ({ request, params, body }) =>
      service.updateMember(await actor(request), params.organizationId, params.memberId, body), {
      params: t.Object({ organizationId: id, memberId: id }),
      body: t.Object({ role: t.Optional(role), active: t.Optional(t.Boolean()) }),
    })
    .get("/api/organizations/:organizationId/invitations", async ({ request, params }) =>
      service.listInvitations(await actor(request), params.organizationId), { params: t.Object({ organizationId: id }) })
    .post("/api/organizations/:organizationId/invitations", async ({ request, params, body }) =>
      service.invite(await actor(request), params.organizationId, body.email, body.role), {
      params: t.Object({ organizationId: id }), body: t.Object({ email, role }),
    })
    .delete("/api/organizations/:organizationId/invitations/:invitationId", async ({ request, params }) =>
      service.revokeInvitation(await actor(request), params.organizationId, params.invitationId), {
      params: t.Object({ organizationId: id, invitationId: id }),
    })
    .post("/api/invitations/preview", ({ body }) => service.previewInvitation(body.token), {
      body: t.Object({ token: invitationToken }),
    })
    .post("/api/invitations/accept", async ({ request, body }) =>
      service.accept(await service.actor(request.headers), body), {
      body: t.Object({
        token: invitationToken,
        name: t.Optional(name),
        password: t.Optional(t.String({ minLength: 8, maxLength: 128 })),
      }),
    });
  return { core, administration };
}
