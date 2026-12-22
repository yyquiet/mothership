import { IdentityError } from "@mothership/identity";
import { Elysia, t } from "elysia";
import { ClusterError } from "../adapters/cluster";
import type { createWorkspaceService } from "../services/workspaces";
import type { RuntimeService } from "../services/runtime";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";

const id = t.String({ format: "uuid" });
const org = "/api/organizations/:organizationId";
const resource = org + "/sandboxes";
const config = {
  image: t.Optional(t.String({ minLength: 1, maxLength: 512 })),
  cpu: t.Optional(t.Number({ exclusiveMinimum: 0 })),
  memoryMb: t.Optional(t.Integer({ minimum: 1 })),
  diskGb: t.Optional(t.Integer({ minimum: 1 })),
  expiresAt: t.Optional(t.String({ format: "date-time" })),
};

/** Prevents upstream messages and Elysia's body validation diagnostics from exposing submitted node credentials. */
export function routeError({ error, code }: { error: unknown; code: string | number }) {
  if (error instanceof WorkspaceError || error instanceof IdentityError)
    return Response.json(
      { error: error.message, code: error.code, ...(error instanceof WorkspaceError && error.params ? { params: error.params } : {}) },
      { status: error.status },
    );
  if (error instanceof ClusterError)
    return Response.json(
      { code: "SANDBOX_RUNTIME_REQUEST_FAILED", error: "运行服务请求失败，请检查节点配置并重试。" },
      { status: [400, 404, 409].includes(error.status) ? error.status : 502 },
    );
  if (code === "VALIDATION" || code === "PARSE") return Response.json({ code: "SANDBOX_REQUEST_INVALID", error: "请求参数无效。" }, { status: 400 });
}

/** Binds logical workspace DTOs to HTTP. Accepted operations remain observable until the worker confirms completion. */
export function createWorkspaceRoutes(
  identity: SandboxDependencies["identity"],
  service: ReturnType<typeof createWorkspaceService>,
  runtime: RuntimeService,
) {
  const actor = async (headers: Headers) => {
    const a = await identity.actor(headers);
    if (!a) throw new WorkspaceError(401, "请先登录。", "SIGN_IN_REQUIRED");
    return a;
  };
  async function response(w: Workspace | null) {
    if (!w) return new Response(null, { status: 204 });
    return Response.json(await service.view(w), { status: w.operation ? 202 : 200 });
  }
  const orgParams = t.Object({ organizationId: id }),
    params = t.Object({ organizationId: id, id });
  const plugin = new Elysia({ name: "mothership.sandboxes" })
    .onError(routeError)
    .get(
      org + "/workspace-options",
      async ({ request, params }) => runtime.options(await actor(request.headers), params.organizationId),
      { params: orgParams },
    )
    .get(
      resource,
      async ({ request, params }) => service.list(await actor(request.headers), params.organizationId),
      { params: orgParams },
    )
    .get(
      resource + "/mine",
      async ({ request, params }) => {
        const w = await service.mine(await actor(request.headers), params.organizationId);
        return w ? service.view(w) : null;
      },
      { params: orgParams },
    )
    .post(
      resource,
      async ({ request, params, body }) =>
        response(await service.assign(await actor(request.headers), params.organizationId, body.memberId, body)),
      {
        params: orgParams,
        body: t.Object(
          {
            ...config,
            memberId: id,
            poolId: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
            startNow: t.Optional(t.Boolean()),
          },
          { additionalProperties: false },
        ),
      },
    )
    .get(
      resource + "/:id",
      async ({ request, params }) =>
        service.view(await service.get(await actor(request.headers), params.organizationId, params.id)),
      { params },
    )
    .patch(
      resource + "/:id",
      async ({ request, params, body }) =>
        response(await service.patch(await actor(request.headers), params.organizationId, params.id, body)),
      { params, body: t.Object({ ...config, poolId: t.Optional(t.String()) }, { additionalProperties: false }) },
    )
    .delete(
      resource + "/:id",
      async ({ request, params }) =>
        response(await service.perform(await actor(request.headers), params.organizationId, params.id, "delete")),
      { params },
    );
  for (const op of ["start", "stop", "restart", "retry"] as const)
    plugin.post(
      resource + "/:id/" + op,
      async ({ request, params }) =>
        response(await service.perform(await actor(request.headers), params.organizationId, params.id, op)),
      { params },
    );
  return { plugin, actor };
}
