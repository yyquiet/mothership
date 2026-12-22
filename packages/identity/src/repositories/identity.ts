import { createHash } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { can, effectiveRoles, lockRoleConfiguration, roleBindings, roleCatalog, setMemberRole, setUserRole } from "@mothership/authorization";
import { member, organization, invitation, session, user } from "../../db/schema";
import { IdentityError, type Role, type WorkbenchLoginAnchor } from "../types";

const publicInvitation = {
  id: invitation.id, email: invitation.email, organizationId: invitation.organizationId, role: invitation.role,
  requiresRegistration: invitation.requiresRegistration, inviterId: invitation.inviterId,
  createdAt: invitation.createdAt, expiresAt: invitation.expiresAt,
  usedAt: invitation.usedAt, revokedAt: invitation.revokedAt,
};
const globalInvitation = { ...publicInvitation,
  organization: { id: organization.id, name: organization.name, active: organization.active },
  inviter: { id: user.id, name: user.name },
};
const organizationFields = { id: organization.id, name: organization.name, active: organization.active };
type NewInvitation = Pick<typeof invitation.$inferInsert, "organizationId" | "email" | "role" | "expiresAt" | "tokenHash" | "inviterId" | "requiresRegistration">;
type MemberPatch = Partial<Pick<typeof member.$inferSelect, "active" | "removedAt">>;

/** Revalidates account and platform bindings on the caller's transaction before a sensitive write. */
export async function activePlatformPermission(db: PostgresJsDatabase, userId: string, action: string) {
  const [row] = await db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), eq(user.active, true))).for("share");
  return !!row && can(await createIdentityRepository(db).platform(userId, true), action);
}

/** Verifies platform subjects even for disabled accounts, whose grants survive suspension. */
export async function assertGrantUsers(db: PostgresJsDatabase, userIds: readonly string[]) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const users = await db.select({ id: user.id }).from(user).where(inArray(user.id, ids));
  if (users.length !== ids.length) throw new IdentityError(400, "Unknown grant user", "GRANT_USER_UNKNOWN");
}

/** Existing grants remain valid records while a tenant is suspended. */
export async function assertGrantOrganizations(db: PostgresJsDatabase, organizationIds: readonly string[]) {
  const ids = [...new Set(organizationIds)];
  if (!ids.length) return;
  if (ids.some(id => !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)))
    throw new IdentityError(422, "Unknown grant organization", "GRANT_ORGANIZATION_UNKNOWN");
  const rows = await db.select({ id: organization.id }).from(organization).where(inArray(organization.id, ids));
  if (rows.length !== ids.length) throw new IdentityError(422, "Unknown grant organization", "GRANT_ORGANIZATION_UNKNOWN");
}

type Membership = typeof member.$inferSelect;

