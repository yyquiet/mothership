import { IdentityError } from "@mothership/identity";
import { Elysia, t } from "elysia";
import { ClusterError } from "../adapters/cluster";
import { present, type createWorkspaceService } from "../services/workspaces";
import { WorkspaceError, type SandboxDependencies } from "../types";

const id = t.String({ format: "uuid" });
const resource = "/api/organizations/:organizationId/sandboxes";

/** Binds workspace management to HTTP and maps domain failures to responses. */
export function createWorkspaceRoutes(identity: SandboxDependencies["identity"], service: ReturnType<typeof createWorkspaceService>) {
  const actor = async (headers: Headers) => {
    const current = await identity.actor(headers);
    if (!current) throw new WorkspaceError(401, "Sign in required");
    return current;
  };
  const org = t.Object({ organizationId: id });
  const params = t.Object({ organizationId: id, id });
  return new Elysia({ name: "mothership.sandboxes" })
    .onError(({ error, status }) => {
      if (error instanceof WorkspaceError || error instanceof IdentityError) return status(error.status, { error: error.message });
      if (error instanceof ClusterError) return status(502, { error: "Sandbox cluster unavailable" });
    })
    .get(resource, async ({ request, params }) =>
      (await service.list(await actor(request.headers), params.organizationId)).map(present), { params: org })
    .get(resource + "/mine", async ({ request, params }) => {
      const result = await service.mine(await actor(request.headers), params.organizationId);
      return result ? present(result) : null;
    }, { params: org })
    .post(resource, async ({ request, params, body }) =>
      present(await service.assign(await actor(request.headers), params.organizationId, body.memberId)),
    { params: org, body: t.Object({ memberId: id }) })
    .get(resource + "/:id", async ({ request, params }) =>
      present(await service.get(await actor(request.headers), params.organizationId, params.id)), { params })
    .post(resource + "/:id/start", async ({ request, params }) =>
      present(await service.start(await actor(request.headers), params.organizationId, params.id)), { params })
    .post(resource + "/:id/stop", async ({ request, params }) =>
      present(await service.stop(await actor(request.headers), params.organizationId, params.id)), { params });
}
