import { Elysia, t } from "elysia";
import { createIdentityService, IdentityError, type IdentityDependencies } from "./service";

export { IdentityError } from "./service";
export type { Actor, Role } from "./service";
const id = t.String({ format: "uuid" });
const name = t.String({ minLength: 1, maxLength: 120 });
const role = t.Union([t.Literal("member"), t.Literal("admin")]);
const email = t.String({ format: "email", maxLength: 254 });

/** Creates the identity routes and narrow server-side membership interface. */
export function createIdentityModule(deps: IdentityDependencies) {
  const service = createIdentityService(deps);
  const actor = async (request: Request) => {
    const current = await service.actor(request.headers);
    if (!current) throw new IdentityError(401, "Sign in required");
    return current;
  };
  const plugin = new Elysia({ name: "mothership.identity" })
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, { error: error.message });
    })
    .all("/api/auth/*", ({ request, status }) => {
      // Expose only the session endpoints. New accounts are created inside invitation transactions.
      const path = new URL(request.url).pathname;
      if (!(
        (request.method === "POST" && ["/api/auth/sign-in/email", "/api/auth/sign-out"].includes(path)) ||
        (request.method === "GET" && path === "/api/auth/get-session")
      )) return status(404, { error: "Not found" });
      return service.auth.handler(request);
    }, { detail: { hide: true } })
    .get("/api/me", async ({ request }) => actor(request))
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
    .post("/api/invitations/accept", async ({ request, body }) =>
      service.accept(await service.actor(request.headers), body), {
      body: t.Object({
        token: t.String({ minLength: 1, maxLength: 128 }),
        name: t.Optional(name),
        password: t.Optional(t.String({ minLength: 8, maxLength: 128 })),
      }),
    });
  return {
    plugin, bootstrapAdmin: service.bootstrapAdmin,
    actor: service.actor, membership: service.membership, activeMember: service.activeMember, requireOrg: service.requireOrg,
  };
}
