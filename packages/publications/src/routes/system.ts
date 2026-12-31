import { Elysia, t, type Static, type TSchema } from "elysia";
import { can } from "@mothership/authorization";
import { IdentityError, type Actor } from "@mothership/identity";
import { systemResourceKeyPattern, type SystemResourceEntry, type SystemResourceKind, type SystemVersion } from "../../contracts";
import { createSystemPublicationService } from "../services/system";
import { PublicationError, type PublicationDependencies } from "../types";

/** Shared resource identifier schema for HTTP routes. */
export const uuid = t.String({ format: "uuid" });

const params = t.Object({ id: uuid });
const versionParams = t.Object({ id: uuid, versionId: uuid });
const name = t.String({ minLength: 1, maxLength: 120 });
const key = t.String({ pattern: systemResourceKeyPattern });
const revision = t.Integer({ minimum: 1 });
const organizationIds = t.Nullable(t.Array(uuid, { maxItems: 10_000 }));
const userIds = t.Optional(t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10_000 }));
const revisionBody = t.Object({ revision });

/** Optional projections keep private stored fields out of administration responses. */
export type SystemPublicationPresentation<Draft, Definition> = {
  presentDraft?: (draft: Draft) => unknown;
  presentVersion?: (definition: Definition) => unknown;
};

type PublicationStore<Draft, Definition> = ReturnType<typeof createSystemPublicationService<Draft, Definition>>;

/** Exposes the shared administration protocol for one platform resource kind. */
export function createSystemPublicationRoutes<Schema extends TSchema, Definition = Static<Schema>>(options:
  Pick<PublicationDependencies, "identity"> & SystemPublicationPresentation<Static<Schema>, Definition> & {
    kind: SystemResourceKind; path: string; schema: Schema;
    draftWrites?: boolean;
    /** Review-owned resources only expose grant, availability and version lifecycle writes. */
    reviewedOnly?: boolean;
    /** A request-scoped store may bind domain filters to every read and write. */
    store: PublicationStore<Static<Schema>, Definition> | ((request: Request) => PublicationStore<Static<Schema>, Definition>);
  }) {
  const { identity, kind, path, schema, store, presentDraft, presentVersion } = options;
  const storeFor = (request: Request) => typeof store === "function" ? store(request) : store;
  const actor = async (request: Request) => {
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required", "SIGN_IN_REQUIRED");
    return current;
  };
  const showVersion = (version: SystemVersion<Definition, Date>) => presentVersion ? { ...version, definition: presentVersion(version.definition) } : version;
  const show = (entry: SystemResourceEntry<Static<Schema>, Definition, Date>) => ({ ...entry,
    draft: entry.draft && presentDraft ? { ...entry.draft, definition: presentDraft(entry.draft.definition) } : entry.draft,
    versions: entry.versions.map(showVersion),
  });
  // A grant-only operator can change the ACL without receiving stored drafts or immutable definitions.
  const mutate = async <T extends { id: string }>(request: Request, write: (current: Actor) => Promise<T>, present: (value: T) => unknown) => {
    const current = await actor(request);
    const result = await write(current);
    if (can(current, kind + ".read")) return present(result);
    return { id: result.id, ...("revision" in result && { revision: result.revision }) };
  };
  const get = async (request: Request, id: string) => {
    const entry = await storeFor(request).get(await actor(request), id);
    if (!entry) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
    return entry;
  };
  const plugin = new Elysia({ name: `mothership.system-publication.${kind}` })
    .onError(({ error, status, code }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      if (options.reviewedOnly && code === "UNKNOWN") return status(503, { error: "Publication service unavailable", code: "PUBLICATION_UNAVAILABLE" });
    });
  if (!options.reviewedOnly && options.draftWrites !== false) plugin
    .post(path, async ({ request, body }) => mutate(request, current => storeFor(request).create(current,
      body as { key: string; name: string; definition: Static<Schema> }), show), { body: t.Object({ key, name, definition: schema }) })
    .put(path + "/:id/draft", async ({ request, params: { id }, body }) => mutate(request, current => storeFor(request).saveDraft(current, id,
      body as { name: string; definition: Static<Schema>; revision: number }), show), { params, body: t.Object({ name, definition: schema, revision }) });
  plugin
    .get(path, async ({ request }) => (await storeFor(request).list(await actor(request))).map(show))
    .get(path + "/:id", async ({ request, params: { id } }) => show(await get(request, id)), { params });
  if (!options.reviewedOnly) plugin
    .delete(path + "/:id", async ({ request, params: { id }, body }) => storeFor(request).remove(await actor(request), id, body.revision), { params, body: revisionBody })
    .delete(path + "/:id/draft", async ({ request, params: { id }, body }) => storeFor(request).removeDraft(await actor(request), id, body.revision), { params, body: revisionBody })
    .post(path + "/:id/publish", async ({ request, params: { id }, body }) => mutate(request, current => storeFor(request).publishDraft(current, id, body.revision, body.notes), showVersion),
      { params, body: t.Object({ revision, notes: t.Optional(t.String({ maxLength: 2000 })) }) })
    .post(path + "/:id/versions/:versionId/copy-draft", async ({ request, params: { id, versionId }, body }) =>
      mutate(request, current => storeFor(request).copyVersionToDraft(current, id, versionId, body.revision), show), { params: versionParams, body: revisionBody });
  if (kind === "plugin") plugin.patch(path + "/:id/force-install", async ({ request, params: { id }, body }) =>
    mutate(request, current => storeFor(request).setForceInstall(current, id, body.forceInstall, body.revision), show),
  { params, body: t.Object({ forceInstall: t.Boolean(), revision }, { additionalProperties: false }) });
  if (kind === "agent" || kind === "plugin") plugin
    .post(path + "/:id/grant-check", async ({ request, params: { id }, body }) =>
      storeFor(request).grantCheck(await actor(request), id, body),
    { params, body: t.Object({ revision, organizationIds: t.Optional(organizationIds), userIds, restoredVersionId: t.Optional(uuid) }) });
  return plugin
    .patch(path + "/:id/organizations", async ({ request, params: { id }, body }) =>
      mutate(request, current => storeFor(request).setOrganizations(current, id, body.organizationIds, body.revision, body.userIds), show),
    { params, body: t.Object({ organizationIds, userIds, revision }) })
    .patch(path + "/:id/enabled", async ({ request, params: { id }, body }) => mutate(request, current => storeFor(request).setEnabled(current, id, body.enabled, body.revision), show),
      { params, body: t.Object({ enabled: t.Boolean(), revision }) })
    .get(path + "/:id/versions", async ({ request, params: { id } }) => (await get(request, id)).versions.map(showVersion), { params })
    .get(path + "/:id/history", async ({ request, params: { id } }) => storeFor(request).history(await actor(request), id), { params })
    .delete(path + "/:id/versions/:versionId", async ({ request, params: { id, versionId }, body }) =>
      mutate(request, current => storeFor(request).withdraw(current, id, versionId, body.revision), showVersion), { params: versionParams, body: revisionBody })
    .post(path + "/:id/versions/:versionId/restore", async ({ request, params: { id, versionId }, body }) =>
      mutate(request, current => storeFor(request).restore(current, id, versionId, body.revision), showVersion), { params: versionParams, body: revisionBody });
}
