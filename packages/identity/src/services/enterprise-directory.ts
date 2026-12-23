import { createHash } from "node:crypto";
import { can, directoryRepository, roleCatalog, roleBindings, type DirectorySubject } from "@mothership/authorization";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { activePlatformPermission, assertGrantOrganizations, assertGrantUsers } from "../repositories/identity";
import { activeDirectoryMembers, storeEnterpriseSnapshot } from "../repositories/enterprise-directory";
import { IdentityError, type Actor } from "../types";

const relationLimit = 100_000;
// oxlint-disable-next-line no-control-regex -- 外部目录标识不允许 C0 控制字符。
const stableId = z.string().min(1).max(160).refine(value => value === value.trim() && !/[\u0000-\u001f]/.test(value));
const ids = z.array(stableId).max(10000);
const schema = z.strictObject({
  revision: z.number().int().positive().max(2147483647),
  expiresAt: z.iso.datetime({ offset: true }),
  users: z.array(z.strictObject({ externalUserId: stableId, userId: stableId })).max(10000),
  departments: z.array(z.strictObject({ departmentId: stableId, name: stableId, organizationId: z.uuid(), externalUserIds: ids })).max(1000),
  groups: z.array(z.strictObject({ groupId: stableId, name: stableId, organizationIds: z.array(z.uuid()).min(1).max(1000), externalUserIds: ids })).max(1000),
});
type Snapshot = z.infer<typeof schema>;
type Database = PostgresJsDatabase;

function distinct(ids: string[]) {
  if (ids.length !== new Set(ids).size) throw new IdentityError(422, "目录快照包含重复映射", "DIRECTORY_DUPLICATE_MAPPING");
  return ids;
}

/** Intersect explicit external relationships with actual platform memberships, never infer or create membership. */
async function project(tx: Database, snapshot: Snapshot) {
  const userIds = distinct(snapshot.users.map(row => row.userId));
  const external = distinct(snapshot.users.map(row => row.externalUserId));
  const idByExternal = new Map(external.map((id, index) => [id, userIds[index]!]));
  distinct(snapshot.groups.map(row => row.groupId));
  distinct(snapshot.departments.map(row => row.departmentId));
  const subjects = [
    ...snapshot.departments.map(row => ({ kind: "department" as const, externalId: row.departmentId, name: row.name,
      organizations: [row.organizationId], members: row.externalUserIds })),
    ...snapshot.groups.map(row => ({ kind: "group" as const, externalId: row.groupId, name: row.name,
      organizations: distinct(row.organizationIds), members: row.externalUserIds })),
  ];
  await assertGrantUsers(tx, userIds);
  await assertGrantOrganizations(tx, subjects.flatMap(item => item.organizations));
  const rows = await activeDirectoryMembers(tx, userIds);
  const memberships = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!memberships.has(row.userId)) memberships.set(row.userId, []);
    memberships.get(row.userId)!.push(row);
  }
  const relations = [];
  let checked = 0;
  for (const { kind, externalId, organizations, members } of subjects) {
    const scope = new Set(organizations);
    for (const id of distinct(members)) {
      const userId = idByExternal.get(id);
      if (!userId) throw new IdentityError(422, "目录关系指向未映射的用户", "DIRECTORY_USER_UNMAPPED");
      for (const { organizationId, memberId, generation } of memberships.get(userId) ?? []) {
        if (++checked > relationLimit) throw new IdentityError(422, "目录成员关系数量过多",
          "DIRECTORY_RELATION_LIMIT", { limit: relationLimit });
        if (scope.has(organizationId)) relations.push({ kind, externalId, userId, memberId, generation, organizationId });
      }
    }
  }
  return { relations, subjects: subjects.map(({ kind, externalId, name }): DirectorySubject => ({ kind, externalId, name })) };
}

/** Bulk RBAC filter used by knowledge to compute the actual gain and loss of an authorization change. */
export async function directoryMembersWithPermission(tx: Database, action: string) {
  const rows = await activeDirectoryMembers(tx);
  const permissions = new Map((await roleCatalog(tx)).map(role => [role.key, role.permissions]));
  const users = await roleBindings(tx, "platform", rows.map(row => row.userId), true);
  const members = await roleBindings(tx, "organization", rows.map(row => row.memberId), true);
  return rows.filter(row => [...(users.get(row.userId) ?? []), ...(members.get(row.memberId) ?? [])]
    .some(key => can({ ...row, permissions: permissions.get(key) }, action)));
}

