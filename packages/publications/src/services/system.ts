import { IdentityError, type Actor, type createIdentityModule } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { systemResourceKeyPattern, type OrganizationIds, type SystemPublicationEventDetails, type SystemPublicationOperation, type SystemResourceEntry,
  type SystemPublication, type SystemResourceKind, type SystemVersion } from "../../contracts";
import { createSystemPublicationRepository, readAuthorizedSystemVersions, systemPublicationTransaction } from "../repositories/system";
import { PublicationError, type PublicationDependencies, type ResourceScope } from "../types";

type Entry<Draft, Definition> = SystemResourceEntry<Draft, Definition, Date>;
type Version<Definition> = SystemVersion<Definition, Date>;
type PreparePublish<Draft, Definition> = (draft: Draft, context: SystemPublicationContext<Draft, Definition>) => Definition | Promise<Definition>;
const keyPattern = new RegExp(systemResourceKeyPattern);

/** Candidate and proposed policy as seen by domain hooks in the publication transaction. */
export type SystemPublicationContext<Draft, Definition = Draft> = {
  actor: Actor;
  resourceId: string;
  key: string;
  revision: number;
  organizationIds: OrganizationIds;
  entry: Entry<Draft, Definition> | null;
  versions: Version<Definition>[];
  connection: PostgresJsDatabase;
  operation?: "publish" | "organizations" | "enabled" | "restore" | "copyDraft" | "delete";
  versionId?: string;
};

/** Committed deletion metadata; runtime cleanup must use its own connection and may be retried. */
export type SystemPublicationAfterDeleteContext<Draft, Definition = Draft> = Omit<SystemPublicationContext<Draft, Definition>, "connection">;

/** Domain rules for storage and authorization; incompatible published definitions require a conversion. */
export type SystemPublicationHooks<Draft, Definition = Draft> = {
  prepareDraft?: (draft: Draft, context: SystemPublicationContext<Draft, Definition>) => Draft | Promise<Draft>;
  copyVersionToDraft?: (context: SystemPublicationContext<Draft, Definition>, source: Version<Definition>) => Draft | Promise<Draft>;
  validateOrganizations?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void>;
  /** Validates and cleans the candidate on legacy draft deletion, before any full resource cleanup. */
  validateDelete?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void>;
  /** Removes domain-owned stored data atomically with the resource tombstone. */
  deleteResource?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void>;
  /** Cleans runtime state after commit, including on repeated deletion requests. */
  afterDelete?: (context: SystemPublicationAfterDeleteContext<Draft, Definition>) => void | Promise<void>;
} & ([Draft] extends [Definition]
  ? { preparePublish?: PreparePublish<Draft, Definition> }
  : { preparePublish: PreparePublish<Draft, Definition> });

/** Uses the identity directory when available to validate grants in one read. */
export type SystemPublicationDependencies = Omit<PublicationDependencies, "identity"> & {
  identity: PublicationDependencies["identity"] & Partial<Pick<ReturnType<typeof createIdentityModule>, "directory">>;
};

/** Checks access for a platform resource administration operation. */
export function requireSystemPublicationAdmin(actor: Actor) {
  if (!actor.platformAdmin) throw new PublicationError(403, "Platform administrator required");
}

function validName(value: string) {
  const name = value.trim();
  if (!name || Array.from(name).length > 120) throw new PublicationError(422, "A name between 1 and 120 characters is required");
  return name;
}

