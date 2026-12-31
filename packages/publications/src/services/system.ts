import { can } from "@mothership/authorization";
import { grantScope, replaceGrants } from "@mothership/authorization/acl";
import { assertGrantOrganizations, assertGrantUsers, type Actor, type createIdentityModule } from "@mothership/identity";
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
  userIds?: string[];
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
  /** Check domain ownership on the same transaction and revision as any existing-resource mutation. */
  authorizeWrite?: (actor: Actor, entry: Entry<Draft, Definition>, connection: PostgresJsDatabase) => Promise<void>;
  prepareDraft?: (draft: Draft, context: SystemPublicationContext<Draft, Definition>) => Draft | Promise<Draft>;
  copyVersionToDraft?: (context: SystemPublicationContext<Draft, Definition>, source: Version<Definition>) => Draft | Promise<Draft>;
  /** Dependency gaps are advisory. Invalid versions and bindings still throw. */
  validateOrganizations?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void | string[]>;
  /** Creates review-owned and external bindings disabled until an explicit activation. */
  initiallyDisabled?: boolean;
  /** Validates and cleans the candidate on legacy draft deletion, before any full resource cleanup. */
  validateDelete?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void>;
  /** Removes domain-owned stored data atomically with the resource tombstone. */
  deleteResource?: (context: SystemPublicationContext<Draft, Definition>) => void | Promise<void>;
  /** Cleans runtime state after commit, including on repeated deletion requests. */
  afterDelete?: (context: SystemPublicationAfterDeleteContext<Draft, Definition>) => void | Promise<void>;
} & ([Draft] extends [Definition]
  ? { preparePublish?: PreparePublish<Draft, Definition> }
  : { preparePublish: PreparePublish<Draft, Definition> });

/** Sensitive mutations always revalidate the platform binding on the transaction connection. */
export type SystemPublicationDependencies = Omit<PublicationDependencies, "identity"> & {
  identity: PublicationDependencies["identity"] & Pick<ReturnType<typeof createIdentityModule>, "activePlatformPermission"> &
    Partial<Pick<ReturnType<typeof createIdentityModule>, "directory">>;
};

/** Checks access for a platform resource administration operation. */
export function requirePublicationPermission(actor: Actor, action: string) {
  if (!can(actor, action)) throw new PublicationError(403, "Permission denied", "PERMISSION_DENIED");
}

function validName(value: string) {
  const name = value.trim();
  if (!name || Array.from(name).length > 120) throw new PublicationError(422, "A name between 1 and 120 characters is required", "PUBLICATION_NAME_INVALID");
  return name;
}

