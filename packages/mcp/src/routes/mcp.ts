import { IdentityError } from "@mothership/identity";
import { Elysia, t } from "elysia";
import { PublicationError, uuid, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { endpoint } from "../definition";
import type { createMcpTransport } from "../adapters/streamable-http";
import type { createMcpService } from "../services/mcp";

export const mcpPath = "/api/organizations/:organizationId/mcp";
const org = t.Object({ organizationId: uuid });

/** Binds approved endpoint administration and runtime MCP requests to HTTP. */
export function createMcpRoutes(identity: PublicationDependencies["identity"], access: ResourceAccess,
  service: ReturnType<typeof createMcpService>, forward: ReturnType<typeof createMcpTransport>) {
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required");
    return current;
  };
  return new Elysia({ name: "mothership.mcp.config" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message });
    })
    .get(mcpPath + "/endpoints", async ({ request, params: { organizationId } }) =>
      service.endpoints(await actor(request), organizationId), { params: org })
    .post(mcpPath + "/probe", async ({ request, params: { organizationId }, body }) =>
      service.inspect(await actor(request), organizationId, body.endpoint), { params: org, body: t.Object({ endpoint }) })
    .all("/api/runtime/mcp/:id", async ({ request, params: { id } }) => {
      if (!["GET", "POST", "DELETE"].includes(request.method)) return new Response(null, { status: 405 });
      const scope = await access(request);
      const entry = scope && await service.target(scope, id);
      if (!entry) return Response.json({ error: "MCP resource not available" }, { status: 403 });
      return forward(request, id, entry, async () => {
        const currentScope = await access(request);
        return !!currentScope && !!(await service.visible(currentScope, id));
      });
    }, { params: t.Object({ id: uuid }), parse: "none" });
}
