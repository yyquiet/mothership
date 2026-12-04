import { Elysia, t, type Static, type TSchema } from "elysia";
import { IdentityError } from "@mothership/identity";
import { systemResourceKeyPattern, type SystemResourceEntry, type SystemResourceKind, type SystemVersion } from "../../contracts";
import { createSystemPublicationService } from "../services/system";
import { PublicationError, type PublicationDependencies } from "../types";
import { uuid } from "./publications";

const params = t.Object({ id: uuid });
const versionParams = t.Object({ id: uuid, versionId: uuid });
const name = t.String({ minLength: 1, maxLength: 120 });
const key = t.String({ pattern: systemResourceKeyPattern });
const revision = t.Integer({ minimum: 1 });
const revisionBody = t.Object({ revision });

/** Optional projections keep private stored fields out of administration responses. */
export type SystemPublicationPresentation<Draft, Definition> = {
  presentDraft?: (draft: Draft) => unknown;
  presentVersion?: (definition: Definition) => unknown;
};

/** Exposes the shared administration protocol for one platform resource kind. */
export function createSystemPublicationRoutes<Schema extends TSchema, Definition = Static<Schema>>(options:
  Pick<PublicationDependencies, "identity"> & SystemPublicationPresentation<Static<Schema>, Definition> & {
    kind: SystemResourceKind; path: string; schema: Schema;
    draftWrites?: boolean;
    /** Review-owned resources only expose grant, availability and version lifecycle writes. */
    reviewedOnly?: boolean;
    store: ReturnType<typeof createSystemPublicationService<Static<Schema>, Definition>>;
  }) {
  const { identity, kind, path, schema, store, presentDraft, presentVersion } = options;
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required");
    return current;
  };
  const showVersion = (version: SystemVersion<Definition, Date>) => presentVersion ? { ...version, definition: presentVersion(version.definition) } : version;
  const show = (entry: SystemResourceEntry<Static<Schema>, Definition, Date>) => ({ ...entry,
    draft: entry.draft && presentDraft ? { ...entry.draft, definition: presentDraft(entry.draft.definition) } : entry.draft,
    versions: entry.versions.map(showVersion),
  });
  const get = async (request: Request, id: string) => {
    const entry = await store.get(await actor(request), id);
    if (!entry) throw new PublicationError(404, "Resource not found");
    return entry;
  };
  const plugin = new Elysia({ name: `mothership.system-publication.${kind}` })
    .onError(({ error, status, code }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message, ...(error instanceof IdentityError && error.code ? { code: error.code } : {}) });
      if (options.reviewedOnly && code === "UNKNOWN") return status(503, { error: "Publication service unavailable" });
    });
  if (!options.reviewedOnly && options.draftWrites !== false) plugin
    .post(path, async ({ request, body }) => show(await store.create(await actor(request),
      body as { key: string; name: string; definition: Static<Schema> })), { body: t.Object({ key, name, definition: schema }) })
    .put(path + "/:id/draft", async ({ request, params: { id }, body }) => show(await store.saveDraft(await actor(request), id,
      body as { name: string; definition: Static<Schema>; revision: number })), { params, body: t.Object({ name, definition: schema, revision }) });
  plugin
    .get(path, async ({ request }) => (await store.list(await actor(request))).map(show))
    .get(path + "/:id", async ({ request, params: { id } }) => show(await get(request, id)), { params });
  if (!options.reviewedOnly) plugin
    .delete(path + "/:id", async ({ request, params: { id }, body }) => store.remove(await actor(request), id, body.revision), { params, body: revisionBody })
    .delete(path + "/:id/draft", async ({ request, params: { id }, body }) => store.removeDraft(await actor(request), id, body.revision), { params, body: revisionBody })
    .post(path + "/:id/publish", async ({ request, params: { id }, body }) => showVersion(await store.publishDraft(await actor(request), id, body.revision, body.notes)),
      { params, body: t.Object({ revision, notes: t.Optional(t.String({ maxLength: 2000 })) }) })
    .post(path + "/:id/versions/:versionId/copy-draft", async ({ request, params: { id, versionId }, body }) =>
      show(await store.copyVersionToDraft(await actor(request), id, versionId, body.revision)), { params: versionParams, body: revisionBody });
  return plugin
    .patch(path + "/:id/organizations", async ({ request, params: { id }, body }) =>
      show(await store.setOrganizations(await actor(request), id, body.organizationIds, body.revision)),
    { params, body: t.Object({ organizationIds: t.Nullable(t.Array(uuid, { maxItems: 10000 })), revision }) })
    .patch(path + "/:id/enabled", async ({ request, params: { id }, body }) => show(await store.setEnabled(await actor(request), id, body.enabled, body.revision)),
      { params, body: t.Object({ enabled: t.Boolean(), revision }) })
    .get(path + "/:id/versions", async ({ request, params: { id } }) => (await get(request, id)).versions.map(showVersion), { params })
    .get(path + "/:id/history", async ({ request, params: { id } }) => store.history(await actor(request), id), { params })
    .delete(path + "/:id/versions/:versionId", async ({ request, params: { id, versionId }, body }) =>
      showVersion(await store.withdraw(await actor(request), id, versionId, body.revision)), { params: versionParams, body: revisionBody })
    .post(path + "/:id/versions/:versionId/restore", async ({ request, params: { id, versionId }, body }) =>
      showVersion(await store.restore(await actor(request), id, versionId, body.revision)), { params: versionParams, body: revisionBody });
}