/** Restrict each operation to the active host installation and a freshly verified actor. */
export function createEnterpriseDirectory(db: Database) {
  function authorized<T>(actor: Actor, action: string, run: (tx: Database) => Promise<T>) {
    if (!can(actor, action)) throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
    return db.transaction(async tx => {
      if (!await activePlatformPermission(tx, actor.userId, action)) throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
      return run(tx);
    });
  }
  async function update(actor: Actor, id: string, generation: string, operation: "freeze" | "snapshot", value?: unknown) {
    const result = await authorized(actor, "extension.manage", async tx => {
      const repository = directoryRepository(tx);
      const current = await repository.lock(id);
      if (!current?.active) throw new IdentityError(404, "目录来源不可用", "DIRECTORY_SOURCE_UNAVAILABLE");
      if (generation !== current.generation) throw new IdentityError(409, "目录来源已变更，请刷新", "DIRECTORY_GENERATION_CHANGED");
      if (operation === "freeze") {
        await repository.freeze(id);
        return { id, revision: current.revision, frozen: true };
      }
      // A failed synchronization commits only the freeze. The savepoint preserves the last successful mapping.
      try {
        return await tx.transaction(async connection => {
          const parsed = schema.safeParse(value);
          if (!parsed.success) throw new IdentityError(422, "请检查目录快照格式", "DIRECTORY_SNAPSHOT_INVALID");
          const snapshot = parsed.data;
          const { revision } = snapshot;
          const snapshotHash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
          if (revision < current.revision || revision === current.revision && snapshotHash !== current.snapshotHash)
            throw new IdentityError(409, "请使用更高的目录修订号", "DIRECTORY_REVISION_CONFLICT");
          if (revision === current.revision) return { id, revision, frozen: current.frozen };
          const expiresAt = new Date(snapshot.expiresAt);
          if (!(expiresAt.getTime() > Date.now())) throw new IdentityError(422, "快照已过期", "DIRECTORY_SNAPSHOT_EXPIRED");
          const { subjects, relations } = await project(connection, snapshot);
          await storeEnterpriseSnapshot(connection, current.id, snapshot, actor.userId);
          await directoryRepository(connection).publish(current, { revision, expiresAt, snapshotHash, subjects }, relations);
          return { id, revision, frozen: false };
        });
      } catch (error) {
        if (error instanceof IdentityError && error.status === 409) throw error;
        await repository.freeze(id);
        if (!(error instanceof IdentityError)) return new IdentityError(503, "目录同步失败，已冻结来源", "DIRECTORY_SYNC_FAILED");
        // Subject validation is also used by grant editors, where no source has been frozen.
        if (error.code === "GRANT_USER_UNKNOWN") return new IdentityError(error.status, error.message, "DIRECTORY_USER_UNKNOWN");
        if (error.code === "GRANT_ORGANIZATION_UNKNOWN") return new IdentityError(error.status, error.message, "DIRECTORY_ORGANIZATION_UNKNOWN");
        return error;
      }
    });
    if (result instanceof IdentityError) throw result;
    return result;
  }
  return {
    update,
    list: (actor: Actor) => authorized(actor, "extension.manage", async tx => {
      const repository = directoryRepository(tx);
      const sources = await repository.sources(), bindings = await repository.boundResources();
      return sources.map(({ source, available }) => ({
        id: source.id, generation: source.generation, name: source.name, revision: source.revision, active: source.active,
        frozen: source.frozen, syncedAt: source.syncedAt, expiresAt: source.expiresAt, available: !!available,
        resources: bindings.filter(row => row.policy?.sourceId === source.id).map(row => row.id),
      }));
    }),
    groups: (actor: Actor, userId: string) => authorized(actor, "user.read", async tx => {
      await assertGrantUsers(tx, [userId]);
      const repository = directoryRepository(tx);
      const members = new Map((await activeDirectoryMembers(tx, [userId])).map(row => [row.generation, row]));
      const sources = await repository.sources();
      const relations = await repository.userRelations(userId);
      return sources.filter(row => row.source.active).map(({ source, available }) => ({
        id: source.id, name: source.name, available: !!available, expiresAt: source.expiresAt,
        items: !available ? [] : relations.filter(row => row.sourceId === source.id).flatMap(row => {
          const member = members.get(row.generation);
          const subject = source.subjects.find(item => item.kind === row.kind && item.externalId === row.externalId);
          return member && subject ? [{ ...subject, organization: member.organization, organizationId: member.organizationId }] : [];
        }),
      }));
    }),
  };
}