/** Owns platform publication policy and binds changes to an observed resource revision. */
export function createSystemPublicationService<Draft, Definition = Draft>({ db, identity, kind, ...hooks }:
  SystemPublicationDependencies & { kind: SystemResourceKind } & SystemPublicationHooks<Draft, Definition>) {
  const repository = (connection = db) => createSystemPublicationRepository<Draft, Definition>(connection, kind);
  type Repository = ReturnType<typeof repository>;
  const write = <Output>(actor: Actor, run: (store: Repository, connection: PostgresJsDatabase) => Promise<Output>) => {
    requireSystemPublicationAdmin(actor);
    return systemPublicationTransaction(db, (connection) => run(repository(connection), connection));
  };
  const find = async (store: Repository, id: string, revision?: number) => {
    const [entry] = await store.entries(id);
    if (!entry) throw new PublicationError(404, "Resource not found");
    if (revision !== undefined && revision !== entry.revision) throw new PublicationError(409, "Resource revision changed; reload and retry");
    return entry;
  };
  const record = (store: Repository, actor: Actor, resourceId: string, operation: SystemPublicationOperation, versionId?: string,
    details: Omit<SystemPublicationEventDetails, "actorEmail"> = {}) =>
    store.event({ userId: actor.userId, resourceId, operation, versionId, details: { ...details, actorEmail: actor.email } });
  const activeVersions = (entry: Entry<Draft, Definition>) => entry.versions.filter(({ withdrawnAt }) => withdrawnAt === null);
  const context = (actor: Actor, connection: PostgresJsDatabase, entry: Entry<Draft, Definition>, revision = entry.draft?.revision ?? entry.revision,
    organizationIds = entry.organizationIds, versions = activeVersions(entry)): SystemPublicationContext<Draft, Definition> => ({
    actor, connection, resourceId: entry.id, key: entry.key, revision, entry, organizationIds, versions,
  });
  const findRemoval = async (store: Repository, id: string, revision: number) => {
    const state = await store.deletionState(id);
    const [entry] = state ? await store.entries(id, true) : [];
    if (!state || !entry) throw new PublicationError(404, "Resource not found");
    if (!state.deletedAt && revision !== entry.revision) throw new PublicationError(409, "Resource revision changed; reload and retry");
    return { entry, deleted: state.deletedAt !== null };
  };
  const removalContext = (actor: Actor, connection: PostgresJsDatabase, entry: Entry<Draft, Definition>) => ({
    ...context(actor, connection, entry, entry.revision, entry.organizationIds, entry.versions), operation: "delete" as const,
  });
  const deleteEntry = async (store: Repository, latest: SystemPublicationContext<Draft, Definition>, operation: "delete" | "deleteDraft") => {
    await hooks.deleteResource?.(latest);
    await store.update(latest.resourceId, latest.revision, { deletedAt: new Date(), enabled: false, draft: null, organizationIds: [], currentVersionId: null });
    await record(store, latest.actor, latest.resourceId, operation);
    return latest;
  };
  const finishDelete = async (committed: SystemPublicationContext<Draft, Definition> | null) => {
    if (!committed) return;
    const { connection: _connection, ...afterDelete } = committed;
    try { await hooks.afterDelete?.(afterDelete); }
    catch {
      // The tombstone is already committed; callers can retry runtime cleanup using the old revision.
      throw new PublicationError(503, "Resource deleted; runtime cleanup failed; retry deletion");
    }
  };
  const authorized = async <Output>(scope: ResourceScope, run: () => Promise<Output[]>): Promise<Output[]> =>
    await identity.activeMember(scope.organizationId, scope.memberId) ? run() : [];
  const changeWithdrawal = async (actor: Actor, id: string, versionId: string, revision: number, withdraw: boolean) =>
    write(actor, async (store, connection) => {
      const entry = await find(store, id, revision);
      const version = entry.versions.find((item) => item.id === versionId);
      if (!version) throw new PublicationError(404, "Version not found");
      if (withdraw === (version.withdrawnAt !== null)) return version;
      const changed = { ...version, withdrawnAt: withdraw ? new Date() : null };
      if (!withdraw) await hooks.validateOrganizations?.({ ...context(actor, connection, entry, undefined, undefined, [...activeVersions(entry), changed]),
        operation: "restore", versionId });
      await store.setWithdrawn(versionId, changed.withdrawnAt);
      await store.update(id, entry.revision, {});
      await record(store, actor, id, withdraw ? "withdraw" : "restore", versionId, { versionNumber: version.number });
      return changed;
    });
  return {
    async list(actor: Actor, connection?: PostgresJsDatabase) {
      requireSystemPublicationAdmin(actor);
      return repository(connection).entries();
    },
    async get(actor: Actor, id: string, connection?: PostgresJsDatabase) {
      requireSystemPublicationAdmin(actor);
      return (await repository(connection).entries(id))[0] ?? null;
    },
    async create(actor: Actor, input: { key: string; name: string; definition: Draft }) {
      return write(actor, async (store, connection) => {
        const name = validName(input.name), { key } = input;
        if (!keyPattern.test(key)) throw new PublicationError(422, "Invalid resource key");
        if (await store.keyExists(key)) throw new PublicationError(409, "Resource key already exists");
        const id = crypto.randomUUID(), revision = 1, organizationIds: string[] = [];
        const definition = hooks.prepareDraft ? await hooks.prepareDraft(input.definition,
          { actor, connection, resourceId: id, key, revision, entry: null, organizationIds, versions: [] }) : input.definition;
        await store.add({ id, key, name, enabled: true, organizationIds, revision, draft: { name, definition, revision } });
        await record(store, actor, id, "create");
        return find(store, id);
      });
    },
    async saveDraft(actor: Actor, id: string, input: { name: string; definition: Draft; revision: number }) {
      return write(actor, async (store, connection) => {
        const entry = await find(store, id, input.revision);
        const name = validName(input.name), revision = entry.revision + 1;
        const definition = hooks.prepareDraft ? await hooks.prepareDraft(input.definition, context(actor, connection, entry, revision)) : input.definition;
        await store.update(id, entry.revision, { draft: { name, definition, revision }, ...(entry.currentVersionId ? {} : { name }) });
        await record(store, actor, id, "saveDraft");
        return find(store, id);
      });
    },
    async publishDraft(actor: Actor, id: string, revision: number, notes?: string) {
      if (notes !== undefined && (typeof notes !== "string" || Array.from(notes).length > 2000)) {
        throw new PublicationError(422, "Publication notes must contain at most 2000 characters");
      }
      return write(actor, async (store, connection) => {
        const entry = await find(store, id, revision);
        const draft = entry.draft;
        if (!draft) throw new PublicationError(409, "No draft to publish");
        const latest = context(actor, connection, entry);
        const definition = hooks.preparePublish ? await hooks.preparePublish(draft.definition, latest) : draft.definition as unknown as Definition;
        const version: Version<Definition> = { id: crypto.randomUUID(), resourceId: id, number: (entry.versions[0]?.number ?? 0) + 1,
          name: draft.name, definition, notes: notes ?? null, publishedAt: new Date(), withdrawnAt: null };
        await hooks.validateOrganizations?.({ ...latest, operation: "publish", versions: [version, ...latest.versions] });
        await store.addVersion(version);
        await store.update(id, entry.revision, { name: draft.name, currentVersionId: version.id, draft: null });
        await record(store, actor, id, "publish", version.id, { versionNumber: version.number });
        return version;
      });
    },
    async setOrganizations(actor: Actor, id: string, ids: OrganizationIds, revision: number) {
      requireSystemPublicationAdmin(actor);
      const organizationIds = ids === null ? null : [...new Set(ids)].sort();
      if (organizationIds?.length) {
        const invalid = () => new PublicationError(422, "Select a valid organization");
        if (identity.directory) {
          const known = new Set((await identity.directory.organizations(actor)).map(({ id }) => id));
          if (organizationIds.some((organizationId) => !known.has(organizationId))) throw invalid();
        } else {
          try {
            await Promise.all(organizationIds.map((organizationId) => identity.requireOrg(actor, organizationId, true)));
          } catch (error) {
            if (error instanceof IdentityError && error.status === 404) throw invalid();
            throw error;
          }
        }
      }
      return write(actor, async (store, connection) => {
        const entry = await find(store, id, revision);
        await hooks.validateOrganizations?.({ ...context(actor, connection, entry, undefined, organizationIds), operation: "organizations" });
        await store.update(id, entry.revision, { organizationIds });
        await record(store, actor, id, "organizations", undefined, { organizationIds });
        return find(store, id);
      });
    },
    async setEnabled(actor: Actor, id: string, enabled: boolean, revision: number) {
      return write(actor, async (store, connection) => {
        const entry = await find(store, id, revision);
        if (entry.enabled === enabled) return entry;
        if (enabled) await hooks.validateOrganizations?.({ ...context(actor, connection, entry), operation: "enabled" });
        await store.update(id, entry.revision, { enabled });
        await record(store, actor, id, "enabled", undefined, { enabled });
        return find(store, id);
      });
    },
    /** Reserves an external edit attempt; network I/O must happen after this transaction has committed. */
    async recordExternalChange(actor: Actor, id: string, revision: number) {
      return write(actor, async (store) => {
        const entry = await find(store, id, revision);
        await store.update(id, entry.revision, {});
        await record(store, actor, id, "sourceUpdate");
        return find(store, id);
      });
    },
    withdraw: (actor: Actor, id: string, versionId: string, revision: number) => changeWithdrawal(actor, id, versionId, revision, true),
    restore: (actor: Actor, id: string, versionId: string, revision: number) => changeWithdrawal(actor, id, versionId, revision, false),
    async copyVersionToDraft(actor: Actor, id: string, versionId: string, revision: number) {
      return write(actor, async (store, connection) => {
        const entry = await find(store, id, revision);
        const source = entry.versions.find((item) => item.id === versionId);
        if (!source) throw new PublicationError(404, "Version not found");
        if (source.withdrawnAt) throw new PublicationError(409, "A withdrawn version cannot be copied");
        if (!hooks.copyVersionToDraft) throw new PublicationError(409, "This resource does not support converting a version to a draft");
        const nextRevision = entry.revision + 1;
        const latest = { ...context(actor, connection, entry, nextRevision), operation: "copyDraft" as const };
        const converted = await hooks.copyVersionToDraft(latest, source);
        const definition = hooks.prepareDraft ? await hooks.prepareDraft(converted, latest) : converted;
        await store.update(id, entry.revision, { draft: { name: source.name, definition, revision: nextRevision } });
        await record(store, actor, id, "copyDraft", source.id, { versionNumber: source.number, draftRevision: nextRevision });
        return find(store, id);
      });
    },
    async removeDraft(actor: Actor, id: string, revision: number) {
      const committed = await write(actor, async (store, connection) => {
        const { entry, deleted } = await findRemoval(store, id, revision);
        if (deleted) {
          if (entry.versions.length) throw new PublicationError(404, "Resource not found");
          return removalContext(actor, connection, entry);
        }
        if (!entry.draft) throw new PublicationError(409, "There is no draft to discard");
        await hooks.validateDelete?.(context(actor, connection, entry));
        // The legacy endpoint also deletes never-published resources, so it must perform full cleanup.
        if (!entry.versions.length) return deleteEntry(store, removalContext(actor, connection, entry), "deleteDraft");
        await store.update(id, entry.revision, { draft: null });
        await record(store, actor, id, "deleteDraft");
        return null;
      });
      await finishDelete(committed);
      return { id };
    },
    /** Irrevocably removes live access while retaining immutable versions and audit references. */
    async remove(actor: Actor, id: string, revision: number) {
      const committed = await write(actor, async (store, connection) => {
        const { entry, deleted } = await findRemoval(store, id, revision);
        const latest = removalContext(actor, connection, entry);
        return deleted ? latest : deleteEntry(store, latest, "delete");
      });
      await finishDelete(committed);
      return { id };
    },
    /** Trusted server-only immutable publication snapshot, including disabled/withdrawn resources. Caller authorizes access. */
    async publicationSnapshot(id: string, connection?: PostgresJsDatabase) {
      const entry = (await repository(connection).entries(id))[0];
      return entry?.versions.find(version => version.id === entry.currentVersionId) ?? null;
    },
    /** Trusted server-only definitions that still retain domain-owned artifacts, including withdrawn versions. */
    async storedDefinitions(connection?: PostgresJsDatabase): Promise<(Draft | Definition)[]> {
      return (await repository(connection).entries()).flatMap((entry) => [
        ...(entry.draft ? [entry.draft.definition] : []), ...entry.versions.map(({ definition }) => definition),
      ]);
    },
    async history(actor: Actor, id: string) {
      requireSystemPublicationAdmin(actor);
      const events = await repository().history(id);
      if (!events) throw new PublicationError(404, "Resource not found");
      return events;
    },
    /** Looks up one enabled, unwithdrawn version for platform dependency checks. */
    async publishedVersion(versionId: string, connection?: PostgresJsDatabase) {
      return (await repository(connection).published({ versionId }))[0] ?? null;
    },
    /** Looks up the explicit current version; withdrawal does not choose an older version. */
    async currentVersion(resourceId: string, connection?: PostgresJsDatabase) {
      return (await repository(connection).published({ resourceId, current: true }))[0] ?? null;
    },
    publishedForResource: (resourceId: string, connection?: PostgresJsDatabase) => repository(connection).published({ resourceId }),
    async visible(scope: ResourceScope, versionId: string): Promise<SystemPublication<Definition, Date> | null> {
      return (await authorized(scope, () => repository().published({ organizationId: scope.organizationId, versionId })))[0] ?? null;
    },
    /** Confirms enabled, granted, unwithdrawn versions across system kinds without returning domain definitions. */
    async authorizedVersions(scope: ResourceScope, versionIds: readonly string[]) {
      return versionIds.length ? authorized(scope, () => readAuthorizedSystemVersions(db, scope.organizationId, versionIds)) : [];
    },
    /** Returns history only for enabled resources granted to the active member. Callers project withdrawn metadata. */
    visibleHistory: (scope: ResourceScope, resourceId: string) => authorized(scope, () => repository().published({ resourceId, organizationId: scope.organizationId, includeWithdrawn: true })),
    /** Internal binding check also covers withdrawn versions. */
    versionOwner: (versionId: string) => repository().versionOwner(versionId),
    current: (scope: ResourceScope) => authorized(scope, () => repository().published({ organizationId: scope.organizationId, current: true })),
    publishedTo: (scope: ResourceScope) => authorized(scope, () => repository().published({ organizationId: scope.organizationId })),
  };
}
