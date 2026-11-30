import { Elysia, t, type TSchema, type Static } from "elysia";
import { IdentityError } from "@mothership/identity";
import { PublicationError, type Audience, type PublicationDependencies, type Resource } from "../types";
import type { createPublicationService } from "../services/publications";

export const uuid = t.String({ format: "uuid" });
const name = t.String({ minLength: 1, maxLength: 120 });
const key = t.String({ pattern: "^[a-z][a-z0-9_-]{0,30}$" });
const audience = t.Nullable(t.Array(uuid, { maxItems: 100 }));
const org = t.Object({ organizationId: uuid });
const params = t.Object({ organizationId: uuid, id: uuid });
const versionParams = t.Object({ organizationId: uuid, id: uuid, versionId: uuid });

/** Builds the administration routes for one kind of enterprise resource. */
export function createPublicationRoutes<S extends TSchema>(options: Pick<PublicationDependencies, "identity"> & {
  kind: Resource["kind"]; path: string; schema: S;
  store: ReturnType<typeof createPublicationService<Static<S>>>;
}) {
  const { path, schema, identity, store } = options;
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required");
    return current;
  };
  const plugin = new Elysia({ name: `mothership.publication.${options.kind}` })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message, ...(error instanceof IdentityError && error.code ? { code: error.code } : {}) });
    })
    .get(path, async ({ request, params }) => store.list(await actor(request), params.organizationId), { params: org })
    .post(path, async ({ request, params: { organizationId }, body }) => {
      const current = await actor(request);
      const input = body as { name: string; key: string; audience: Audience; definition: Static<S> };
      return store.create(current, organizationId, input);
    }, { params: org, body: t.Object({ name, key, audience, definition: schema }) })
    .post(path + "/:id/versions", async ({ request, params: { organizationId, id }, body }) => {
      const current = await actor(request);
      const input = body as { name: string; definition: Static<S> };
      return store.publish(current, organizationId, id, input.definition, input.name);
    }, { params, body: t.Object({ name, definition: schema }) })
    .patch(path + "/:id/audience", async ({ request, params: { organizationId, id }, body }) =>
      store.setAudience(await actor(request), organizationId, id, body.audience), {
      params, body: t.Object({ audience }),
    })
    .get(path + "/:id/history", async ({ request, params: { organizationId, id } }) =>
      store.history(await actor(request), organizationId, id), { params })
    .delete(path + "/:id/versions/:versionId", async ({ request, params: { organizationId, id, versionId } }) =>
      store.withdraw(await actor(request), organizationId, id, versionId), { params: versionParams })
    .post(path + "/:id/versions/:versionId/restore", async ({ request, params: { organizationId, id, versionId } }) =>
      store.restore(await actor(request), organizationId, id, versionId), { params: versionParams });
  return plugin;
}
