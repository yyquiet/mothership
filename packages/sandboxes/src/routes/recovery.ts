import type { Actor } from "@mothership/identity";
import { Elysia, t } from "elysia";
import type { createRecoveryService } from "../services/recovery";
import { routeError } from "./workspaces";

const uuid = t.String({ format: "uuid" });
const params = t.Object({ id: uuid });
const proof = t.Object({ instanceId: uuid }, { additionalProperties: false });

/** Mounted only on workspace resources. The browser must echo the observed allocation ID. */
export function createRecoveryRoutes(actor: (headers: Headers) => Promise<Actor>, service: ReturnType<typeof createRecoveryService>) {
  return new Elysia({ name: "mothership.workspace-recovery", prefix: "/api/workspace-resources" })
    .onError(routeError)
    .get("/recovery-candidates", async ({ request }) => service.candidates(await actor(request.headers)))
    .post("/workspaces/:id/start", async ({ request, params, body }) =>
      service.start(() => actor(request.headers), params.id, body.instanceId), { params, body: proof })
    .get("/workspaces/:id/readiness", async ({ request, params, query }) =>
      service.readiness(await actor(request.headers), params.id, query.instanceId), { params, query: proof });
}
