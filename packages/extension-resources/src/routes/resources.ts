import { createSystemPublicationRoutes, PublicationError, requirePublicationPermission, uuid } from "@mothership/publications";
import { Elysia, t } from "elysia";
import type { ResourceDefinition } from "../../contracts";
import type { createResourceService } from "../services/resources";
import type { createResourceRuntime } from "../services/runtime";
import type { ExtensionResourceDependencies } from "../types";

const schema = t.Object({
  type: t.String({ minLength: 1, maxLength: 256 }),
  installationId: uuid,
  generation: t.String({ minLength: 1, maxLength: 256 }),
  values: t.Record(t.String(), t.String({ maxLength: 8192 }), { maxProperties: 16 }),
}, { additionalProperties: false });

/** Reuses the platform publication lifecycle. The separate MCP transport never accepts a browser session. */
export function createResourceRoutes({ identity }: ExtensionResourceDependencies, resources: ReturnType<typeof createResourceService>,
  runtime: ReturnType<typeof createResourceRuntime>) {
  const publication = createSystemPublicationRoutes<typeof schema, ResourceDefinition>({
    identity, store: resources.store, schema, path: "/api/extension-resources", kind: "extensionResource",
  });
  return new Elysia({ name: "mothership.extension-resources" }).use(publication)
    .onError(({ error, status }) => {
      if (error instanceof PublicationError) return status(error.status, { error: error.message });
    })
    .get("/api/extension-resource-types", async ({ request, set }) => {
      const actor = await identity.actor(request.headers);
      if (!actor) throw new PublicationError(401, "Sign in required");
      requirePublicationPermission(actor, "extensionResource.read");
      set.headers["Cache-Control"] = "private, no-store";
      return resources.types();
    })
    .all("/api/v1/runtime/extension-resources/:id", ({ request, params }) => runtime(request, params.id),
      { params: t.Object({ id: uuid }), parse: "none" });
}