/** Owns platform publication policy and binds changes to an observed resource revision. */
export function createSystemPublicationService<Draft, Definition = Draft>({ db, identity, kind, ...hooks }:
  SystemPublicationDependencies & { kind: SystemResourceKind } & SystemPublicationHooks<Draft, Definition>) {
  const repository = (connection = db, writer?: Actor) => ({
    ...createSystemPublicationRepository<Draft, Definition>(connection, kind),
    authorizeWrite: writer && hooks.authorizeWrite ? (entry: Entry<Draft, Definition>) => hooks.authorizeWrite!(writer, entry, connection) : undefined,
  });
  type Repository = ReturnType<typeof repository>;
  const write = <Output>(actor: Actor, action: "write" | "grant" | "publish" | "enable" | "forceInstall", run: (store: Repository, connection: PostgresJsDatabase) => Promise<Output>) => {
    const permission = kind + "." + action;
    requirePublicationPermission(actor, permission);
    return systemPublicationTransaction(db, async (connection) => {
      if (!await identity.activePlatformPermission(connection, actor.userId, permission))
        throw new PublicationError(403, "Permission denied", "PERMISSION_DENIED");
      return run(repository(connection, actor), connection);
    });
  };
  // Reviewed plugins stage the approved bytes in the same transaction as publication.
  const draftAction = kind === "plugin" ? "publish" : "write";
  const find = async (store: Repository, id: string, revision?: number) => {
    const [entry] = await store.entries(id);
    if (!entry) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
    await store.authorizeWrite?.(entry);
    if (revision !== undefined && revision !== entry.revision) throw new PublicationError(409, "Resource revision changed; reload and retry", "PUBLICATION_STALE_REVISION");
    return entry;
  };
  const record = (store: Repository, actor: Actor, resourceId: string, operation: SystemPublicationOperation, versionId?: string,
    details: Omit<SystemPublicationEventDetails, "actorEmail"> = {}) =>
    store.event({ userId: actor.userId, resourceId, operation, versionId, details: { ...details, actorEmail: actor.email } });
  const activeVersions = (entry: Entry<Draft, Definition>) => entry.versions.filter(({ withdrawnAt }) => withdrawnAt === null);
  const context = (actor: Actor, connection: PostgresJsDatabase, entry: Entry<Draft, Definition>, revision = entry.draft?.revision ?? entry.revision,
    organizationIds = entry.organizationIds, versions = activeVersions(entry)): SystemPublicationContext<Draft, Definition> => ({
    actor, connection, resourceId: entry.id, key: entry.key, revision, entry, organizationIds, userIds: entry.userIds ?? [], versions,
  });
  const findRemoval = async (store: Repository, id: string, revision: number) => {
    const state = await store.deletionState(id);
    const [entry] = state ? await store.entries(id, true) : [];
    if (!state || !entry) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
    await store.authorizeWrite?.(entry);
    if (!state.deletedAt && revision !== entry.revision) throw new PublicationError(409, "Resource revision changed; reload and retry", "PUBLICATION_STALE_REVISION");
    return { entry, deleted: state.deletedAt !== null };
  };
  const removalContext = (actor: Actor, connection: PostgresJsDatabase, entry: Entry<Draft, Definition>) => ({
    ...context(actor, connection, entry, entry.revision, entry.organizationIds, entry.versions), operation: "delete" as const,
  });
  const deleteEntry = async (store: Repository, latest: SystemPublicationContext<Draft, Definition>, operation: "delete" | "deleteDraft") => {
    await hooks.deleteResource?.(latest);
    await store.update(latest.resourceId, latest.revision, { deletedAt: new Date(), enabled: false, draft: null, currentVersionId: null });
    await replaceGrants(latest.connection, kind, latest.resourceId, grantScope());
    await record(store, latest.actor, latest.resourceId, operation);
    return latest;
  };
  const finishDelete = async (committed: SystemPublicationContext<Draft, Definition> | null) => {
    if (!committed) return;
    const { connection: _connection, ...afterDelete } = committed;
    try { await hooks.afterDelete?.(afterDelete); }
    catch {
      // The tombstone is already committed; callers can retry runtime cleanup using the old revision.
      throw new PublicationError(503, "Resource deleted; runtime cleanup failed; retry deletion", "PUBLICATION_CLEANUP_FAILED");
    }
  };
  async function reader(scope: ResourceScope) {
    const member = await identity.activeMember(scope.organizationId, scope.memberId);
    return member && can(member, kind + ".use") ? member : null;
  }
  const authorized = async <Output>(scope: ResourceScope,
    run: (userId: string, member: NonNullable<Awaited<ReturnType<typeof identity.activeMember>>>) => Promise<Output[]>): Promise<Output[]> => {
    const member = await reader(scope);
    return member ? run(member.userId, member) : [];
  };
  // 审计主体取自本次授权使用的成员，不能用成员 ID 代替账号，也不再查询一次身份。
  async function visibleWithActor(scope: ResourceScope, versionId: string) {
    const member = await reader(scope);
    if (!member) return null;
    const [row] = await repository().published({ userId: member.userId, member, organizationId: scope.organizationId, versionId });
    return row ? { row, userId: member.userId } : null;
  }
  const changeWithdrawal = async (actor: Actor, id: string, versionId: string, revision: number, withdraw: boolean) =>
    write(actor, "publish", async (store, connection) => {
      const entry = await find(store, id, revision);
      const version = entry.versions.find((item) => item.id === versionId);
      if (!version) throw new PublicationError(404, "Version not found", "PUBLICATION_VERSION_MISSING");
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
      requirePublicationPermission(actor, kind + ".read");
      return repository(connection).entries();
    },
    async get(actor: Actor, id: string, connection?: PostgresJsDatabase) {
      requirePublicationPermission(actor, kind + ".read");
      return (await repository(connection).entries(id))[0] ?? null;
    },
    async create(actor: Actor, input: { key: string; name: string; definition: Draft }) {
      return write(actor, draftAction, async (store, connection) => {
        const name = validName(input.name), { key } = input;
        if (!keyPattern.test(key)) throw new PublicationError(422, "Invalid resource key", "PUBLICATION_KEY_INVALID");
        if (await store.keyExists(key)) throw new PublicationError(409, "Resource key already exists", "PUBLICATION_KEY_TAKEN");
        const id = crypto.randomUUID(), revision = 1, organizationIds: string[] = [];
        const definition = hooks.prepareDraft ? await hooks.prepareDraft(input.definition,
          { actor, connection, resourceId: id, key, revision, entry: null, organizationIds, userIds: [], versions: [] }) : input.definition;
        await store.add({ id, key, name, enabled: !hooks.initiallyDisabled, revision, draft: { name, definition, revision } });
        await record(store, actor, id, "create");
        return find(store, id);
      });
    },
    async saveDraft(actor: Actor, id: string, input: { name: string; definition: Draft; revision: number }) {
      return write(actor, draftAction, async (store, connection) => {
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
        throw new PublicationError(422, "Publication notes must contain at most 2000 characters", "PUBLICATION_NOTES_LIMIT");
      }
      return write(actor, "publish", async (store, connection) => {
        const entry = await find(store, id, revision);
        const draft = entry.draft;
        if (!draft) throw new PublicationError(409, "No draft to publish", "PUBLICATION_DRAFT_REQUIRED");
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
    /** Replays the relevant validation hook without persisting a proposal or changing its revision. */
    async grantCheck(actor: Actor, id: string, proposal: { revision: number; organizationIds?: OrganizationIds; userIds?: string[]; restoredVersionId?: string }) {
      requirePublicationPermission(actor, kind + ".read");
      const entry = await find(repository(), id, proposal.revision);
      const versionId = proposal.restoredVersionId;
      const versions = versionId ? entry.versions.filter(item => item.id === versionId) : activeVersions(entry);
      if (versionId && !versions.length) throw new PublicationError(404, "Version not found", "PUBLICATION_VERSION_MISSING");
      const dependencyWarnings = await hooks.validateOrganizations?.({
        ...context(actor, db, entry), versions, versionId,
        organizationIds: proposal.organizationIds === undefined ? entry.organizationIds : proposal.organizationIds,
        userIds: proposal.userIds ?? entry.userIds ?? [],
        operation: versionId ? "restore" : proposal.organizationIds === undefined ? "enabled" : "organizations",
      });
      return { dependencyWarnings: dependencyWarnings ?? [] };
    },
    async setOrganizations(actor: Actor, id: string, ids: OrganizationIds, revision: number, userIds?: string[]) {
      requirePublicationPermission(actor, kind + ".grant");
      const organizationIds = ids === null ? null : [...new Set(ids)].sort();
      return write(actor, "grant", async (store, connection) => {
        const entry = await find(store, id, revision);
        // Omitting the independent user list preserves existing personal grants.
        const scope = { organizationIds, userIds: [...new Set(userIds ?? entry.userIds ?? [])].sort() };
        if (scope.organizationIds?.length) await assertGrantOrganizations(connection, scope.organizationIds);
        if (scope.userIds.length) await assertGrantUsers(connection, scope.userIds);
        await hooks.validateOrganizations?.({ ...context(actor, connection, entry), ...scope, operation: "organizations" });
        await replaceGrants(connection, kind, id, scope);
        await store.update(id, entry.revision, {});
        await record(store, actor, id, "organizations", undefined, scope);
        return find(store, id);
      });
    },
    /** 只改变插件分发策略；不扩大 ACL、不发布版本，也不启用已停用的资源。 */
    async setForceInstall(actor: Actor, id: string, forceInstall: boolean, revision: number) {
      return write(actor, "forceInstall", async store => {
        const entry = await find(store, id, revision);
        if (entry.forceInstall === forceInstall) return entry;
        await store.update(id, revision, { forceInstall });
        await record(store, actor, id, "forceInstall", undefined, { forceInstall });
        return find(store, id);
      });
    },
    async setEnabled(actor: Actor, id: string, enabled: boolean, revision: number) {
      return write(actor, "enable", async (store, connection) => {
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
      return write(actor, "write", async (store) => {
        const entry = await find(store, id, revision);
        await store.update(id, entry.revision, {});
        await record(store, actor, id, "sourceUpdate");
        return find(store, id);
      });
    },
    withdraw: (actor: Actor, id: string, versionId: string, revision: number) => changeWithdrawal(actor, id, versionId, revision, true),
    restore: (actor: Actor, id: string, versionId: string, revision: number) => changeWithdrawal(actor, id, versionId, revision, false),
    async copyVersionToDraft(actor: Actor, id: string, versionId: string, revision: number) {
      return write(actor, "write", async (store, connection) => {
        const entry = await find(store, id, revision);
        const source = entry.versions.find((item) => item.id === versionId);
        if (!source) throw new PublicationError(404, "Version not found", "PUBLICATION_VERSION_MISSING");
        if (source.withdrawnAt) throw new PublicationError(409, "A withdrawn version cannot be copied", "PUBLICATION_WITHDRAWN_COPY");
        if (!hooks.copyVersionToDraft) throw new PublicationError(409, "This resource does not support converting a version to a draft", "PUBLICATION_COPY_UNSUPPORTED");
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
      const committed = await write(actor, "write", async (store, connection) => {
        const { entry, deleted } = await findRemoval(store, id, revision);
        if (deleted) {
          if (entry.versions.length) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
          return removalContext(actor, connection, entry);
        }
        if (!entry.draft) throw new PublicationError(409, "There is no draft to discard", "PUBLICATION_NOTHING_TO_DISCARD");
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
      const committed = await write(actor, "write", async (store, connection) => {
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
      requirePublicationPermission(actor, kind + ".read");
      const events = await repository().history(id);
      if (!events) throw new PublicationError(404, "Resource not found", "PUBLICATION_RESOURCE_MISSING");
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
    visibleWithActor,
    async visible(scope: ResourceScope, versionId: string): Promise<SystemPublication<Definition, Date> | null> {
      return (await visibleWithActor(scope, versionId))?.row ?? null;
    },
    /** Confirms enabled, granted, unwithdrawn versions across system kinds without returning domain definitions. */
    async authorizedVersions(scope: ResourceScope, versionIds: readonly string[]) {
      return versionIds.length ? authorized(scope, async (userId, member) =>
        (await readAuthorizedSystemVersions(db, scope.organizationId, userId, versionIds, member)).filter(row => can(member, row.kind + ".use"))) : [];
    },
    /** Returns history only for enabled resources granted to the active member. Callers project withdrawn metadata. */
    visibleHistory: (scope: ResourceScope, resourceId: string) => authorized(scope, (userId, member) => repository().published({ userId, member, resourceId, organizationId: scope.organizationId, includeWithdrawn: true })),
    /** Internal binding check also covers withdrawn versions. */
    versionOwner: (versionId: string) => repository().versionOwner(versionId),
    current: (scope: ResourceScope, requiredOnly = false) => authorized(scope, (userId, member) => repository().published({ userId, member, organizationId: scope.organizationId, current: true, requiredOnly })),
    publishedTo: (scope: ResourceScope) => authorized(scope, (userId, member) => repository().published({ userId, member, organizationId: scope.organizationId })),
  };
}
