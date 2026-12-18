import { GatewayUpstreamError, managementFailure } from "../adapters/gateway";
import { modelActions } from "../services/catalog";
import { can } from "@mothership/authorization";
import { Elysia, t } from "elysia";
import { IdentityError } from "@mothership/identity";
import { uuid, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { GatewayError, GatewayInferenceError } from "../gateway-types";
import type { createManagedModelService } from "../services/gateway";
import { budgetPeriod } from "../services/gateway-utils";

const modelConfig = t.Object({ protocol: t.Union([t.Literal("openai"), t.Literal("anthropic")]), baseURL: t.String({ maxLength: 2048 }),
  model: t.String({ minLength: 1, maxLength: 300 }), contextWindow: t.Integer({ minimum: 1024, maximum: 2_000_000 }),
  inputCostPerMillion: t.Number({ minimum: 0, maximum: 1_000_000_000 }), outputCostPerMillion: t.Number({ minimum: 0, maximum: 1_000_000_000 }),
  cacheReadCostPerMillion: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })),
  cacheWriteCostPerMillion: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })), supportsTools: t.Boolean(), supportsImages: t.Boolean() });
const ids = t.Array(uuid, { minItems: 1, maxItems: 200 }), scope = t.Nullable(t.Array(uuid, { maxItems: 10000 }));
const users = t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10000 });
const idParams = t.Object({ id: uuid });
const installationRevision = t.Integer({ minimum: 1 });
const revision = t.Integer({ minimum: 1 });
const modelName = t.String({ minLength: 1, maxLength: 120 });

