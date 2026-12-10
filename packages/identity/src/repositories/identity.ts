import { createHash } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { platformAdmin, member, organization, invitation, session, user } from "../../db/schema";
import type { Role, WorkbenchLoginAnchor } from "../types";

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
type MemberPatch = Partial<Pick<typeof member.$inferSelect, "role" | "active" | "removedAt">>;

/** Holds the active account and its platform role through a caller's authorization-sensitive transaction. */
export async function activePlatformAdmin(connection: PostgresJsDatabase, userId: string) {
  const [row] = await connection.select({id: platformAdmin.id}).from(platformAdmin)
    .innerJoin(user, eq(platformAdmin.userId, user.id))
    .where(and(eq(platformAdmin.userId,userId),eq(user.active,true))).for("share");
  return !!row;
}

/** Reads identities and persists tenant records on the supplied connection. */
export function createIdentityRepository(db: PostgresJsDatabase) {
  return {
    async isPlatformAdmin(userId: string) {
      return !!(await db.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, userId)))[0];
    },
    async membership(organizationId: string, userId: string) {
      return (await db.select({ member, active: organization.active }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId), eq(user.active, true), isNull(member.removedAt))))[0];
    },
    async activeMember(organizationId: string, id: string) {
      const [row] = await db.select({ id: member.id }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.id, id), eq(user.active, true), isNull(member.removedAt), eq(member.active, true), eq(organization.active, true)));
      return row ?? null;
    },
    /** Resolves the platform identity behind an active, current organization membership. */
    async memberIdentity(organizationId: string, id: string) {
      return (await db.select({ userId: member.userId, generation: member.generation }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .innerJoin(user, eq(member.userId, user.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.id, id), isNull(member.removedAt),
          eq(member.active, true), eq(organization.active, true), eq(user.active, true))))[0] ?? null;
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
    async activePlatformAdministrators() {
      return db.select({ id: user.id }).from(platformAdmin).innerJoin(user, eq(platformAdmin.userId, user.id))
        .where(eq(user.active, true));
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
    addPlatformAdmin: (userId: string) => db.insert(platformAdmin).values({ userId }),
    /** Selects safe account fields and every membership in one query, including disabled rows. */
    platformUsers: () => db.select({ id: user.id, name: user.name, email: user.email, active: user.active,
      platformAdmin: sql<boolean>`${platformAdmin.id} is not null`, createdAt: user.createdAt, updatedAt: user.updatedAt,
      organization: { id: organization.id, name: organization.name, active: organization.active,
        memberId: member.id, role: member.role, memberActive: member.active },
    }).from(user).leftJoin(platformAdmin, eq(platformAdmin.userId, user.id))
      .leftJoin(member, and(eq(member.userId, user.id), isNull(member.removedAt))).leftJoin(organization, eq(member.organizationId, organization.id))
      .orderBy(user.createdAt, user.id, organization.name, organization.id),
    allOrganizations: () => db.select({ ...organizationFields, role: sql<Role>`'admin'` }).from(organization),
    organizationsFor(userId: string) {
      return db.select({ ...organizationFields, role: member.role }).from(member)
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
      return db.select({ id: member.id, userId: user.id, name: user.name, email: user.email, role: member.role,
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
        .where(and(eq(member.organizationId, organizationId), ne(member.id, memberId), eq(member.role, "admin"),
          eq(member.active, true), eq(user.active, true), isNull(member.removedAt))).limit(1);
      return rows.length > 0;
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
      return (await db.insert(member).values({ organizationId, userId, role }).onConflictDoUpdate({
        target: [member.organizationId, member.userId], set: { role, removedAt: null, active: true, generation: crypto.randomUUID() }, setWhere: isNotNull(member.removedAt),
      }).returning())[0];
    },
    consumeInvitation: (id: string) => db.update(invitation).set({ usedAt: new Date() }).where(eq(invitation.id, id)),
  };
}

/** A renewed credential may share its old session id; retain only its digest outside Better Auth. */
export function workbenchLoginAnchor(source: { id: string; token: string }): WorkbenchLoginAnchor {
  return { id: source.id, tokenDigest: createHash("sha256").update(source.token).digest("hex") };
}

/** Locks the verified Host account, organization and membership until its caller commits. */
export async function lockActiveWorkbenchMember(
  tx: PostgresJsDatabase,
  scope: { userId: string; memberId: string; organizationId: string; membershipGeneration?: string },
): Promise<boolean> {
  const [current] = await tx.select({ id: member.id }).from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.id, scope.memberId), eq(user.id, scope.userId), eq(organization.id, scope.organizationId),
      eq(member.active, true), isNull(member.removedAt), eq(user.active, true), eq(organization.active, true),
      scope.membershipGeneration ? eq(member.generation, scope.membershipGeneration) : undefined))
    .for("share", { noWait: true });
  return !!current;
}
/** Holds the original active login, account, organization and membership through a caller's commit. */
export async function lockWorkbenchMemberSession(
  connection: PostgresJsDatabase,
  anchor: WorkbenchLoginAnchor,
  binding: { userId: string; organizationId: string; memberId: string; membershipGeneration?: string },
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
  return current && workbenchLoginAnchor(current).tokenDigest === anchor.tokenDigest ? current.expiresAt : null;
}
/** Runs all writes, including account creation via the same connection, in one transaction. */
export function createIdentityTransaction(db: PostgresJsDatabase) {
  return <T>(run: (repository: ReturnType<typeof createIdentityRepository>, connection: PostgresJsDatabase) => Promise<T>) =>
    db.transaction((tx) => run(createIdentityRepository(tx), tx));
}
