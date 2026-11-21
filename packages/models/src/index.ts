import { and, eq } from "drizzle-orm";
import { Elysia, t, type Static } from "elysia";
import { IdentityError } from "@mothership/identity";
import { guardedUpstream, PublicationError, publicationRoutes, uuid, type PublicationDependencies, type ResourceAccess, type ResourceScope } from "@mothership/publications";
import { modelGrant } from "../db/schema";

// The OpenAI-compatible endpoint must not expose LiteLLM routing or credential override fields.
const completionFields = new Set([
  "messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options",
  "max_tokens", "max_completion_tokens", "temperature", "top_p", "frequency_penalty",
  "presence_penalty", "stop", "n", "response_format", "reasoning_effort", "seed", "logprobs",
  "top_logprobs", "logit_bias",
]);
const alias = t.String({ minLength: 1, maxLength: 150, pattern: "^[A-Za-z0-9_.:/-]+$" });
const schema = t.Object({ alias, contextWindow: t.Integer({ minimum: 1024, maximum: 2_000_000 }) });
export type ModelDefinition = Static<typeof schema>;
const organizationParams = t.Object({ organizationId: uuid });
const route = "/api/organizations/:organizationId/models";

export type ModelGateway = { baseURL: URL; key: string; aliases: ReadonlySet<string> };

/** Publishes models from the platform-approved LiteLLM catalog and checks grants on every call. */
export function createModelsModule(deps: PublicationDependencies & { access: ResourceAccess; gateway: ModelGateway | null }) {
  const { db, identity, gateway, access } = deps;
  const granted = async (organizationId: string, alias: string) =>
    !!gateway?.aliases.has(alias) && !!(await db.select({ id: modelGrant.id }).from(modelGrant)
      .where(and(eq(modelGrant.organizationId, organizationId), eq(modelGrant.alias, alias))))[0];
  const { plugin, store } = publicationRoutes({
    ...deps, kind: "model", path: route, schema,
    async prepare(input, { organizationId }) {
      if (!(await granted(organizationId, input.alias))) throw new PublicationError(422, "Model is not assigned to this organization");
      return input;
    },
  });
  const visible = async (scope: ResourceScope, id: string) => {
    const item = await store.visible(scope, id);
    return item && await granted(scope.organizationId, item.version.definition.alias) ? item : null;
  };
  const current = async (scope: ResourceScope) => {
    const items = await store.current(scope);
    const enabled = await db.select({ alias: modelGrant.alias }).from(modelGrant).where(eq(modelGrant.organizationId, scope.organizationId));
    const allowed = new Set(enabled.map(({ alias }) => alias).filter((alias) => gateway?.aliases.has(alias)));
    return items.filter(({ version }) => allowed.has(version.definition.alias));
  };
  const admin = async (request: Request, orgId: string, platform = false) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new PublicationError(401, "Sign in required");
    if (platform && !actor.platformAdmin) throw new PublicationError(403, "Platform administrator required");
    if (!(await identity.requireOrg(actor, orgId, true)).active) throw new IdentityError(409, "Organization is suspended");
    return actor;
  };
  return {
    plugin: plugin
      .get(route + "/catalog", async ({ request, params: { organizationId } }) => {
        const actor = await admin(request, organizationId);
        const assigned = await db.select().from(modelGrant).where(eq(modelGrant.organizationId, organizationId));
        return { configured: !!gateway, assigned: assigned.map((item) => ({ ...item, enabled: !!gateway?.aliases.has(item.alias) })),
          choices: actor.platformAdmin ? [...(gateway?.aliases ?? [])] : [] };
      }, { params: organizationParams })
      .post(route + "/catalog", async ({ request, params: { organizationId }, body }) => {
        await admin(request, organizationId, true);
        if (!gateway?.aliases.has(body.alias)) throw new PublicationError(422, "Model alias is not in the gateway allowlist");
        const [row] = await db.insert(modelGrant).values({ organizationId, alias: body.alias }).onConflictDoNothing().returning();
        if (!row) throw new PublicationError(409, "Model already assigned");
        return row;
      }, { params: organizationParams, body: t.Object({ alias }) })
      .delete(route + "/catalog/:id", async ({ request, params: { organizationId, id }, status }) => {
        await admin(request, organizationId, true);
        const [row] = await db.delete(modelGrant).where(and(eq(modelGrant.id, id), eq(modelGrant.organizationId, organizationId))).returning();
        if (!row) throw new PublicationError(404, "Model grant not found");
        return status(204, null);
      }, { params: t.Object({ organizationId: uuid, id: uuid }) })
      .post("/api/runtime/models/:id/chat/completions", async ({ request, params: { id } }) => {
        const scope = await access(request);
        const item = scope && await visible(scope, id);
        if (!item || !gateway) return Response.json({ error: "Model not available" }, { status: 403 });
        let body;
        try {
          body = await request.json();
        } catch {
          return Response.json({ error: "Invalid model request" }, { status: 400 });
        }
        if (!body || typeof body !== "object" || !Array.isArray(body.messages) || body.model !== item.resource.key)
          return Response.json({ error: "Invalid model request" }, { status: 400 });
        // The member controls completion parameters, but the upstream alias and caller identity are assigned here.
        const input = Object.fromEntries(Object.entries(body).filter(([name]) => completionFields.has(name)));
        return guardedUpstream(request, async () => {
          const currentScope = await access(request);
          return !!currentScope && !!(await visible(currentScope, id));
        }, async (signal) => {
          const result = await fetch(new URL("chat/completions", gateway.baseURL), {
            method: "POST", signal, redirect: "error",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${gateway.key}` },
            body: JSON.stringify({ ...input, model: item.version.definition.alias, user: scope.memberId }),
          });
          if (result.ok) return result;
          await result.body?.cancel();
          return Response.json({ error: "Gateway rejected the completion request" }, { status: result.status });
        }, ["content-type"]);
      }, { params: t.Object({ id: uuid }), parse: "none" }),
    current, visible,
    async published(organizationId: string, id: string) {
      const item = await store.published(organizationId, id);
      return item && await granted(organizationId, item.version.definition.alias) ? item : null;
    },
  };
}
