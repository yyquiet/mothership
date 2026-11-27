import { PublicationError, uuid, type SystemPublicationDependencies } from "@mothership/publications";
import { Elysia, t } from "elysia";
import type { AgentStore } from "../services/agents";
import type { createAgentDependencyRules } from "../services/dependencies";

/** Exposes a read-only preview of the checks repeated on publish. */
export function createAgentCheckRoutes({ db, identity }: SystemPublicationDependencies, path: string, store: AgentStore,
  rules: ReturnType<typeof createAgentDependencyRules>) {
  return new Elysia({ name: "mothership.agent-check" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError) return status(error.status, { error: error.message });
    })
    .get(path + "/:id/publish-check", async ({ params: { id }, request }) => {
      const actor = await identity.actor(request.headers);
      if (!actor) throw new PublicationError(401, "Sign in required");
      const entry = await store.get(actor, id);
      if (!entry) throw new PublicationError(404, "Resource not found");
      return rules.check(entry, { actor, connection: db });
    }, { params: t.Object({ id: uuid }) });
}