/** Reads identities and persists tenant records on the supplied connection. */
export function createIdentityRepository(db: PostgresJsDatabase) {
  const platform = async (userId: string, lock = false) => {
    if (lock) {
      await lockRoleConfiguration(db);
      await roleBindings(db, "platform", [userId], true);
    }
    return effectiveRoles(db, userId);
  };
  const effectiveMember = async (row: Membership) => {
    const { role, roleName, permissions } = await effectiveRoles(db, row.userId, row.id);
    return { ...row, role, roleName, permissions };
  };
  const activeMember = async (organizationId: string, id: string, connection?: PostgresJsDatabase): Promise<Awaited<ReturnType<typeof effectiveMember>> | null> => {
    if (connection) return createIdentityRepository(connection).activeMember(organizationId, id);
    const [row] = await db.select({ member }).from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .innerJoin(user, eq(member.userId, user.id))
      .where(and(eq(member.organizationId, organizationId), eq(member.id, id), eq(user.active, true), isNull(member.removedAt), eq(member.active, true), eq(organization.active, true)));
    return row ? effectiveMember(row.member) : null;
  };
  return {
    platform, activeMember, effectiveMember,
    catalog: () => roleCatalog(db),
    lockConfiguration: () => lockRoleConfiguration(db),
    bindPlatform: (id: string, key: string | null) => setUserRole(db, id, key),
    bindMember: (id: string, key: string | null) => setMemberRole(db, id, key),
    userRoles: (ids: string[]) => roleBindings(db, "platform", ids),
    memberRoles: (ids: string[]) => roleBindings(db, "organization", ids),
    async membership(organizationId: string, userId: string) {
      return (await db.select({ member, active: organization.active }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId), eq(user.active, true), isNull(member.removedAt))))[0];
    },
    /** Returns only account directory fields, never credentials, sessions or removed memberships. */
    async directoryAccount(id: string) {
      const account = (await db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.id, id)))[0];
      if (!account) return null;
      const organizations = await db.select(organizationFields).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(and(eq(member.userId, id), isNull(member.removedAt)));
      return { ...account, organizations };
    },
    async organization(id: string, lock = false) {
      const query = db.select().from(organization).where(eq(organization.id, id));
      return (await (lock ? query.for("update") : query))[0];
    },
    async activeMembership(organizationId: string, userId: string) {
      return (await db.select({ member }).from(member).innerJoin(user, eq(member.userId, user.id))
        .innerJoin(organization, eq(member.organizationId, organization.id)).where(and(
          eq(member.organizationId, organizationId), eq(member.userId, userId), eq(member.active, true),
          eq(user.active, true), eq(organization.active, true), isNull(member.removedAt),
        )))[0]?.member;
    },
    bootstrapLock: () => db.execute(sql`select pg_advisory_xact_lock(161605, 1)`),
    /** Serializes administrator status changes and joining accounts before organization locks. */
    accountStatusLock: () => db.execute(sql`select pg_advisory_xact_lock(161605, 2)`),
    /** Rejects overlapping additions using the same proven browser session snapshot. */
    async tryDeviceLock(key: string) {
      const rows = await db.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${'mothership.identity.device:' + key}, 0)) as acquired`);
      return rows[0]?.acquired === true;
    },
    /** Serializes account checks and creation even when invitations belong to different organizations. */
    emailLock: (email: string) => db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'mothership.identity.email:' + email}, 0))`),
    async accountByEmail(email: string, lock = false) {
      const query = db.select().from(user).where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`);
      return (await (lock ? query.for("update") : query))[0];
    },
    async account(id: string, lock = false) {
      const query = db.select().from(user).where(eq(user.id, id));
      // Status writes must allow inviter FK checks while waiting for that inviter's organization lock.
      return (await (lock ? query.for("no key update") : query))[0];
    },
    async hasOtherActivePlatformAdmin(userId: string) {
      const others = await db.select({ id: user.id }).from(user).where(and(ne(user.id, userId), eq(user.active, true)));
      const roles = await roleBindings(db, "platform", others.map(row => row.id));
      return [...roles.values()].some(keys => keys.includes("platform_admin"));
    },
    accountMemberships: (userId: string) => db.select().from(member).where(eq(member.userId, userId)).orderBy(member.organizationId),
    revokeAccountSessions: (userId: string) => db.delete(session).where(eq(session.userId, userId)),
    async updateAccountStatus(id: string, active: boolean) {
      return (await db.update(user).set({ active, updatedAt: new Date() }).where(eq(user.id, id))
        .returning({ id: user.id, active: user.active, updatedAt: user.updatedAt }))[0]!;
    },
    async updateAccountName(id: string, name: string) {
      return (await db.update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, id))
        .returning({ id: user.id, name: user.name }))[0];
    },
    grantUsers: () => db.select({ id: user.id, name: user.name, email: user.email, active: user.active }).from(user).orderBy(user.name, user.id),
    /** Selects safe account fields and every membership in one query, including disabled rows. */
    platformUsers: () => db.select({ id: user.id, name: user.name, email: user.email, active: user.active,
      createdAt: user.createdAt, updatedAt: user.updatedAt,
      organization: { id: organization.id, name: organization.name, active: organization.active,
        memberId: member.id, memberActive: member.active },
    }).from(user)
      .leftJoin(member, and(eq(member.userId, user.id), isNull(member.removedAt))).leftJoin(organization, eq(member.organizationId, organization.id))
      .orderBy(user.createdAt, user.id, organization.name, organization.id),
    allOrganizations: () => db.select(organizationFields).from(organization),
    organizationsFor(userId: string) {
      return db.select({ ...organizationFields, memberId: member.id }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.userId, userId), eq(user.active, true), isNull(member.removedAt), eq(member.active, true), eq(organization.active, true)));
    },
    async createOrganization(name: string) {
      return (await db.insert(organization).values({ name }).returning())[0]!;
    },
    async updateOrganization(id: string, patch: { name: string; active: boolean }) {
      return (await db.update(organization).set(patch).where(eq(organization.id, id)).returning())[0]!;
    },
    members(organizationId: string) {
      return db.select({ id: member.id, userId: user.id, name: user.name, email: user.email,
        active: member.active, generation: member.generation, removedAt: member.removedAt }).from(member).innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, organizationId), isNull(member.removedAt)));
    },
    /** Includes tombstones for administrators managing retained workspace data. */
    async workspaceMember(organizationId: string, id: string) {
      return (await db.select({ id: member.id, name: user.name, email: user.email, accountActive: user.active,
        active: sql<boolean>`${member.active} and ${user.active}`, removedAt: member.removedAt })
        .from(member).innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, organizationId), eq(member.id, id))))[0];
    },
    async member(organizationId: string, id: string) {
      return (await db.select().from(member).where(and(eq(member.organizationId, organizationId), eq(member.id, id), isNull(member.removedAt))))[0];
    },
    /** Checks that an effective administrator remains after changing the target membership. */
    async hasOtherActiveAdministrator(organizationId: string, memberId: string) {
      const rows = await db.select({ id: member.id }).from(member)
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.organizationId, organizationId), ne(member.id, memberId),
          eq(member.active, true), eq(user.active, true), isNull(member.removedAt)));
      const roles = await roleBindings(db, "organization", rows.map(row => row.id));
      return [...roles.values()].some(keys => keys.includes("admin"));
    },
    async updateMember(id: string, patch: MemberPatch) {
      return (await db.update(member).set(patch).where(eq(member.id, id)).returning())[0]!;
    },
    invitations: (organizationId: string) => db.select(publicInvitation).from(invitation).where(eq(invitation.organizationId, organizationId)),
    globalInvitations: () => db.select(globalInvitation).from(invitation)
      .leftJoin(organization, eq(invitation.organizationId, organization.id)).leftJoin(user, eq(invitation.inviterId, user.id))
      .orderBy(invitation.createdAt, invitation.id),
    async globalInvitation(id: string) {
      return (await db.select(globalInvitation).from(invitation)
        .leftJoin(organization, eq(invitation.organizationId, organization.id)).leftJoin(user, eq(invitation.inviterId, user.id))
        .where(eq(invitation.id, id)))[0];
    },
    async pendingInvitation(email: string, organizationId: string | null) {
      return (await db.select({ id: invitation.id }).from(invitation).where(and(
        sql`lower(${invitation.email}) = ${email}`,
        organizationId === null ? isNull(invitation.organizationId) : eq(invitation.organizationId, organizationId),
        isNull(invitation.usedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, new Date()),
      )).limit(1))[0];
    },
    async createInvitation(input: NewInvitation) {
      return (await db.insert(invitation).values(input).returning(publicInvitation))[0]!;
    },
    async revokeInvitation(id: string) {
      return (await db.update(invitation).set({ revokedAt: new Date() })
        .where(eq(invitation.id, id)).returning(publicInvitation))[0]!;
    },
    async invitation(id: string) {
      return (await db.select().from(invitation).where(eq(invitation.id, id)))[0];
    },
    async invitationByHash(hash: string) {
      return (await db.select().from(invitation).where(eq(invitation.tokenHash, hash)))[0];
    },
    async lockInvitation(id: string) {
      return (await db.select().from(invitation).where(eq(invitation.id, id)).for("update"))[0];
    },
    async join(organizationId: string, userId: string, role: Role) {
      const [joined] = await db.insert(member).values({ organizationId, userId }).onConflictDoUpdate({
        target: [member.organizationId, member.userId], set: { removedAt: null, active: true, generation: crypto.randomUUID() }, setWhere: isNotNull(member.removedAt),
      }).returning();
      if (!joined) return;
      await setMemberRole(db, joined.id, role);
      return { ...joined, role };
    },
    consumeInvitation: (id: string) => db.update(invitation).set({ usedAt: new Date() }).where(eq(invitation.id, id)),
  };
}

/** A renewed credential may share its old session id; retain only its digest outside Better Auth. */
export function workbenchLoginAnchor(source: { id: string; token: string }): WorkbenchLoginAnchor {
  return { id: source.id, tokenDigest: createHash("sha256").update(source.token).digest("hex") };
}

type WorkbenchMember = { userId: string; memberId: string; organizationId: string; membershipGeneration?: string };

/** Account and organization locks serialize role assignment. Keep deployment sync out of this write as well. */
async function permitsWorkbenchAction(tx: PostgresJsDatabase, scope: WorkbenchMember, action: string) {
  await lockRoleConfiguration(tx);
  const { permissions } = await effectiveRoles(tx, scope.userId, scope.memberId);
  return can({ ...scope, permissions }, action, { ownerMemberId: scope.memberId });
}

/** Locks the verified Host account, organization and membership until its caller commits. */
export async function lockActiveWorkbenchMember(
  tx: PostgresJsDatabase,
  scope: WorkbenchMember,
  action?: string,
): Promise<boolean> {
  const [current] = await tx.select({ id: member.id }).from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.id, scope.memberId), eq(user.id, scope.userId), eq(organization.id, scope.organizationId),
      eq(member.active, true), isNull(member.removedAt), eq(user.active, true), eq(organization.active, true),
      scope.membershipGeneration ? eq(member.generation, scope.membershipGeneration) : undefined))
    .for("share", { noWait: true });
  return !!current && (!action || await permitsWorkbenchAction(tx, scope, action));
}
/** Holds the original active login, account, organization and membership through a caller's commit. */
export async function lockWorkbenchMemberSession(
  connection: PostgresJsDatabase,
  anchor: WorkbenchLoginAnchor,
  binding: WorkbenchMember,
  action?: string,
): Promise<Date | null> {
  const [current] = await connection
    .select({ id: session.id, token: session.token, expiresAt: session.expiresAt })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .innerJoin(member, eq(member.userId, user.id))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(
      and(
        eq(session.id, anchor.id),
        eq(session.userId, binding.userId),
        eq(user.active, true),
        eq(organization.id, binding.organizationId),
        eq(organization.active, true),
        eq(member.id, binding.memberId),
        binding.membershipGeneration ? eq(member.generation, binding.membershipGeneration) : undefined,
        eq(member.active, true),
        isNull(member.removedAt),
        gt(session.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .for("share", { noWait: true });
  if (!current || workbenchLoginAnchor(current).tokenDigest !== anchor.tokenDigest) return null;
  return !action || await permitsWorkbenchAction(connection, binding, action) ? current.expiresAt : null;
}
/** Runs all writes, including account creation via the same connection, in one transaction. */
export function createIdentityTransaction(db: PostgresJsDatabase) {
  return <T>(run: (repository: ReturnType<typeof createIdentityRepository>, connection: PostgresJsDatabase) => Promise<T>) =>
    db.transaction((tx) => run(createIdentityRepository(tx), tx));
}
