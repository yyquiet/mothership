import { PublicationError, uuid, type SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceImpactProposal, ResourceReference, ResourceDependencyImpact } from "@mothership/publications/contracts";
import { Elysia, t } from "elysia";
import type { AgentStore } from "../services/agents";
import type { createAgentDependencyRules } from "../services/dependencies";

type Actor = Parameters<AgentStore["get"]>[0];
/** Other domains contribute read-only references through application wiring. */
export type AgentReferenceReaders = {
  dependencyReferences?: (actor: Actor, versionIds: string[]) => Promise<ResourceReference[]>;
  dependencyImpact?: (actor: Actor, versionIds: string[], proposal: ResourceImpactProposal) => Promise<ResourceDependencyImpact[]>;
};

/** Read-only previews use the current administrative identity and observed revision. */
export function createAgentCheckRoutes({ db, identity, dependencyImpact, dependencyReferences }: SystemPublicationDependencies & AgentReferenceReaders,
  path: string, store: AgentStore, rules: ReturnType<typeof createAgentDependencyRules>) {
  async function read(request: Request, id: string) {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new PublicationError(401, "Sign in required", "SIGN_IN_REQUIRED");
    const entry = await store.get(actor, id);
    if (!entry) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
    return { actor, entry };
  }
  const params = t.Object({ id: uuid });
  return new Elysia({ name: "mothership.agent-check" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError) return status(error.status, { error: error.message, code: error.code });
    })
    .get(path + "/:id/references", async ({ request, params }) => {
      const { actor, entry } = await read(request, params.id);
      return dependencyReferences?.(actor, entry.versions.map(v => v.id)) ?? [];
    }, { params })
    .post(path + "/:id/impact", async ({ request, params, body }) => {
      const { actor, entry } = await read(request, params.id);
      if (entry.revision !== body.revision) throw new PublicationError(409, "Resource revision changed", "PUBLICATION_STALE_REVISION");
      if (body.withdrawnVersionId && !entry.versions.some(v => v.id === body.withdrawnVersionId)) throw new PublicationError(404,"Version not found", "PUBLICATION_VERSION_MISSING");
      return dependencyImpact?.(actor, entry.versions.filter(v => !v.withdrawnAt).map(v => v.id), body) ?? [];
    }, { params, body: t.Object({ revision: t.Integer({minimum:1}), enabled: t.Optional(t.Boolean()),
      userIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10_000 })),
      organizationIds: t.Optional(t.Nullable(t.Array(uuid, {maxItems:10000}))), withdrawnVersionId: t.Optional(uuid) }) })
    .get(path + "/:id/publish-check", async ({ params: { id }, request }) => {
      const { actor, entry } = await read(request, id);
      return rules.check(entry, { actor, connection: db });
    }, { params });
}
