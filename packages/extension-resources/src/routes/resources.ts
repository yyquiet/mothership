import { createSystemPublicationRoutes, PublicationError, requirePublicationPermission, uuid } from "@mothership/publications";
import { Elysia, t } from "elysia";
import { z } from "zod";
import type { ResourceDefinition } from "../../contracts";
import { managementStore } from "../services/management";
import type { createResourceService } from "../services/resources";
import type { createResourceRuntime } from "../services/runtime";
import type { ExtensionResourceDependencies } from "../types";

const path = "/api/extension-resources";
const params = t.Object({ id: uuid });
const schema = t.Object({
  type: t.String({ minLength: 1, maxLength: 256 }),
  installationId: uuid,
  generation: t.String({ minLength: 1, maxLength: 256 }),
  values: t.Record(t.String(), t.String({ maxLength: 8192 }), { maxProperties: 16 }),
}, { additionalProperties: false });
const selection = z.object({
  type: z.string().regex(/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/),
  installationId: z.uuid().optional(),
  generation: z.string().min(1).max(256).optional(),
});

/** Reuses the platform publication lifecycle. The separate MCP transport never accepts a browser session. */
export function createResourceRoutes(deps: ExtensionResourceDependencies, resources: ReturnType<typeof createResourceService>,
  runtime: ReturnType<typeof createResourceRuntime>) {
  const { identity } = deps;
  function store(request: Request) {
    const query = new URL(request.url).searchParams;
    const keys = Object.keys(selection.shape);
    // The original collection is still used by the Agent editor. It also enforces page visibility.
    if (!keys.some(key => query.has(key))) return resources.store;
    const parsed = selection.safeParse(Object.fromEntries(query));
    if (!parsed.success || keys.some(key => query.getAll(key).length > 1)) throw new PublicationError(422, "资源类型参数无效", "EXTENSION_RESOURCE_QUERY_INVALID");
    return managementStore(deps, parsed.data);
  }
  async function admin(request: Request) {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new PublicationError(401, "Sign in required", "SIGN_IN_REQUIRED");
    requirePublicationPermission(actor, "extensionResource.read");
    return actor;
  }
  async function target(request: Request, id: string) {
    const actor = await admin(request);
    requirePublicationPermission(actor, "agent.read");
    const entry = await store(request).get(actor, id);
    if (!entry) throw new PublicationError(404, "找不到该类型的资源", "EXTENSION_RESOURCE_MISSING");
    return { actor, revision: entry.revision, versions: entry.versions.map(row => row.id) };
  }
  const publication = createSystemPublicationRoutes<typeof schema, ResourceDefinition>({
    identity, store, schema, path, kind: "extensionResource",
  });
  return new Elysia({ name: "mothership.extension-resources" }).use(publication)
    .onError(({ error, status }) => {
      if (error instanceof PublicationError) return status(error.status, { error: error.message, code: error.code });
    })
    .get("/api/extension-resource-types", async ({ request, set }) => {
      set.headers["Cache-Control"] = "private, no-store";
      return resources.types(await admin(request));
    })
    .get(path + "/:id/references", async ({ request, params }) => {
      const { actor, versions } = await target(request, params.id);
      if (!versions.length) return [];
      if (!deps.dependencyReferences) throw new PublicationError(503, "暂时无法读取引用", "EXTENSION_RESOURCE_REFERENCES_FAILED");
      return deps.dependencyReferences(actor, versions);
    }, { params })
    .post(path + "/:id/impact", async ({ request, params, body }) => {
      const { actor, revision, versions } = await target(request, params.id);
      const { revision: observed, ...proposal } = body;
      if (revision !== observed) throw new PublicationError(409, "资源已有变更，请刷新后重试", "PUBLICATION_STALE_REVISION");
      if (proposal.withdrawnVersionId && !versions.includes(proposal.withdrawnVersionId)) throw new PublicationError(404, "找不到此版本", "PUBLICATION_VERSION_MISSING");
      if (!versions.length) return [];
      if (!deps.dependencyImpact) throw new PublicationError(503, "暂时无法读取受影响的引用", "EXTENSION_RESOURCE_IMPACT_FAILED");
      return deps.dependencyImpact(actor, "extensionResource", versions, proposal);
    }, { params, body: t.Object({
      revision: t.Integer({ minimum: 1 }),
      userIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10_000 })),
      organizationIds: t.Optional(t.Nullable(t.Array(uuid, { maxItems: 10_000 }))),
      enabled: t.Optional(t.Boolean()),
      withdrawnVersionId: t.Optional(uuid),
    }) })
    .get("/api/v1/runtime/extension-resources/:id/files/:ticket", ({ request, params }) => runtime(request, params.id, params.ticket),
      { params: t.Object({ id: uuid, ticket: uuid }) })
    .all("/api/v1/runtime/extension-resources/:id", ({ request, params }) => runtime(request, params.id),
      { params: t.Object({ id: uuid }), parse: "none" });
}
