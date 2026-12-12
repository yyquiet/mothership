import { Elysia, t } from "elysia";
import { IdentityError } from "@mothership/identity";
import { PublicationError, uuid, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { alias, type ModelGateway } from "../definition";
import { forwardCompletion } from "../adapters/litellm";
import type { createModelService } from "../services/models";

export const modelPath = "/api/organizations/:organizationId/models";
const organizationParams = t.Object({ organizationId: uuid });

/** Adds catalog and runtime endpoints to the publication plugin. */
export function createModelRoutes(identity: PublicationDependencies["identity"], access: ResourceAccess, gateway: ModelGateway | null,
  service: ReturnType<typeof createModelService>) {
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required");
    return current;
  };
  return new Elysia({ name: "mothership.models.catalog" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message, ...(error instanceof IdentityError && error.code ? { code: error.code } : {}) });
    })
    .get(modelPath + "/catalog", async ({ request, params: { organizationId } }) =>
      service.catalog(await actor(request), organizationId), { params: organizationParams })
    .post(modelPath + "/catalog", async ({ request, params: { organizationId }, body }) =>
      service.assign(await actor(request), organizationId, body.alias), { params: organizationParams, body: t.Object({ alias }) })
    .delete(modelPath + "/catalog/:id", async ({ request, params: { organizationId, id }, status }) => {
      await service.unassign(await actor(request), organizationId, id);
      return status(204, null);
    }, { params: t.Object({ organizationId: uuid, id: uuid }) })
    .post("/api/v1/runtime/models/:id/chat/completions", async ({ request, params: { id } }) => {
      const scope = await access(request);
      const item = scope && await service.visible(scope, id);
      if (!scope || !item || !gateway) return Response.json({ error: "Model not available" }, { status: 403 });
      return forwardCompletion(request, gateway, {
        key: item.resource.key, alias: item.version.definition.alias, memberId: scope.memberId,
      }, async () => {
        const currentScope = await access(request);
        return !!currentScope && !!(await service.visible(currentScope, id));
      });
    }, { params: t.Object({ id: uuid }), parse: "none" });
}
