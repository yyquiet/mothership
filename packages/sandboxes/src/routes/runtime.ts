import { Elysia, t } from "elysia";
import type { Actor } from "@mothership/identity";
import type { RuntimeService } from "../services/runtime";
import { routeError } from "./workspaces";

const name = t.String({ minLength: 1, maxLength: 120 });
const mode = t.Union([t.Literal("count"), t.Literal("resources")]);
const lease = t.Integer({ minimum: 60, maximum: 94608000 });
const pool = t.Object(
  { name, mode, defaultLeaseSeconds: lease, maxLeaseSeconds: lease, active: t.Optional(t.Boolean()), tags: t.Optional(t.Array(t.String(), { maxItems: 31, description: "仅自定义标签，usage: 前缀由系统保留。" })) },
  { additionalProperties: false },
);
const node = t.Object(
  {
    poolId: name,
    name,
    baseUrl: t.String({ maxLength: 2048 }),
    apiKey: t.Optional(t.String({ minLength: 1, maxLength: 4096 })),
    workspaceRoot: t.String({ maxLength: 1024 }),
    active: t.Optional(t.Boolean()),
    maxSandboxes: t.Optional(t.Integer({ minimum: 0 })),
    cpuCapacity: t.Optional(t.Number({ exclusiveMinimum: 0 })),
    memoryCapacityMb: t.Optional(t.Integer({ minimum: 1 })),
    diskCapacityGb: t.Optional(t.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);

/** Platform-scoped resource management never uses the browser's selected organization. */
export function createRuntimeRoutes(actor: (headers: Headers) => Promise<Actor>, service: RuntimeService, prefix: "/api/workspace-resources" | "/api/sandbox-resources" = "/api/workspace-resources") {
  return new Elysia({ name: "mothership.resources." + service.kind, prefix })
    .onError(routeError)
    .get("/pools", async ({ request }) => service.pools(await actor(request.headers)))
    .post("/pools", async ({ request, body }) => service.writePool(await actor(request.headers), null, body), {
      body: pool,
    })
    .patch(
      "/pools/:id",
      async ({ request, params, body }) => service.writePool(await actor(request.headers), params.id, body),
      { body: t.Partial(pool) },
    )
    .delete("/pools/:id", async ({ request, params }) => {
      await service.deletePool(await actor(request.headers), params.id);
      return new Response(null, { status: 204 });
    })
    .get("/pools/:id/nodes", async ({ request, params }) => service.nodes(await actor(request.headers), params.id))
    .post("/nodes", async ({ request, body }) => service.writeNode(await actor(request.headers), null, body), {
      body: node,
    })
    .patch(
      "/nodes/:id",
      async ({ request, params, body }) => service.writeNode(await actor(request.headers), params.id, body),
      { body: t.Partial(node) },
    )
    .delete("/nodes/:id", async ({ request, params }) => {
      await service.deleteNode(await actor(request.headers), params.id);
      return new Response(null, { status: 204 });
    })
    .post("/nodes/:id/check", async ({ request, params }) => service.check(await actor(request.headers), params.id))
    .get("/nodes/:id/instances", async ({ request, params }) =>
      service.instances(await actor(request.headers), params.id),
    );
}
