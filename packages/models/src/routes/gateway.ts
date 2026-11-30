import { Elysia, t } from "elysia";
import { IdentityError } from "@mothership/identity";
import { PublicationError, uuid, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { GatewayError, GatewayInferenceError } from "../gateway-types";
import type { createManagedModelService } from "../services/gateway";
import { budgetPeriod } from "../services/gateway-utils";

const modelConfig = t.Object({ protocol: t.Union([t.Literal("openai"), t.Literal("anthropic")]), baseURL: t.String({ maxLength: 2048 }),
  model: t.String({ minLength: 1, maxLength: 300 }), contextWindow: t.Integer({ minimum: 1024, maximum: 2_000_000 }),
  inputCostPerMillion: t.Number({ minimum: 0, maximum: 1_000_000_000 }), outputCostPerMillion: t.Number({ minimum: 0, maximum: 1_000_000_000 }),
  cacheReadCostPerMillion: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })),
  cacheWriteCostPerMillion: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })), supportsTools: t.Boolean(), supportsImages: t.Boolean() });
const ids = t.Array(uuid, { minItems: 1, maxItems: 200 }), scope = t.Nullable(t.Array(uuid, { maxItems: 10000 }));
const idParams = t.Object({ id: uuid });
const modelName = t.String({ minLength: 1, maxLength: 120 });

/** Exposes platform administration separately from the signed-in account's personal report. */
export function createGatewayRoutes(identity: PublicationDependencies["identity"], access: ResourceAccess, service: ReturnType<typeof createManagedModelService>) {
  const actor = async (request: Request, admin = true) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new GatewayError(401, "请先登录。");
    if (admin && !current.platformAdmin) throw new GatewayError(403, "仅系统管理员可管理模型网关。");
    return current;
  };
  const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
  const path = "/api/model-gateway";
  return new Elysia({ name: "mothership.models.system" })
    .onError(({ error, status }) => {
      if (error instanceof GatewayInferenceError)
        return status(error.status, { error: { message: error.message, type: error.type, code: error.code } });
      if (error instanceof GatewayError || error instanceof IdentityError || error instanceof PublicationError)
        return status(error.status, { error: error.message, ...(error instanceof IdentityError && error.code ? { code: error.code } : {}) });
    })
    .get(path + "/models", async ({ request }) => ({ ...await service.catalog.list(await actor(request)), configured: service.configured }))
    .post(path + "/models", async ({ request, body }) => service.catalog.create(await actor(request), body), {
      body: t.Object({ name: modelName, alias: t.String({ minLength: 1, maxLength: 150, pattern: "^[A-Za-z0-9_.:/-]+$" }),
        config: modelConfig, apiKey: t.String({ minLength: 1, maxLength: 4096 }), organizationIds: t.Optional(scope) }),
    })
    .patch(path + "/models/:id", async ({ request, params, body }) => service.catalog.update(await actor(request), params.id, body), {
      params: idParams, body: t.Object({ name: t.Optional(modelName), config: t.Optional(modelConfig),
        apiKey: t.Optional(t.String({ maxLength: 4096 })), organizationIds: t.Optional(scope), enabled: t.Optional(t.Boolean()) }),
    })
    .patch(path + "/models/:id/organizations", async ({ request, params, body }) => {
      const current = await actor(request);
      if (Object.keys(body).some((field) => field !== "organizationIds"))
        throw new GatewayError(422, "组织授权请求只能包含组织范围。");
      return service.catalog.update(current, params.id, { organizationIds: body.organizationIds });
    }, {
      params: idParams, body: t.Object({ organizationIds: scope }, { additionalProperties: true }),
    })
    .post(path + "/models/:id/test", async ({ request, params }) => service.catalog.test(await actor(request), params.id), { params: idParams })
    .post(path + "/models/:id/enable", async ({ request, params }) => service.catalog.enable(await actor(request), params.id), { params: idParams })
    .delete(path + "/models/:id", async ({ request, params }) => service.catalog.remove(await actor(request), params.id), { params: idParams })
    .get(path + "/quotas", async ({ request }) => service.quotas.list(await actor(request)))
    .patch(path + "/quotas/batch", async ({ request, body }) => service.quotas.update(await actor(request), body.ids, body), {
      body: t.Object({ ids, budget: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })), paused: t.Optional(t.Boolean()) }),
    })
    .post(path + "/quotas/reset", async ({ request, body }) => service.quotas.reset(await actor(request), body.ids), { body: t.Object({ ids }) })
    .post(path + "/quotas/:id/rotate", async ({ request, params }) => service.runtime.rotate(await actor(request), params.id), { params: idParams })
    .patch(path + "/settings", async ({ request, body }) => service.quotas.settings(await actor(request), body.defaultBudget), {
      body: t.Object({ defaultBudget: t.Number({ minimum: 0, maximum: 1_000_000_000 }) }),
    })
    .get(path + "/usage", async ({ request }) => service.usage.report(await actor(request), query(request)))
    .get(path + "/mine", async ({ request }) => {
      const current = await actor(request, false), report = await service.usage.report(current, query(request), true);
      return { quota: await service.quotas.mine(current.userId), period: budgetPeriod(), report };
    })
    .get("/api/organizations/:organizationId/models", async ({ request, params }) =>
      service.listForOrganization(await actor(request, false), params.organizationId), { params: t.Object({ organizationId: uuid }) })
    .get("/api/organizations/:organizationId/models/catalog", async ({ request, params }) =>
      service.organizationCatalog(await actor(request, false), params.organizationId), { params: t.Object({ organizationId: uuid }) })
    .post("/api/runtime/models/:id/chat/completions", async ({ request, params }) =>
      service.runtime.complete(request, params.id, await access(request)), { params: idParams, parse: "none" });
}
