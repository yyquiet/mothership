import { McpOperationError, mcpLimits } from "../errors";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { IdentityError, type Actor } from "@mothership/identity";
import { createSystemPublicationRoutes, PublicationError, requirePublicationPermission, uuid, type SystemPublicationDependencies } from "@mothership/publications";
import { systemResourceKeyPattern, type ResourceDependencyImpact, type ResourceImpactProposal, type ResourceReference, type SystemResourceEntry } from "@mothership/publications/contracts";
import { Elysia, t } from "elysia";
import { z } from "zod";
import { isManaged, mcpConfigInput, presentConnection, presentVersion, type McpDefinition, type McpDraft } from "../definition";
import type { createMcpService } from "../services/mcp";
import { readMcpJson } from "../adapters/json";
import type { createMcpRuntime } from "../services/runtime";

const path = "/api/mcp";
const params = t.Object({ id: uuid });
const versions = t.Object({ id: uuid, versionId: uuid });
const revision = t.Object({ revision: t.Integer({ minimum: 1 }) });
const name = z.string().trim().min(1).max(120);
const createInput = z.strictObject({ key: z.string().regex(new RegExp(systemResourceKeyPattern)), name, definition: mcpConfigInput });
const saveInput = z.strictObject({ name, definition: mcpConfigInput, revision: z.number().int().min(1) });
const impactInput = t.Object({
  revision: t.Integer({ minimum: 1 }), enabled: t.Optional(t.Boolean()), withdrawnVersionId: t.Optional(uuid),
  userIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10_000 })),
  organizationIds: t.Optional(t.Nullable(t.Array(uuid, { maxItems: 10_000 }))),
});
const presentDraft = (draft: McpDraft) => "connection" in draft ? presentConnection(draft.connection) : null;
const presentEntry = (entry: SystemResourceEntry<McpDraft, McpDefinition, Date>) => ({
  ...entry, draft: entry.draft && { ...entry.draft, definition: presentDraft(entry.draft.definition) },
  versions: entry.versions.map(version => ({ ...version, definition: presentVersion(version.definition) })),
});

type Identity = SystemPublicationDependencies["identity"];
export type McpDependencyImpact = (actor: Actor, kind: "mcp", versionIds: string[],
  proposed: ResourceImpactProposal) => Promise<ResourceDependencyImpact[]>;

export type McpDependencyReferences = (actor: Actor, versionIds: string[], connection?: PostgresJsDatabase) => Promise<ResourceReference[]>;