/** Exposes platform administration separately from the signed-in account's personal report. */
export function createGatewayRoutes(identity: PublicationDependencies["identity"], access: ResourceAccess, service: ReturnType<typeof createManagedModelService>) {
  const actor = async (request: Request, ...actions: string[]) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new GatewayError(401, "SIGN_IN_REQUIRED");
    if (!actions.every(action => can(current, action))) throw new GatewayError(403, "MODEL_ACCESS_DENIED");
    return current;
  };
  const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
  const path = "/api/model-gateway";
  return new Elysia({ name: "mothership.models.system" })
    .onError(({ error, status, request }) => {
      if (error instanceof GatewayInferenceError)
        return status(error.status, { error: { message: error.message, type: error.type, code: error.code } });
      if (error instanceof IdentityError)
        return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      // Chat completions keep their native body. Management calls never forward provider 401s.
      if (new URL(request.url).pathname.startsWith("/api/v1/runtime/")) {
        if (error instanceof GatewayUpstreamError)
          return status(error.status === 504 ? 504 : 502, { error: { code: "upstream_error", type: "upstream_error", message: "上游模型调用失败。" } });
        if (error instanceof GatewayError) return status(error.status, { error: error.message });
        return;
      }
      const failure = error instanceof GatewayUpstreamError ? managementFailure(error) : error;
      if (failure instanceof GatewayError) return status(failure.status, { error: failure.message, code: failure.code });
    })
    .get(path + "/models", async ({ request }) => ({ ...await service.catalog.list(await actor(request, "model.read")), configured: service.configured }))
    .post(path + "/models", async ({ request, body }) => service.catalog.create(await actor(request, ...modelActions(body, true)), body), {
      body: t.Object({ name: modelName, alias: t.String({ minLength: 1, maxLength: 150, pattern: "^[A-Za-z0-9_.:/-]+$" }),
        config: modelConfig, apiKey: t.String({ minLength: 1, maxLength: 4096 }), organizationIds: t.Optional(scope), userIds: t.Optional(users) }),
    })
    .patch(path + "/models/:id", async ({ request, params, body }) => service.catalog.update(await actor(request, ...modelActions(body)), params.id, body), {
      params: idParams, body: t.Object({ name: t.Optional(modelName), config: t.Optional(modelConfig),
        apiKey: t.Optional(t.String({ maxLength: 4096 })), organizationIds: t.Optional(scope), grantRevision: t.Optional(t.Integer({ minimum: 1 })), enabled: t.Optional(t.Boolean()) }),
    })
    .patch(path + "/models/:id/organizations", async ({ request, params, body }) => {
      const current = await actor(request, "model.grant");
      if (Object.keys(body).some(field => !["organizationIds", "userIds", "extensionIds", "extensionRevisions", "grantRevision"].includes(field)))
        throw new GatewayError(422, "MODEL_GRANT_INVALID");
      return service.catalog.update(current, params.id, body);
    }, {
      params: idParams, body: t.Object({ organizationIds: scope, userIds: t.Optional(users), extensionIds: t.Optional(t.Array(uuid, { maxItems: 1000 })),
        extensionRevisions: t.Optional(t.Record(t.String(), installationRevision, { maxProperties: 1000 })),
        grantRevision: t.Optional(t.Integer({ minimum: 1 })) }, { additionalProperties: true }),
    })
    .post(path + "/models/:id/test", async ({ request, params }) => service.catalog.test(await actor(request, "model.test"), params.id), { params: idParams })
    .post(path + "/models/:id/enable", async ({ request, params }) => service.catalog.enable(await actor(request, "model.enable"), params.id), { params: idParams })
    .delete(path + "/models/:id", async ({ request, params }) => service.catalog.remove(await actor(request, "model.delete"), params.id), { params: idParams })
    .get(path + "/quotas", async ({ request }) => service.quotas.list(await actor(request, "budget.read")))
    .get(path + "/extension-quotas", async ({ request }) => {
      await actor(request, "budget.read");
      return service.extensions.list();
    })
    .patch(path + "/extension-quotas/:id", async ({ request, params, body }) =>
      service.extensions.update(await actor(request, "budget.update"), params.id, body), {
      params: idParams, body: t.Object({ installationRevision, revision, budget: t.Number({ minimum: 0, maximum: 1_000_000_000 }), paused: t.Boolean() }),
    })
    .post(path + "/extension-quotas/:id/reset", async ({ request, params, body }) =>
      service.extensions.reset(await actor(request, "budget.reset"), params.id, body.installationRevision, body.revision),
      { params: idParams, body: t.Object({ installationRevision, revision }) })
    .patch(path + "/quotas/batch", async ({ request, body }) => service.quotas.update(await actor(request, "budget.update"), body.ids, body), {
      body: t.Object({ ids, budget: t.Optional(t.Number({ minimum: 0, maximum: 1_000_000_000 })), paused: t.Optional(t.Boolean()) }),
    })
    .post(path + "/quotas/reset", async ({ request, body }) => service.quotas.reset(await actor(request, "budget.reset"), body.ids), { body: t.Object({ ids }) })
    .post(path + "/quotas/:id/rotate", async ({ request, params }) => service.runtime.rotate(await actor(request, "budget.rotate"), params.id), { params: idParams })
    .patch(path + "/settings", async ({ request, body }) => service.quotas.settings(await actor(request, "budget.update"), body.defaultBudget), {
      body: t.Object({ defaultBudget: t.Number({ minimum: 0, maximum: 1_000_000_000 }) }),
    })
    .get(path + "/usage", async ({ request }) => service.usage.report(await actor(request, "usage.read"), query(request)))
    .get(path + "/mine", async ({ request }) => {
      const current = await actor(request), report = await service.usage.report(current, query(request), true);
      return { quota: await service.quotas.mine(current.userId), period: budgetPeriod(), report };
    })
    .get("/api/organizations/:organizationId/models", async ({ request, params }) =>
      service.listForOrganization(await actor(request), params.organizationId), { params: t.Object({ organizationId: uuid }) })
    .get("/api/organizations/:organizationId/models/catalog", async ({ request, params }) =>
      service.organizationCatalog(await actor(request), params.organizationId), { params: t.Object({ organizationId: uuid }) })
    .post("/api/v1/runtime/models/:id/chat/completions", async ({ request, params }) =>
      service.runtime.complete(request, params.id, await access(request)), { params: idParams, parse: "none" });
}
