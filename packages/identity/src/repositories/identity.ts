import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { platformAdmin, member, organization, invitation, user } from "../../db/schema";
import type { Role } from "../types";

const publicInvitation = {
  id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt,
  usedAt: invitation.usedAt, revokedAt: invitation.revokedAt,
};
const organizationFields = { id: organization.id, name: organization.name, active: organization.active };
type NewInvitation = Pick<typeof invitation.$inferInsert, "organizationId" | "email" | "role" | "expiresAt" | "tokenHash">;
type MemberPatch = Partial<Pick<typeof member.$inferSelect, "role" | "active">>;

/** Reads identities and persists tenant records on the supplied connection. */
export function createIdentityRepository(db: PostgresJsDatabase) {
  return {
    async isPlatformAdmin(userId: string) {
      return !!(await db.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, userId)))[0];
    },
    async membership(organizationId: string, userId: string) {
      return (await db.select({ member, active: organization.active }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId))))[0];
    },
    async activeMember(organizationId: string, id: string) {
      const [row] = await db.select({ id: member.id }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(and(eq(member.organizationId, organizationId), eq(member.id, id), eq(member.active, true), eq(organization.active, true)));
      return row ?? null;
    },
    async organization(id: string, lock = false) {
      const query = db.select().from(organization).where(eq(organization.id, id));
      return (await (lock ? query.for("update") : query))[0];
    },
    async activeMembership(organizationId: string, userId: string) {
      return (await db.select().from(member).where(and(
        eq(member.organizationId, organizationId), eq(member.userId, userId), eq(member.active, true),
      )))[0];
    },
    bootstrapLock: () => db.execute(sql`select pg_advisory_xact_lock(161605, 1)`),
    async accountByEmail(email: string) {
      return (await db.select().from(user).where(eq(user.email, email)))[0];
    },
    async updateAccountName(id: string, name: string) {
      return (await db.update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, id))
        .returning({ id: user.id, name: user.name }))[0];
    },
    addPlatformAdmin: (userId: string) => db.insert(platformAdmin).values({ userId }),
    allOrganizations: () => db.select({ ...organizationFields, role: sql<Role>`'admin'` }).from(organization),
    organizationsFor(userId: string) {
      return db.select({ ...organizationFields, role: member.role }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(and(eq(member.userId, userId), eq(member.active, true), eq(organization.active, true)));
    },
    async createOrganization(name: string) {
      return (await db.insert(organization).values({ name }).returning())[0]!;
    },
    async updateOrganization(id: string, patch: { name: string; active: boolean }) {
      return (await db.update(organization).set(patch).where(eq(organization.id, id)).returning())[0]!;
    },
    members(organizationId: string) {
      return db.select({ id: member.id, userId: user.id, name: user.name, email: user.email, role: member.role,
        active: member.active }).from(member).innerJoin(user, eq(user.id, member.userId)).where(eq(member.organizationId, organizationId));
    },
    async member(organizationId: string, id: string) {
      return (await db.select().from(member).where(and(eq(member.organizationId, organizationId), eq(member.id, id))))[0];
    },
    async hasMultipleAdministrators(organizationId: string) {
      const rows = await db.select({ id: member.id }).from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.role, "admin"), eq(member.active, true))).limit(2);
      return rows.length === 2;
    },
    async updateMember(id: string, patch: MemberPatch) {
      return (await db.update(member).set(patch).where(eq(member.id, id)).returning())[0]!;
    },
    invitations: (organizationId: string) => db.select(publicInvitation).from(invitation).where(eq(invitation.organizationId, organizationId)),
    async createInvitation(input: NewInvitation) {
      return (await db.insert(invitation).values(input).returning(publicInvitation))[0]!;
    },
    async revokeInvitation(organizationId: string, id: string) {
      return (await db.update(invitation).set({ revokedAt: new Date() })
        .where(and(eq(invitation.organizationId, organizationId), eq(invitation.id, id))).returning(publicInvitation))[0];
    },
    async invitationByHash(hash: string) {
      return (await db.select().from(invitation).where(eq(invitation.tokenHash, hash)))[0];
    },
    async lockInvitation(id: string) {
      return (await db.select().from(invitation).where(eq(invitation.id, id)).for("update"))[0];
    },
    async join(organizationId: string, userId: string, role: Role) {
      return (await db.insert(member).values({ organizationId, userId, role }).onConflictDoNothing().returning())[0];
    },
    consumeInvitation: (id: string) => db.update(invitation).set({ usedAt: new Date() }).where(eq(invitation.id, id)),
  };
}

/** Runs all writes, including account creation via the same connection, in one transaction. */
export function createIdentityTransaction(db: PostgresJsDatabase) {
  return <T>(run: (repository: ReturnType<typeof createIdentityRepository>, connection: PostgresJsDatabase) => Promise<T>) =>
    db.transaction((tx) => run(createIdentityRepository(tx), tx));
}