/** Assembles administration routes and suppresses validation echoes from write-only credential inputs. */
export function createMcpRoutes(identity: Identity, service: ReturnType<typeof createMcpService>,
  runtime: ReturnType<typeof createMcpRuntime>, dependencyImpact?: McpDependencyImpact, dependencyReferences?: McpDependencyReferences) {
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new McpOperationError(401, "SIGN_IN_REQUIRED");
    requirePublicationPermission(current, "mcp.read");
    return current;
  };
  const input = async <Schema extends typeof createInput | typeof saveInput>(request: Request, schema: Schema): Promise<z.infer<Schema>> => {
    if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      throw new McpOperationError(415, "MCP_JSON_REQUIRED");
    const value = await readMcpJson(request, mcpLimits.configBytes).catch(error => {
      if (error instanceof RangeError) throw new McpOperationError(413, "MCP_CONFIG_TOO_LARGE");
      throw new McpOperationError(400, "MCP_JSON_INVALID");
    });
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      if (parsed.error.issues.some(issue => issue.code === "custom" && issue.params?.code === "MCP_FIELD_LIMIT"))
        throw new McpOperationError(422, "MCP_FIELD_LIMIT");
      throw new McpOperationError(422, "MCP_CONFIG_INVALID");
    }
    return parsed.data as z.infer<Schema>;
  };

  const requireVersion = async (request: Request, id: string, versionId: string) => {
    const admin = await actor(request);
    const entry = await service.entry(admin, id);
    if (!entry.versions.some(version => version.id === versionId)) throw new McpOperationError(404, "MCP_VERSION_MISSING");
    return admin;
  };
  const shared = createSystemPublicationRoutes({ identity, kind: "mcp", path, store: service.store, draftWrites: false,
    schema: t.Unsafe<McpDraft>({}), presentDraft, presentVersion,
  });
  return new Elysia({ name: "mothership.mcp" })
    .onError(({ error, status, code, request }) => {
      const native = new URL(request.url).pathname.startsWith("/api/v1/runtime/mcp/");
      if (error instanceof PublicationError || error instanceof IdentityError) {
        const reason = (!native || error instanceof IdentityError) && "code" in error ? error.code : undefined;
        const params = !native && "params" in error ? error.params : undefined;
        return status(error.status, { error: error.message, ...(reason ? { code: reason } : {}), ...(params ? { params } : {}) });
      }
      if (code === "VALIDATION") return status(422, { error: "MCP request is invalid", ...(!native && { code: "MCP_REQUEST_INVALID" }) });
      return status(503, { error: "MCP operation unavailable", ...(!native && { code: "MCP_OPERATION_UNAVAILABLE" }) });
    })
    .post(path, async ({ request }) =>
      presentEntry(await service.store.create(await actor(request), await input(request, createInput))), { parse: "none" })
    .put(path + "/:id/draft", async ({ request, params: { id } }) =>
      presentEntry(await service.store.saveDraft(await actor(request), id, await input(request, saveInput))), { params, parse: "none" })
    .get(path + "/:id/test", async ({ request, params: { id } }) =>
      Response.json(await service.candidateStatus(await actor(request), id)), { params })
    .post(path + "/:id/test", async ({ request, params: { id }, body }) =>
      service.test(await actor(request), id, body.revision), { params, body: revision })
    .get(path + "/:id/versions/:versionId/credentials", async ({ request, params: { id, versionId } }) =>
      service.credentialStatus(await actor(request), id, versionId), { params: versions })
    .get(path + "/:id/versions/:versionId/diagnostic", async ({ request, params: { id, versionId } }) =>
      Response.json(await service.diagnosticStatus(await actor(request), id, versionId)), { params: versions })
    .post(path + "/:id/versions/:versionId/diagnostic", async ({ request, params: { id, versionId } }) =>
      service.diagnose(await actor(request), id, versionId), { params: versions })
    .get(path + "/runtime-summary", async ({ request }) => (await service.currentDiagnostics(await actor(request)))
      .map(row => ({ ...row, sessions: runtime.sessionCount(row.versionId) })))
    .get(path + "/:id/references", async ({ request, params: { id }, query: { versionId } }) => {
      const admin = await actor(request);
      const entry = await service.entry(admin, id);
      const ids = entry.versions.map(version => version.id);
      if (versionId && !ids.includes(versionId)) throw new McpOperationError(404, "MCP_VERSION_MISSING");
      return await dependencyReferences?.(admin, versionId ? [versionId] : ids) ?? [];
    }, { params, query: t.Object({ versionId: t.Optional(uuid) }) })
    .get(path + "/:id/versions/:versionId/sessions", async ({ request, params: { id, versionId } }) => {
      await requireVersion(request, id, versionId);
      return { sessions: runtime.sessionCount(versionId) };
    }, { params: versions })
    .delete(path + "/:id/versions/:versionId/sessions", async ({ request, params: { id, versionId } }) => {
      requirePublicationPermission(await requireVersion(request, id, versionId), "mcp.enable");
      return runtime.stopSessions(versionId);
    }, { params: versions })
    .post(path + "/:id/impact", async ({ request, params: { id }, body }) => {
      const current = await actor(request);
      const entry = await service.entry(current, id);
      const { revision: observed, ...proposal } = body;
      if (observed !== entry.revision) throw new McpOperationError(409, "MCP_REVISION_CHANGED");
      if (proposal.withdrawnVersionId && !entry.versions.some(version => version.id === proposal.withdrawnVersionId))
        throw new McpOperationError(404, "MCP_VERSION_MISSING");
      const candidates = entry.versions.filter(version => !version.withdrawnAt && isManaged(version.definition));
      return await dependencyImpact?.(current, "mcp", candidates.map(version => version.id), proposal) ?? [];
    }, { params, body: impactInput })
    .all("/api/v1/runtime/mcp/:id", ({ request, params: { id } }) => runtime.request(request, id), { params, parse: "none" })
    .use(shared);
}
